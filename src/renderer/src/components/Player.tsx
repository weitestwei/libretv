import { useEffect, useRef, useState } from 'react'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import mpegts from 'mpegts.js'
import { createFlvSession, type FlvSession } from '../lib/flvSession'
import { registerPlayerControls, type PlayerControls, type PlayerSnapshot } from '../lib/playerBus'
import type { VideoFit } from '../lib/prefs'
import { cx } from '../lib/utils'
import { createPlaybackCacheClient } from '../lib/playbackCache'
import type { VideoCacheStatus } from '@shared/types'

export interface PlayerProps {
  /** 经本地代理的播放地址 */
  url: string
  /** 播放地址背后的原始 m3u8（用于拖动进度条时预热目标分片） */
  mediaUrl?: string
  title?: string
  /** 上次播放位置（秒） */
  startAt?: number
  /** 是否直播模式（禁用进度记忆，自动低延迟）；实例建成后不可变，切集不改它 */
  live?: boolean
  /** 换源请求计数：递增即对当前实例做一次轻量换源（不重建播放器）；初值 0 不触发 */
  switchToken?: number
  /** 播放进度回调（节流后大约每 5 秒一次 + 暂停/结束时；force 用于隐私模式立即落盘） */
  onProgress?: (position: number, duration: number, force?: boolean) => void
  /** Reload current details and resolve a fresh short-lived URL after a fatal error. */
  onRefresh?: (position: number, duration: number, automatic: boolean) => void
  /** 播放结束（点播） */
  onEnded?: () => void
  /** 自定义插片：下一集按钮 */
  onNext?: () => void
  hasNext?: boolean
  /** 片尾即将播放卡片展示的下一集名称；无下一集时不展示 */
  nextTitle?: string
  className?: string
  /** 初始倍速（默认 1） */
  rate?: number
  /** 主题色（控制栏强调色） */
  theme?: string
  /** 画面缩放模式：适应 / 铺满 / 拉伸 / 原始 */
  fit?: VideoFit
}

/** 用 WeakMap 挂载 hls / mpegts 实例，避免改动 Artplayer 类型 */
const hlsStore = new WeakMap<Artplayer, Hls>()
const flvStore = new WeakMap<Artplayer, FlvSession>()

type MediaState = 'loading' | 'buffering' | 'ready' | 'error'

/** 从（可能是本地代理的）播放地址推断真实容器类型 */
function mediaTypeOf(url: string): 'flv' | 'm3u8' | 'mp4' {
  let target = url
  try {
    const parsed = new URL(url)
    target = parsed.searchParams.get('url') ?? url
  } catch {
    /* 非标准地址按原字符串判断 */
  }
  const path = target.split('?')[0].toLowerCase()
  if (/\.flv$/.test(path)) return 'flv'
  if (/\.(mp4|m4v|webm|mkv|mov)$/.test(path)) return 'mp4'
  return 'm3u8'
}

function destroyExtra(art: Artplayer): void {
  const hls = hlsStore.get(art)
  if (hls) {
    try {
      hls.destroy()
    } catch {
      /* ignore */
    }
    hlsStore.delete(art)
  }
  const flv = flvStore.get(art)
  if (flv) {
    flvStore.delete(art)
    flv.destroy()
  }
}

