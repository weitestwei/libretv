/**
 * 安卓端 window.libretv 实现 —— 把桌面 preload 的同名 API 映射到 Android 的异步 JS 桥。
 *
 * 当前宿主通过 origin/main-frame 校验的 postMessage 通道握手并接收调用；
 * 回调经原始文档专属 reply proxy 返回。兼容旧宿主的三参数 invoke 方法。
 * 所有网络操作都在原生后台线程执行，不会阻塞 WebView 的 JS 线程。
 */

import type { NativePlayParams, ResolvePlayParams, RouteDiscoveryResult, SourceConfig } from '@shared/types'
import type { MusicBridgeProbeRequest, MusicBridgeProbeResponse, MusicBridgeRequest, MusicBridgeTextResponse } from '@shared/musicBridge'
import type { SearchPageRequest, SearchPageResponse, SearchProgress } from '@shared/search'
import type { UpdateStatus } from '@shared/updates'

const searchListeners = new Set<(progress: SearchProgress) => void>()

interface NativeBridge {
  invoke?: (method: string, argsJson: string, callbackId: string) => void
  postMessage?: (message: string) => void
  onmessage?: (event: { data: unknown }) => void
}

declare global {
  interface Window {
    NativeBridge?: NativeBridge
    __nativeCallback?: (id: string, resultJson: string) => void
    __nativeSessionPrefix?: string
    __nativeSessionConnect?: () => void
    __androidBack?: () => boolean
  }
}

const MAX_PENDING_CALLS = 64
// Includes native queue time and the existing 180s music download timeout.
// Timeout releases JS promises; native navigation/close separately retires queued work.
const CALL_TIMEOUT_MS = 5 * 60 * 1000
const pending = new Map<string, {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  send?: () => void
}>()
let seq = 0
let pageHidden = false
let sessionReady = false
let callbackPrefix = createDocumentPrefix()
window.__nativeSessionPrefix = callbackPrefix

function createDocumentPrefix(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function takePending(id: string): ReturnType<typeof pending.get> {
  const entry = pending.get(id)
  if (entry) {
    pending.delete(id)
    clearTimeout(entry.timer)
  }
  return entry
}

function sendPending(id: string): void {
  const entry = pending.get(id)
  const send = entry?.send
  if (!entry || !send) return
  entry.send = undefined
  try {
    send()
  } catch (err) {
    takePending(id)?.reject(err instanceof Error ? err : new Error(String(err)))
  }
}

window.addEventListener('pagehide', () => {
  pageHidden = true
  sessionReady = false
  try {
    window.NativeBridge?.postMessage?.(JSON.stringify({ type: 'pagehide', prefix: callbackPrefix }))
  } catch { /* Native navigation/close also invalidates this session. */ }
  for (const id of pending.keys()) {
    takePending(id)?.reject(new Error('页面已关闭，原生调用已结束'))
  }
})
window.addEventListener('pageshow', () => {
  // The first pageshow follows module evaluation; keep the already registered prefix then.
  if (pageHidden) {
    callbackPrefix = createDocumentPrefix()
    window.__nativeSessionPrefix = callbackPrefix
    sessionReady = false
  }
  pageHidden = false
  connectSession()
})

// 旧宿主也使用此回调；新通道只将匹配文档前缀的消息转发到它。
window.__nativeCallback = (id: string, resultJson: string): void => {
  const entry = takePending(id)
  if (!entry) return
  try {
    const parsed = JSON.parse(resultJson) as { ok: boolean; data?: unknown; error?: string } | null
    if (!parsed || typeof parsed.ok !== 'boolean') throw new Error('Invalid native response')
    if (parsed.ok) entry.resolve(parsed.data)
    else entry.reject(new Error(parsed.error || '原生调用失败'))
  } catch {
    entry.reject(new Error('原生返回了非法数据'))
  }
}

function connectSession(): void {
  const bridge = window.NativeBridge
  if (!bridge?.postMessage || pageHidden) return
  bridge.onmessage = (event): void => {
    if (pageHidden || typeof event.data !== 'string') return
    let payload: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(event.data)
      if (!parsed || typeof parsed !== 'object') return
      payload = parsed as Record<string, unknown>
    } catch { return }
    if (payload.prefix !== callbackPrefix) return
    if (payload.type === 'ready') {
      sessionReady = true
      for (const id of pending.keys()) sendPending(id)
    } else if (payload.type === 'callback' && typeof payload.id === 'string' && typeof payload.result === 'string') {
      window.__nativeCallback?.(payload.id, payload.result)
    } else if (payload.type === 'search-progress' && sessionReady) {
      const progress = payload.progress as SearchProgress | undefined
      if (!progress || typeof progress.requestId !== 'string' || !progress.response ||
          !Array.isArray(progress.response.items) || typeof progress.done !== 'boolean') return
      for (const listener of searchListeners) {
        try { listener(progress) } catch { /* One retired subscriber cannot block other listeners. */ }
      }
    } else if (payload.type === 'playback' && sessionReady && typeof payload.command === 'string') {
      const playback = (window as unknown as {
        __nativePlaybackCmd?: (command: string, positionMs?: number) => void
      }).__nativePlaybackCmd
      playback?.(payload.command, typeof payload.positionMs === 'number' ? payload.positionMs : 0)
    }
  }
  // Native prompts this again at onPageCommitVisible if the initial message was provisional.
  bridge.postMessage(JSON.stringify({ type: 'session', prefix: callbackPrefix }))
}
window.__nativeSessionConnect = connectSession
try { connectSession() } catch { /* invoke reports transport failures to its caller. */ }

function invoke(method: string, args: Record<string, unknown> = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const bridge = window.NativeBridge
    if (!bridge || (!bridge.postMessage && !bridge.invoke) || pageHidden) {
      reject(new Error(pageHidden ? '页面已关闭' : 'NativeBridge 未就绪，请更新 Android System WebView'))
      return
    }
    if (pending.size >= MAX_PENDING_CALLS) {
      reject(new Error('原生请求过多，请稍后重试'))
      return
    }
    let argsJson: string
    try {
      argsJson = JSON.stringify(args)
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }
    const id = `cb_${callbackPrefix}_${++seq}`
    const timer = setTimeout(() => {
      takePending(id)?.reject(new Error('原生调用超时，请重试'))
      if (method === 'vod.searchPage' && typeof args.requestId === 'string') {
        void invoke('vod.cancelSearch', { requestId: args.requestId }).catch(() => undefined)
      }
    }, method === 'vod.searchPage' ? 15_000 : CALL_TIMEOUT_MS)
    const send = (): void => {
      if (bridge.postMessage) {
        bridge.postMessage(JSON.stringify({ type: 'invoke', method, args: argsJson, id }))
      } else {
        bridge.invoke!(method, argsJson, id)
      }
    }
    pending.set(id, { resolve, reject, timer, send })
    if (!bridge.postMessage || sessionReady) sendPending(id)
    else {
      try { connectSession() } catch (err) {
        takePending(id)?.reject(err instanceof Error ? err : new Error(String(err)))
      }
    }
  })
}

export type AndroidPlayParams = NativePlayParams

const androidStealthState = {
  active: false,
  mode: null,
  template: 'excel' as const,
  hotkeyStatus: { normal: false, panic: false },
  platformSupported: false
}

/** 安卓原生下载分片大小：512KB 原始字节 → 约 700KB base64 */
const AUDIO_CHUNK = 512 * 1024

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

interface AndroidAudioDownloadInfo {
  token: string
  size: number
  contentType?: string
  fileName: string
}