/** ArtPlayer 自定义类型：m3u8（hls.js） */
function playM3u8(
  video: HTMLVideoElement,
  url: string,
  art: Artplayer,
  live = false,
  onState?: (state: MediaState) => void,
  onRefresh?: (() => void) | null,
  onManifest?: (hls: Hls) => void
): void {
  destroyExtra(art)
  if (Hls.isSupported()) {
    const hls = new Hls({
      // 点播：拉长向前缓冲，把源站抖动吸收在后台
      // 直播：只保留较短的缓冲，并贴近直播边缘启动，避免开台先等 30~50 秒
      ...(live
        ? {
            liveSyncDurationCount: 2,
            liveMaxLatencyDurationCount: 5,
            maxBufferLength: 18,
            maxMaxBufferLength: 36,
            backBufferLength: 20,
            lowLatencyMode: false,
            // 直播没有后端预取，让 hls.js 提前拉下一片
            startFragPrefetch: true
          }
        : {
            maxBufferLength: 90,
            maxMaxBufferLength: 180,
            maxBufferSize: 96 * 1024 * 1024,
            backBufferLength: 30,
            // 点播由主进程代理统一预取，避免两层预取抢同一条带宽
            startFragPrefetch: false
          }),
      // 拖动后优先拉取目标分片，避免先补齐中间空洞再出画面
      testBandwidth: false,
      maxBufferHole: 0.5,
      nudgeMaxRetry: 5,
      // 分片加载：给慢分片更长的耐心 + 自动重试（源站慢/闪断时不要立刻放弃）
      fragLoadingTimeOut: 30000,
      fragLoadingMaxRetry: 6,
      fragLoadingRetryDelay: 800,
      fragLoadingMaxRetryTimeout: 12000,
      manifestLoadingTimeOut: 20000,
      manifestLoadingMaxRetry: 4,
      levelLoadingTimeOut: 20000,
      levelLoadingMaxRetry: 4,
      enableWorker: true
    })
    hls.loadSource(url)
    hls.attachMedia(video)
    hlsStore.set(art, hls)
    onManifest?.(hls)

    let mediaRecoveries = 0
    let networkRecoveries = 0
    // 请求成功不等于画面已恢复；持续推进十秒后才重置恢复次数。
    let stableSince = 0
    let lastTime = video.currentTime
    const onProgress = (): void => {
      const current = video.currentTime
      if (!video.paused && !video.seeking && current > lastTime && current - lastTime < 2) {
        stableSince ||= Date.now()
        if (Date.now() - stableSince >= 10000) {
          networkRecoveries = 0
          mediaRecoveries = 0
        }
      } else {
        stableSince = 0
      }
      lastTime = current
    }
    const resetStable = (): void => { stableSince = 0 }
    video.addEventListener('timeupdate', onProgress)
    video.addEventListener('waiting', resetStable)
    video.addEventListener('seeking', resetStable)
    hls.on(Hls.Events.DESTROYING, () => {
      video.removeEventListener('timeupdate', onProgress)
      video.removeEventListener('waiting', resetStable)
      video.removeEventListener('seeking', resetStable)
    })
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return
      switch (data.type) {
        case Hls.ErrorTypes.NETWORK_ERROR:
          if (!live && onRefresh) {
            // A stale token needs fresh catalog/HTML resolution, not startLoad on the same URL.
            hls.destroy()
            hlsStore.delete(art)
            onState?.('error')
            onRefresh()
            break
          }
          // 网络错误（含 404 分片）：有限次重试加载，避免无限循环
          // 网络错误（含 404 分片）：有限次重试加载；活实例超限改走地址刷新（手动恢复路径同样给一次机会）
          if (++networkRecoveries <= 3) {
            hls.startLoad()
          } else if (onRefresh) {
            hls.destroy()
            hlsStore.delete(art)
            onState?.('error')
            onRefresh()
          } else {
            hls.destroy()
            hlsStore.delete(art)
            onState?.('error')
            art.notice.show = '网络连接不稳定，正在自动恢复…'
          }
          break
        case Hls.ErrorTypes.MEDIA_ERROR:
          // 解码错误：recoverMediaError 最多尝试 2 次，之后换源提示
          if (++mediaRecoveries <= 2) {
            hls.recoverMediaError()
          } else {
            hls.destroy()
            hlsStore.delete(art)
            onState?.('error')
            art.notice.show = '画面解码暂时失败，正在尝试恢复…'
          }
          break
        default:
          hls.destroy()
          hlsStore.delete(art)
          onState?.('error')
          art.notice.show = '这条线路暂时不可用，正在为你恢复…'
          break
      }
    })
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = url
  } else {
    onState?.('error')
    art.notice.show = '当前环境不支持 HLS 播放'
  }
}

/** ArtPlayer 自定义类型：flv（mpegts.js，直播场景） */
function playFlv(
  video: HTMLVideoElement,
  url: string,
  art: Artplayer,
  onState?: (state: MediaState) => void
): void {
  if (art.isDestroy) return
  destroyExtra(art)
  if (!mpegts.isSupported()) {
    onState?.('error')
    art.notice.show = '当前环境不支持 FLV 播放'
    return
  }

  const session: FlvSession = createFlvSession({
    createPlayer: () =>
      mpegts.createPlayer(
        { type: 'flv', url, isLive: true },
        {
          enableWorker: true,
          liveBufferLatencyChasing: true,
          liveBufferLatencyMaxLatency: 3,
          liveBufferLatencyMinRemain: 1,
          lazyLoad: false
        }
      ),
    attachPlayer: (player) => player.attachMediaElement(video),
    errorEvent: mpegts.Events.ERROR,
    isActive: () => !art.isDestroy && flvStore.get(art) === session,
    onRetry: (attempt) => {
      onState?.('buffering')
      art.notice.show = `直播流中断，正在重连（${attempt}/2）…`
    },
    onError: () => {
      onState?.('error')
      art.notice.show = '直播流加载失败，请切换频道'
    }
  })
  flvStore.set(art, session)
  session.start()
}

export default function Player({
  url,
  mediaUrl,
  title,
  startAt = 0,
  live = false,
  switchToken = 0,
  onProgress,
  onRefresh,
  onEnded,
  onNext,
  hasNext,
  nextTitle,
  className,
  rate = 1,
  theme = '#e44c34',
  fit = 'contain'
}: PlayerProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  const startedRef = useRef(false)
  const [mediaState, setMediaState] = useState<MediaState>('loading')
  const [cacheStatus, setCacheStatus] = useState<VideoCacheStatus | null>(null)
  const [showUpNext, setShowUpNext] = useState(false)
  const fitRef = useRef<VideoFit>(fit)
  fitRef.current = fit
  /** 已预热过的 seek 位置，避免拖动过程中重复发 IPC */
  const lastWarmRef = useRef(0)
  const mediaUrlRef = useRef(mediaUrl)
  mediaUrlRef.current = mediaUrl
  const callbacksRef = useRef({
    setMediaState,
    setCacheStatus,
    setShowUpNext,
    showUpNext: false
  })
  callbacksRef.current.showUpNext = showUpNext
  /** 实例内跨换源共享的状态：恢复位置待应用、刷新防重、缓存客户端与看门狗代际 */
  const sessionRef = useRef<{
    resumePending: boolean
    startAt: number
    refreshRequested: boolean
    cacheClient: ReturnType<typeof createPlaybackCacheClient> | null
    cacheUrl: string
    generation: number
    lastVodTime: number
    lastVodAdvance: number
    vodStableSince: number
    vodStallAttempts: number
    ensureCacheClient?: (sourceUrl: string) => void
    restartPlayback?: () => void
  }>({
    resumePending: false,
    startAt: 0,
    refreshRequested: false,
    cacheClient: null,
    cacheUrl: '',
    generation: 0,
    lastVodTime: 0,
    lastVodAdvance: Date.now(),
    vodStableSince: 0,
    vodStallAttempts: 0
  })

  // 回调引用，避免重建播放器
  const cbRef = useRef({ onProgress, onRefresh, onEnded, onNext, hasNext, nextTitle })
  cbRef.current = { onProgress, onRefresh, onEnded, onNext, hasNext, nextTitle }

  // 实例只建一次：url/mediaUrl/startAt 变化一律走下方的换源 effect，不再整实例重建。
  useEffect(() => {
    if (!containerRef.current) return
    let disposed = false
    startedRef.current = false
    setMediaState('loading')
    const updateState = (state: MediaState): void => {
      if (!disposed) callbacksRef.current.setMediaState(state)
    }

    const type = mediaTypeOf(url)
    const session = sessionRef.current
    session.resumePending = !live && startAt > 3
    session.startAt = startAt
    session.refreshRequested = false
    const trackSettingsAdded = new Set<string>()
    const upsertTrackSetting = (name: string, setting: Parameters<Artplayer['setting']['add']>[0]): void => {
      if (disposed) return
      try {
        if (trackSettingsAdded.has(name)) art.setting.update(setting as never)
        else {
          art.setting.add(setting as never)
          trackSettingsAdded.add(name)
        }
      } catch {
        /* 清单未解析完成时设置面板可能不可用 */
      }
    }
    const levelLabel = (level: { height?: number; width?: number; bitrate?: number; name?: string }): string => {
      if (level.name && level.name.trim() && !/^\d+$/.test(level.name.trim())) return level.name.trim()
      if (level.height && level.height > 0) return `${level.height}P`
      if (level.bitrate && level.bitrate > 0) return `${Math.round(level.bitrate / 1000)} kbps`
      return '未知清晰度'
    }
    const syncHlsSettings = (hls: Hls): void => {
      if (disposed || live || hlsStore.get(art) !== hls) return
      const levels = hls.levels ?? []
      if (levels.length > 1) {
        const current = hls.currentLevel
        upsertTrackSetting('quality', {
          name: 'quality',
          html: '清晰度',
          tooltip: current >= 0 && levels[current] ? levelLabel(levels[current]) : '自动',
          selector: [
            { html: '自动', default: hls.manualLevel === -1 },
            ...levels.map((level, index) => ({
              html: levelLabel(level),
              default: index === hls.manualLevel
            }))
          ],
          onSelect(item: { html: string }) {
            const label = String(item.html)
            try {
              if (label === '自动') hls.currentLevel = -1
              else {
                const nextIndex = levels.findIndex((level) => levelLabel(level) === label)
                if (nextIndex >= 0) hls.currentLevel = nextIndex
              }
              art.notice.show = label === '自动' ? '清晰度已切换为自动' : `清晰度已切换为 ${label}`
            } catch {
              art.notice.show = '清晰度切换失败，请稍后重试'
            }
            // 刷新选择态，避免面板残留旧选中项
            syncHlsSettings(hls)
          }
        } as never)
      }
      const audioTracks = hls.allAudioTracks ?? []
      if (audioTracks.length > 1) {
        upsertTrackSetting('audio-track', {
          name: 'audio-track',
          html: '音轨',
          tooltip: audioTracks[hls.audioTrack]?.name ?? '默认',
          selector: audioTracks.map((track, index) => ({
            html: track.name || track.lang || `音轨 ${index + 1}`,
            default: index === hls.audioTrack
          })),
          onSelect(item: { html: string }) {
            const label = String(item.html)
            const nextIndex = audioTracks.findIndex((track) => (track.name || track.lang || `音轨 ${audioTracks.indexOf(track) + 1}`) === label)
            try {
              if (nextIndex >= 0) hls.audioTrack = nextIndex
              art.notice.show = `音轨已切换为 ${label}`
            } catch {
              art.notice.show = '音轨切换失败，请稍后重试'
            }
            syncHlsSettings(hls)
          }
        } as never)
      }
      const subtitleTracks = hls.allSubtitleTracks ?? []
      if (subtitleTracks.length > 0) {
        upsertTrackSetting('subtitle-track', {
          name: 'subtitle-track',
          html: '字幕',
          tooltip: hls.subtitleDisplay && subtitleTracks[hls.subtitleTrack]
            ? (subtitleTracks[hls.subtitleTrack].name || subtitleTracks[hls.subtitleTrack].lang || '已开启')
            : '关闭',
          selector: [
            { html: '关闭', default: !hls.subtitleDisplay },
            ...subtitleTracks.map((track, index) => ({
              html: track.name || track.lang || `字幕 ${index + 1}`,
              default: hls.subtitleDisplay && index === hls.subtitleTrack
            }))
          ],
          onSelect(item: { html: string }) {
            const label = String(item.html)
            try {
              if (label === '关闭') {
                hls.subtitleDisplay = false
                art.notice.show = '字幕已关闭'
              } else {
                const nextIndex = subtitleTracks.findIndex((track) => (track.name || track.lang || `字幕 ${subtitleTracks.indexOf(track) + 1}`) === label)
                if (nextIndex >= 0) {
                  hls.subtitleTrack = nextIndex
                  hls.subtitleDisplay = true
                }
                art.notice.show = `字幕已切换为 ${label}`
              }
            } catch {
              art.notice.show = '字幕切换失败，请稍后重试'
            }
            syncHlsSettings(hls)
          }
        } as never)
      }
    }
    const art = new Artplayer({
      container: containerRef.current,
      url,
      type,
      customType: {
        m3u8: (video, source, instance) => playM3u8(video, source, instance, live, updateState,
          () => requestRefresh(true),
          (hls) => {
            if (disposed) return
            hls.on(Hls.Events.MANIFEST_PARSED, () => syncHlsSettings(hls))
            hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => syncHlsSettings(hls))
            hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => syncHlsSettings(hls))
            hls.on(Hls.Events.LEVEL_SWITCHED, () => syncHlsSettings(hls))
          }),
        flv: (video, source, instance) => playFlv(video, source, instance, updateState)
      },
      autoplay: true,
      muted: false,
      autoSize: false,
      autoMini: false,
      fullscreen: true,
      fullscreenWeb: true,
      pip: true,
      setting: true,
      playbackRate: true,
      aspectRatio: false,
      screenshot: false,
      hotkey: true,
      theme,
      volume: 0.8,
      flip: false,
      lock: !live,
      fastForward: true,
      // 播放位置由应用的 startAt 恢复，避免 Artplayer 内部存储绕过应用设置。
      autoPlayback: false,
      airplay: false,
      playsInline: true,
      lang: 'zh-cn'
    })

    artRef.current = art
    const requestRefresh = (automatic: boolean): void => {
      const current = sessionRef.current
      if (disposed || live || current.refreshRequested || !cbRef.current.onRefresh) return
      current.refreshRequested = true
      const position = current.resumePending ? current.startAt : art.currentTime
      cbRef.current.onRefresh(position, art.duration, automatic)
    }
    callbacksRef.current.setCacheStatus(null)
    const ensureCacheClient = (sourceUrl: string): void => {
      if (live || mediaTypeOf(sourceUrl) !== 'm3u8') return
      if (session.cacheClient && session.cacheUrl === sourceUrl) return
      session.cacheClient?.close()
      session.cacheClient = createPlaybackCacheClient(
        window.libretv.vod, sourceUrl, session.startAt,
        () => session.resumePending ? session.startAt : art.currentTime,
        (status) => { if (!disposed) callbacksRef.current.setCacheStatus(status) }
      )
      session.cacheUrl = sourceUrl
    }
    if (!live && type === 'm3u8') ensureCacheClient(url)
    const cacheTimer = window.setInterval(() => {
      if (!disposed) void session.cacheClient?.update()
    }, 2000)

    const applyFit = (value: VideoFit): void => {
      try {
        art.video.style.objectFit = value
        art.video.style.width = '100%'
        art.video.style.height = '100%'
      } catch {
        /* 播放器尚未挂载 video */
      }
    }
    applyFit(fitRef.current)

    const readSnapshot = (): PlayerSnapshot => {
      let position = 0
      let duration = 0
      let wasPlaying = false
      let muted = false
      let volume = 0.8
      try {
        position = art.currentTime ?? 0
        duration = art.duration ?? 0
        wasPlaying = !art.video.paused && !art.video.ended
        muted = Boolean(art.muted)
        volume = art.volume ?? 0.8
      } catch {
        /* 播放器尚未 ready 时使用安全默认值 */
      }
      return { position, duration, wasPlaying, muted, volume, live }
    }

    const report = (force = false): void => {
      if (disposed || live) return
      const pos = art.currentTime ?? 0
      const dur = art.duration ?? 0
      cbRef.current.onProgress?.(pos, dur, force)
    }

    const controls: PlayerControls = {
      pauseAndSnapshot: () => {
        const snap = readSnapshot()
        try {
          art.pause()
        } catch {
          /* ignore */
        }
        report(true)
        return snap
      },
      pause: () => {
        try {
          art.pause()
        } catch {
          /* ignore */
        }
        report(true)
      },
      resume: (snap) => {
        if (disposed || !snap?.wasPlaying) return
        try {
          art.muted = snap.muted
          art.volume = snap.volume
          // 直播暂停后恢复时回到直播边缘，避免落后几分钟
          if (live) {
            const duration = art.duration
            if (Number.isFinite(duration) && duration > 1) art.currentTime = duration - 1
          }
          void Promise.resolve(art.play()).catch(() => undefined)
        } catch {
          /* ignore */
        }
      },
      setVideoVisible: (visible) => {
        try {
          art.video.style.visibility = visible ? '' : 'hidden'
        } catch {
          /* ignore */
        }
      },
      forceReport: () => report(true),
      restoreFullscreen: () => {
        try {
          art.fullscreen = true
        } catch {
          /* 浏览器可能拒绝非用户手势触发的全屏，忽略即可 */
        }
      },
      togglePlayback: () => {
        try {
          art.toggle()
        } catch {
          /* ignore */
        }
      },
      seekBy: (seconds) => {
        if (live || disposed || art.isDestroy) return
        try {
          const duration = art.duration
          const next = Number.isFinite(duration) && duration > 0
            ? Math.max(0, Math.min(duration - 0.5, art.currentTime + seconds))
            : Math.max(0, art.currentTime + seconds)
          art.currentTime = next
          art.notice.show = seconds > 0 ? `快进 ${Math.round(seconds)} 秒` : `快退 ${Math.round(-seconds)} 秒`
        } catch {
          /* ignore */
        }
      },
      showControls: () => {
        try {
          art.controls.show = true
        } catch {
          /* ignore */
        }
      },
      toggleFullscreen: () => {
        try {
          art.fullscreen = !art.fullscreen
        } catch {
          /* 浏览器可能拒绝非用户手势触发的全屏，忽略即可 */
        }
      }
    }
    const unregisterControls = registerPlayerControls(controls)

    art.on('ready', () => {
      if (disposed) return
      applyFit(fitRef.current)
      updateState('ready')
      if (!live && session.startAt > 3) {
        try {
          art.currentTime = session.startAt
        } catch {
          /* ignore */
        }
      }
      session.resumePending = false
      if (!live && rate !== 1) {
        try {
          art.playbackRate = rate
        } catch {
          /* ignore */
        }
      }
    })

    /** 直播：跳回直播边缘（播放列表窗口末尾） */
    const goLive = (): void => {
      if (disposed || art.isDestroy) return
      try {
        const duration = art.duration
        if (Number.isFinite(duration) && duration > 1) art.currentTime = Math.max(0, duration - 1)
        void Promise.resolve(art.play()).catch(() => undefined)
        art.notice.show = '已回到直播'
      } catch {
        /* ignore */
      }
    }

    if (live) {
      // 直播的总时长只是当前播放列表窗口（常见 30~50s），进度条会误导用户
      try {
        art.controls.remove('progress')
        art.controls.remove('time')
        art.controls.remove('fastForward')
        art.controls.remove('playbackRate')
      } catch {
        /* ignore */
      }
      const hideProgressBar = (): void => {
        containerRef.current?.querySelectorAll<HTMLElement>('.art-progress').forEach((element) => {
          element.style.display = 'none'
        })
      }
      hideProgressBar()
      art.on('ready', hideProgressBar)
      art.controls.add({
        name: 'live-badge',
        position: 'left',
        index: 10,
        html: '<span style="display:inline-flex;align-items:center;gap:5px;padding:0 8px;font-size:11px;font-weight:600;letter-spacing:.08em;color:#6ee7b7"><i style="width:6px;height:6px;border-radius:9999px;background:#34d399;display:inline-block"></i>LIVE</span>'
      })
      art.controls.add({
        name: 'live-edge',
        position: 'right',
        index: 70,
        html: '<span style="font-size:12px">回到直播</span>',
        click: goLive
      })
    }

    // 直播看门狗：画面超过 10 秒没有推进时自动跳回直播边缘，
    // 避免源站窗口滚动/短暂断流后播放器一直停在“缓冲中”
    let lastLiveTime = 0
    let lastLiveAt = Date.now()
    let liveStallAttempts = 0
    const liveWatchdog = live
      ? window.setInterval(() => {
          if (disposed || !art.video || art.video.paused || art.video.ended) return
          if (art.currentTime > lastLiveTime + 0.25) {
            lastLiveTime = art.currentTime
            lastLiveAt = Date.now()
            liveStallAttempts = 0
            return
          }
          if (Date.now() - lastLiveAt > 12000) {
            // 连续两次跳直播边缘仍无进展，说明源站窗口/网络有问题，停止反复跳转
            if (liveStallAttempts < 2) {
              liveStallAttempts += 1
              goLive()
            } else if (liveStallAttempts === 2) {
              liveStallAttempts += 1
              art.notice.show = '直播源响应缓慢，可切换频道'
            }
            lastLiveAt = Date.now()
          }
        }, 2500)
      : 0

    session.vodStallAttempts = 0
    session.lastVodAdvance = Date.now()
    const vodWatchdog = !live ? window.setInterval(() => {
      if (disposed || art.isDestroy || art.video.paused || art.video.ended || art.video.seeking) {
        session.lastVodAdvance = Date.now()
        session.vodStableSince = 0
        return
      }
      const now = Date.now()
      const current = art.currentTime
      if (current > session.lastVodTime + 0.25) {
        if (current - session.lastVodTime < 5) session.vodStableSince ||= now
        else session.vodStableSince = 0
        if (session.vodStableSince && now - session.vodStableSince >= 15000) session.vodStallAttempts = 0
        session.lastVodTime = current
        session.lastVodAdvance = now
        return
      }
      if (now - session.lastVodAdvance < 15000) return
      const hls = hlsStore.get(art)
      if (hls && session.vodStallAttempts < 2) {
        session.vodStallAttempts += 1
        // 恢复分片加载而不重建视频元素，保留进度和已缓存内容。
        hls.startLoad(current)
        art.notice.show = `网络波动，正在继续加载（${session.vodStallAttempts}/2）…`
      } else if (session.vodStallAttempts === 2) {
        session.vodStallAttempts += 1
        art.notice.show = '源站持续响应缓慢，可暂停等待缓存或切换线路'
        requestRefresh(true)
      }
      session.vodStableSince = 0
      session.lastVodAdvance = now
    }, 2500) : 0

    // 每 5 秒保存一次进度
    const timer = window.setInterval(() => {
      if (!disposed && !live && !art.video.paused && art.currentTime > 0) report()
    }, 5000)

    art.on('video:timeupdate', () => {
      if (!startedRef.current && art.currentTime > 0.5) startedRef.current = true
      if (!live && cbRef.current.hasNext && cbRef.current.nextTitle && art.duration > 0) {
        const remaining = art.duration - art.currentTime
        callbacksRef.current.setShowUpNext(remaining > 0 && remaining <= 15)
      } else if (callbacksRef.current.showUpNext) {
        callbacksRef.current.setShowUpNext(false)
      }
    })

    // 拖动进度条过程中就预热目标位置：松手时目标分片往往已经在本地缓存里。
    // ArtPlayer 的内置进度条会在拖动时修改 video.currentTime，这里用 seeking 事件兜底，
    // 同时节流，避免快速拖动时刷出大量 IPC。
    const warmSeek = (position: number): void => {
      const currentMediaUrl = mediaUrlRef.current
      if (disposed || live || !currentMediaUrl) return
      if (!Number.isFinite(position) || position < 5) return
      // 1.5 秒内的重复请求没有意义（源站一旦开始下载就会持续）
      if (Math.abs(position - lastWarmRef.current) < 1.5) return
      lastWarmRef.current = position
      void window.libretv.vod.warmSeek({ mediaUrl: currentMediaUrl, position }).catch(() => undefined)
    }
    art.on('video:seeking', () => {
      try {
        session.lastVodTime = art.video.currentTime
        session.lastVodAdvance = Date.now()
        session.vodStableSince = 0
        void session.cacheClient?.update()
        warmSeek(art.video.currentTime)
        if (!live && cbRef.current.hasNext && cbRef.current.nextTitle && art.duration > 0) {
          callbacksRef.current.setShowUpNext(art.duration - art.currentTime <= 15)
        }
      } catch {
        /* ignore */
      }
    })
    // 部分播放器内核拖动时只触发 progress 事件（未真正 seek），一并覆盖
    const video = art.video
    const onVideoProgress = (): void => {
      try {
        if (disposed || !video.seeking) return
        warmSeek(video.currentTime)
      } catch {
        /* ignore */
      }
    }
    video.addEventListener('progress', onVideoProgress)

    art.on('video:waiting', () => updateState('buffering'))
    art.on('video:stalled', () => updateState('buffering'))
    art.on('video:playing', () => {
      updateState('ready')
      // 刹车：恢复播放即解除暂停标记，同一 update 通道把 paused=false 送到主进程预取器。
      void session.cacheClient?.update(false)
    })
    art.on('video:canplay', () => updateState('ready'))
    art.on('video:error', () => {
      updateState('error')
      requestRefresh(true)
    })
    // 暂停/结束时强制落盘，保证隐私模式进入瞬间的位置准确
    art.on('video:pause', () => {
      report(true)
      // 刹车：暂停时通知缓存客户端同步暂停状态（paused=true），主进程预取器据此停止补位。
      void session.cacheClient?.update(true)
    })
    art.on('video:ended', () => {
      if (disposed) return
      callbacksRef.current.setShowUpNext(false)
      if (live) {
        // 直播列表窗口播到末尾不是“播完”，回到直播边缘继续
        goLive()
        return
      }
      report(true)
      cbRef.current.onEnded?.()
    })

    // 下一集按钮
    if (!live) {
      art.controls.add({
        name: 'next',
        position: 'right',
        html: '<span style="font-size:12px">下一集</span>',
        click: () => cbRef.current.onNext?.()
      })
    }

    const dispose = (): void => {
      if (disposed) return
      disposed = true
      window.clearInterval(timer)
      window.clearInterval(cacheTimer)
      session.cacheClient?.close()
      session.cacheClient = null
      session.cacheUrl = ''
      if (vodWatchdog) window.clearInterval(vodWatchdog)
      if (liveWatchdog) window.clearInterval(liveWatchdog)
      unregisterControls()
      video.removeEventListener('progress', onVideoProgress)
      destroyExtra(art)
      if (artRef.current === art) artRef.current = null
    }
    art.on('destroy', dispose)
    session.ensureCacheClient = ensureCacheClient
    session.restartPlayback = () => {
      if (disposed || art.isDestroy) return
      const target = session.resumePending && session.startAt > 3 ? session.startAt : null
      if (target !== null) {
        session.resumePending = false
        try {
          art.currentTime = target
        } catch {
          /* ignore */
        }
      }
      if (!live) {
        try {
          if (rate !== 1) art.playbackRate = rate
          else if (art.video.playbackRate !== 1) art.playbackRate = 1
        } catch {
          /* ignore */
        }
      }
      startedRef.current = false
      session.lastVodTime = 0
      session.vodStableSince = 0
      session.lastVodAdvance = Date.now()
      void Promise.resolve(art.play()).catch(() => undefined)
    }

    return () => {
      dispose()
      try {
        if (!art.isDestroy) art.destroy(false)
      } catch {
        /* ignore */
      }
    }
    // 实例只建一次；url/mediaUrl/startAt 变化走下方换源 effect。live/rate 在实例内固定（PlayerPage 恒为点播）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 画面比例切换不重建播放器，只改 video 的 object-fit
  useEffect(() => {
    const art = artRef.current
    if (!art) return
    try {
      art.video.style.objectFit = fit
      art.video.style.width = '100%'
      art.video.style.height = '100%'
    } catch {
      /* ignore */
    }
  }, [fit])

  // 换源：切集（url 变化）或恢复（switchToken 递增）时对现有实例做轻量切换，
  // 不整实例重建（音量/倍速/全屏/锁屏随实例保留；startAt 只在换集时应用一次）。
  const appliedUrlRef = useRef(url)
  const appliedTokenRef = useRef(switchToken)
  const firstRenderRef = useRef(true)
  useEffect(() => {
    if (firstRenderRef.current) {
      firstRenderRef.current = false
      appliedUrlRef.current = url
      appliedTokenRef.current = switchToken
      return
    }
    const session = sessionRef.current
    const tokenChanged = switchToken !== appliedTokenRef.current
    const urlChanged = url !== appliedUrlRef.current
    appliedTokenRef.current = switchToken
    if (!urlChanged && !tokenChanged) return
    // startAt 只在换集（url 变化）时应用一次；同地址恢复不重复 seek（位置由 PlayerPage 保留决策）。
    if (urlChanged) session.resumePending = !live && startAt > 3
    session.startAt = startAt
    session.refreshRequested = false
    session.generation += 1
    appliedUrlRef.current = url
    const art = artRef.current
    if (!art || art.isDestroy) return
    if (tokenChanged && !urlChanged) {
      // 同地址恢复：仅原位重载当前源（有 hls 实例走 startLoad，无实例换入同一 url 即重新拉取）。
      const hls = hlsStore.get(art)
      callbacksRef.current.setMediaState('loading')
      startedRef.current = false
      if (hls) {
        try {
          hls.startLoad()
          session.restartPlayback?.()
          return
        } catch {
          /* 落入下方同地址 switchUrl */
        }
      }
      void art.switchUrl(url).catch(() => undefined)
      return
    }
    // url 变化：清旧实例的轨道设置项（新清单解析后由 syncHlsSettings 按新源重建）
    for (const settingName of ['quality', 'audio-track', 'subtitle-track']) {
      try {
        art.setting.remove(settingName)
      } catch {
        /* ignore */
      }
    }
    callbacksRef.current.setMediaState('loading')
    startedRef.current = false
    session.ensureCacheClient?.(url)
    // FLV 直播经 art.url setter 走既有 playFlv 重连路径（销毁旧会话并新建）；
    // HLS/普通 url 走 switchUrl → url setter → customType，旧实例由 destroyExtra 回收。
    void art.switchUrl(url).then(() => {
      if (art.isDestroy) return
      session.restartPlayback?.()
    }).catch(() => undefined)
  }, [url, mediaUrl, live, startAt, switchToken])

  return (
    <div className={cx('relative', className)}>
      <div ref={containerRef} className="player-shell h-full w-full" title={title} />
      {!live && cacheStatus && cacheStatus.state !== 'idle' && (
        <div className="pointer-events-none absolute bottom-14 left-3 z-[6] max-w-[90%] rounded-md bg-black/50 px-2 py-1 text-[11px] text-white/75" role="status">
          {cacheStatus.state === 'complete'
            ? '已缓存至片尾'
            : cacheStatus.state === 'error'
              ? '后台缓存暂不可用，正在按需播放'
              : `已缓存至 ${Math.floor(cacheStatus.cachedUntil / 60)}:${String(Math.floor(cacheStatus.cachedUntil % 60)).padStart(2, '0')}${cacheStatus.state === 'limited' ? ' · 已达缓存或空间上限' : ' · 持续缓存中'}`}
        </div>
      )}
      {mediaState !== 'ready' && (
        <div className="pointer-events-none absolute inset-0 z-[5] flex flex-col items-center justify-center gap-3 bg-ink-1000/45 backdrop-blur-[1.5px]">
          <span className="player-buffer" aria-hidden>
            {Array.from({ length: 5 }).map((_, index) => (
              <span
                key={index}
                style={{
                  animationDelay: `${index * 0.11}s`,
                  animationDuration: `${0.62 + (index % 2) * 0.18}s`
                }}
              />
            ))}
          </span>
          <span className="text-[11px] font-medium tracking-[0.16em] text-white/70">
            {mediaState === 'loading'
              ? '正在载入视频…'
              : mediaState === 'error'
                ? '播放失败，请切换线路或返回重试'
                : '缓冲中…'}
          </span>
          {mediaState === 'error' && !live && onRefresh && (
            <button
              className="pointer-events-auto rounded-full bg-white/15 px-4 py-2 text-xs text-white"
              onClick={() => {
                const art = artRef.current
                if (art) onRefresh(art.currentTime || startAt, art.duration, false)
              }}
            >刷新播放地址并重试</button>
          )}
          {mediaState === 'error' && <p className="max-w-[420px] px-4 text-center text-[11px] leading-5 text-white/55">已优先自动恢复播放地址；如仍失败，可切换线路或返回详情换源。</p>}
        </div>
      )}
      {!live && showUpNext && hasNext && nextTitle && (
        <div className="pointer-events-auto absolute bottom-16 right-3 z-[7] w-[248px] max-w-[82vw] rounded-xl border border-white/10 bg-black/80 p-3 text-left shadow-2xl backdrop-blur-md" role="status">
          <p className="text-[10px] font-medium tracking-[0.14em] text-white/55">即将播放</p>
          <p className="mt-1 truncate text-[13px] font-semibold text-white">{nextTitle}</p>
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              className="rounded-full bg-white px-3 py-1.5 text-[11px] font-medium text-black transition hover:bg-white/85"
              onClick={() => cbRef.current.onNext?.()}
            >
              立即播放
            </button>
            <button
              type="button"
              className="rounded-full border border-white/15 px-3 py-1.5 text-[11px] text-white/80 transition hover:bg-white/10"
              onClick={() => setShowUpNext(false)}
            >
              稍后再看
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