export const androidApi = {
  sources: {
    list: () => invoke('sources.list'),
    add: (payload: {
      name: string
      api: string
      provider?: SourceConfig['provider']
      referer?: string
      userAgent?: string
      allowLocalNetwork?: boolean
    }) => invoke('sources.add', payload),
    update: (patch: object) => invoke('sources.update', patch as Record<string, unknown>),
    remove: (id: string) => invoke('sources.remove', { id }),
    test: (id: string) => invoke('sources.test', { id }),
    reorder: (ids: string[]) => invoke('sources.reorder', { ids }),
    discover: (id: string): Promise<RouteDiscoveryResult> => invoke('sources.discover', { id }) as Promise<RouteDiscoveryResult>,
    selectRoute: (id: string, routeId: string): Promise<SourceConfig> => invoke('sources.selectRoute', { id, routeId }) as Promise<SourceConfig>
  },
  vod: {
    search: (keyword: string) => invoke('vod.search', { keyword }),
    searchPage: (payload: SearchPageRequest): Promise<SearchPageResponse> =>
      invoke('vod.searchPage', payload as unknown as Record<string, unknown>) as Promise<SearchPageResponse>,
    cancelSearch: (requestId: string): Promise<unknown> => invoke('vod.cancelSearch', { requestId }),
    onSearchProgress: (listener: (progress: SearchProgress) => void): (() => void) => {
      searchListeners.add(listener)
      return () => { searchListeners.delete(listener) }
    },
    home: (force = false) => invoke('vod.home', { force }),
    browse: (payload: {
      category: 'latest' | 'movie' | 'tv' | 'variety' | 'anime' | 'doc'
      page?: number
      year?: string
      sort?: 'new' | 'hot' | 'score'
    }) => invoke('vod.browse', payload as unknown as Record<string, unknown>),
    detail: (payload: { sourceId: string; vodId: string | number; fresh?: boolean }) =>
      invoke('vod.detail', { sourceId: payload.sourceId, vodId: String(payload.vodId), ...(payload.fresh === undefined ? {} : { fresh: payload.fresh }) }),
    /** 安卓返回 { url, referer, userAgent, kind, playTicket? } 对象 */
    resolvePlay: (payload: ResolvePlayParams) => invoke('vod.resolvePlay', payload as unknown as Record<string, unknown>),
    // Android 的缓存生命周期随原生 PlayerActivity 管理。
    cacheStart: (_payload: { url: string; position: number }): Promise<string | null> => Promise.resolve(null),
    cacheUpdate: (_payload: { sessionId: string; position: number }): Promise<null> => Promise.resolve(null),
    cacheStop: (_payload: { sessionId: string }): Promise<boolean> => Promise.resolve(false)
  },
  favorites: {
    list: () => invoke('favorites.list'),
    toggle: (payload: object) => invoke('favorites.toggle', payload as Record<string, unknown>)
  },
  history: {
    list: () => invoke('history.list'),
    upsert: (item: object) => invoke('history.upsert', item as Record<string, unknown>),
    remove: (key: string) => invoke('history.remove', { key }),
    clear: () => invoke('history.clear'),
    get: (key: string) => invoke('history.get', { key })
  },
  live: {
    sourcesList: () => invoke('live.sources.list'),
    sourcesAdd: (payload: { name: string; url: string; allowLocalNetwork?: boolean }) => invoke('live.sources.add', payload),
    sourcesUpdate: (patch: object) => invoke('live.sources.update', patch as Record<string, unknown>),
    sourcesRemove: (id: string) => invoke('live.sources.remove', { id }),
    channels: (forceRefresh = false) => invoke('live.channels', { forceRefresh }),
    favoritesList: () => invoke('live.favorites.list'),
    favoritesToggle: (payload: object) =>
      invoke('live.favorites.toggle', payload as Record<string, unknown>),
    channelAdd: (channel: object) => invoke('live.channel.add', channel as Record<string, unknown>)
  },
  subscription: {
    import: (payload: { text?: string; url?: string }) => invoke('subscription.import', payload)
  },
  settings: {
    get: () => invoke('settings.get'),
    update: (patch: object) => invoke('settings.update', patch as Record<string, unknown>)
  },
  system: {
    proxyInfo: () => Promise.reject(new Error('安卓端不开本地代理（原生播放器直接带请求头）')),
    /** React 首帧提交后通知原生撤掉启动页 */
    ready: () => invoke('app.ready'),
    version: () => invoke('system.version'),
    cacheStats: () => invoke('system.cacheStats'),
    cacheClear: () => invoke('system.cacheClear'),
    clearData: (payload: {
      history?: boolean
      favorites?: boolean
      liveFavorites?: boolean
      liveCache?: boolean
    }) => invoke('system.clearData', payload),
    openExternal: (url: string) => invoke('system.openExternal', { url })
  },
  updates: {
    status: (): Promise<UpdateStatus> => invoke('updates.status') as Promise<UpdateStatus>,
    check: (): Promise<UpdateStatus> => invoke('updates.check') as Promise<UpdateStatus>,
    download: (): Promise<UpdateStatus> => invoke('updates.download') as Promise<UpdateStatus>,
    cancel: (): Promise<UpdateStatus> => invoke('updates.cancel') as Promise<UpdateStatus>,
    install: (): Promise<UpdateStatus> => invoke('updates.install') as Promise<UpdateStatus>
  },
  window: {
    minimize: () => undefined,
    maximize: () => undefined,
    close: () => undefined,
    isMaximized: () => Promise.resolve(false),
    onMaximizedChange: () => () => undefined
  },
  // 摸鱼模式是桌面端专属能力，安卓端保持同形 API 但全部 no-op
  stealth: {
    get: () => Promise.resolve(androidStealthState),
    enter: () => Promise.resolve(androidStealthState),
    hide: () => Promise.resolve(androidStealthState),
    exit: () => Promise.resolve(androidStealthState),
    setRecording: () => Promise.resolve(false),
    onEntered: () => () => undefined,
    onExited: () => () => undefined,
    onAutoPause: () => () => undefined,
    onShortcutStatus: () => () => undefined
  },
  /** 音乐播放器：后台保活开关 */
  music: {
    setBackground: (active: boolean) => invoke('music.background', { active }),
    /** 后台播放：拉起前台服务并登记当前曲目元信息（仅安卓生效） */
    playbackStart: (info: {
      title: string
      artist: string
      artwork?: string
      duration?: number
      position?: number
      playing: boolean
    }) => invoke('music.playbackStart', info),
    /** 后台播放：上报元信息 / 播放状态 / 每秒进度（仅安卓生效） */
    playbackState: (payload: {
      type: 'metadata' | 'playing' | 'position'
      title?: string
      artist?: string
      artwork?: string
      duration?: number
      position?: number
      playing?: boolean
    }) => invoke('music.playbackState', payload),
    /** 后台播放：停止前台服务、撤掉通知（仅安卓生效） */
    playbackStop: () => invoke('music.playbackStop'),
    fetchText: (url: string) =>
      invoke('music.fetchText', { url }) as Promise<string>,
    postForm: (url: string, form: Record<string, string | number | undefined>) =>
      invoke('music.postForm', { url, form }) as Promise<string>,
    request: (payload: MusicBridgeRequest) =>
      invoke('music.request', payload as unknown as Record<string, unknown>) as Promise<MusicBridgeTextResponse>,
    probeAudio: (payload: MusicBridgeProbeRequest) =>
      invoke('music.probeAudio', payload as unknown as Record<string, unknown>) as Promise<MusicBridgeProbeResponse>,
    fetchAudio: async (payload: { url: string; fileName?: string; headers?: Record<string, string> }) => {
      const info = (await invoke('music.downloadStart', payload)) as AndroidAudioDownloadInfo
      const parts: Uint8Array[] = []
      let offset = 0
      while (offset < info.size) {
        const length = Math.min(AUDIO_CHUNK, info.size - offset)
        const chunk = (await invoke('music.downloadChunk', {
          token: info.token,
          offset,
          length
        })) as string
        const bytes = decodeBase64(chunk)
        if (bytes.length === 0) throw new Error('下载中断，请重试')
        parts.push(bytes)
        offset += bytes.length
      }
      const merged = new Uint8Array(info.size)
      let position = 0
      for (const part of parts) {
        merged.set(part, position)
        position += part.length
      }
      return { ...info, bytes: merged }
    },
    saveAudio: (payload: { token: string; fileName: string }) =>
      invoke('music.downloadSave', payload) as Promise<{ path: string }>,
    releaseAudio: (token: string) =>
      invoke('music.downloadRelease', { token }) as Promise<void>
  },
  /** 原生播放器专用 */
  player: {
    play: (params: AndroidPlayParams) => invoke('player.play', params as unknown as Record<string, unknown>)
  }
}

export type AndroidApi = typeof androidApi

/** 安装到 window.libretv（安卓构建入口调用） */
export function installAndroidBridge(): void {
  ;(window as unknown as { libretv: AndroidApi }).libretv = androidApi
}
