import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type { SourceConfig, VodItem } from '@shared/types'
import { parsePlaySources } from '@shared/vod'
import Loading from '../components/Loading'
import EmptyState from '../components/EmptyState'
import Icon from '../components/ui/Icon'
import { useAppStore } from '../state/app'
import { useStealthStore } from '../state/stealth'
import { cx } from '../lib/utils'
import {
  ACCENTS,
  getAccent,
  getPlaybackRate,
  getVideoFit,
  nextVideoFit,
  setVideoFit,
  VIDEO_FITS,
  type VideoFit
} from '../lib/prefs'
import { isAndroid, type ResolvedPlay } from '../mobile/platform'
import { playbackSearchParams, type PlaybackSelection } from '@shared/playbackRecovery'
import { loadVodPlayback } from '../lib/loadVodPlayback'
import { getPlayerControls } from '../lib/playerBus'
import { focusableElements, isEditableTarget } from '../lib/spatialNavigation'
import { getTvNavigationEnabled } from '../lib/tvMode'

// 播放器依赖（hls.js / mpegts.js / artplayer）单独成 chunk：启动时不下载
const Player = lazy(() => import('../components/Player'))

export default function PlayerPage(): JSX.Element {
  const { sourceId = '', vodId = '' } = useParams()
  const [params] = useSearchParams()
  const nav = useNavigate()
  const toast = useAppStore((s) => s.toastShow)
  const settings = useAppStore((s) => s.settings)
  const upsertHistory = useAppStore((s) => s.upsertHistory)
  const accentColor = ACCENTS.find((a) => a.id === getAccent())?.color ?? '#e44c34'
  const initialRate = getPlaybackRate()

  const [vod, setVod] = useState<VodItem | null>(null)
  const [source, setSource] = useState<SourceConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [playUrl, setPlayUrl] = useState('')
  const [lineIndex, setLineIndex] = useState(0)
  const [epIndex, setEpIndex] = useState(0)
  const [showPanel, setShowPanel] = useState(false)
  const [fit, setFit] = useState<VideoFit>(() => getVideoFit())
  const [startAt, setStartAt] = useState(0)
  const [reload, setReload] = useState(0)
  /** 恢复换源令牌：递增即让现有播放器实例原位重载（同地址恢复时地址不变、位置不跳） */
  const [switchToken, setSwitchToken] = useState(0)
  const [resolved, setResolved] = useState<ResolvedPlay | null>(null)
  const lastReport = useRef(0)
  const positionRef = useRef(0)
  const retryCount = useRef(0)
  const nativeLaunched = useRef(false)
  const retrySelection = useRef<{ route: string; selection: PlaybackSelection } | null>(null)
  /** 当前已应用到播放器的地址（空 = 尚未建实例）：切集/恢复据此走原位换源而非整页重建 */
  const currentUrlRef = useRef('')
  /** 自动恢复尝试计数（按 route）：首次只重解析地址（非 fresh 详情），后续才升级 fresh 全量重拉 */
  const recoveryRef = useRef<{ route: string; attempts: number; automatic: boolean } | null>(null)
  const route = `${sourceId}:${vodId}?${params.toString()}`

  const lines = useMemo(() => (vod ? parsePlaySources(vod, source?.api ?? '') : []), [vod, source])
  const episode = lines[lineIndex]?.episodes[epIndex]

  useEffect(() => {
    let disposed = false
    const recovery = recoveryRef.current?.route === route ? recoveryRef.current : null
    setLoading(recovery ? false : true)
    setError('')
    setPlayUrl('')
    setResolved(null)
    setVod(null)
    setSource(null)
    nativeLaunched.current = false
    const retry = retrySelection.current?.route === route ? retrySelection.current.selection : null
    if (!retry) retryCount.current = 0
    const requested: PlaybackSelection = retry ?? {
      lineIndex: params.get('line') ?? 0,
      episodeIndex: params.get('ep') ?? 0,
      lineName: params.get('lineName'),
      episodeName: params.get('episodeName'),
      position: params.get('t')
    }
    const load = async (): Promise<void> => {
      try {
        const result = await loadVodPlayback({
          settings: async () => {
            // A cold route can arrive before App's settings request completes.
            if (!useAppStore.getState().settings) await useAppStore.getState().loadSettings()
            const ready = useAppStore.getState().settings
            if (!ready) throw new Error('播放设置加载失败，请重试。')
            return ready
          },
          detail: (payload) => window.libretv.vod.detail(payload),
          sources: () => window.libretv.sources.list() as Promise<SourceConfig[]>,
          resolve: (payload) => window.libretv.vod.resolvePlay(payload)
        }, sourceId, vodId, requested, { preservePosition: Boolean(retry), isCurrent: () => !disposed, fresh: recovery ? recovery.attempts > 1 : true })
        if (disposed) return
        setVod(result.vod)
        setSource(result.source)
        setLineIndex(result.recovery.lineIndex)
        setEpIndex(result.recovery.episodeIndex)
        setStartAt(result.recovery.position)
        positionRef.current = result.recovery.position
        lastReport.current = 0
        setResolved(result.resolved)
        if (!isAndroid) setPlayUrl(result.resolved.url)
        if (result.recovery.notice) toast(result.recovery.notice)
      } catch (err) {
        if (!disposed) setError(`无法准备播放：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        if (!disposed) setLoading(false)
      }
    }
    void load()
    return () => { disposed = true }
    // loadVodPlayback 内部：settings 变化不重建运行中的播放器；reload 仅用于无现成详情时的手动/恢复重试。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, reload, toast])

  const refreshPlayback = useCallback((position = positionRef.current, _duration = 0, automatic = false): void => {
    if (!automatic) retryCount.current = 0
    if (automatic && retryCount.current >= 2) {
      setError('播放地址刷新后仍不可用，请手动重试或返回详情页切换线路。')
      return
    }
    if (!vod || !episode) {
      // A failed refresh retains its current-session checkpoint for the next manual retry.
      if (retrySelection.current?.route !== route) retrySelection.current = null
      recoveryRef.current = { route, attempts: 2, automatic: true }
      setReload((value) => value + 1)
      return
    }
    retryCount.current = automatic ? retryCount.current + 1 : 0
    retrySelection.current = {
      route,
      selection: {
        lineIndex, episodeIndex: epIndex,
        lineName: lines[lineIndex]?.name, episodeName: episode?.name,
        position: position > 0 ? position : positionRef.current
      }
    }
    // 自动恢复只重解析地址：走非 fresh 详情（命中缓存则几乎零成本）；手动重试保持 fresh 全量。
    const attempts = (recoveryRef.current?.route === route ? recoveryRef.current.attempts : 0) + 1
    recoveryRef.current = { route, attempts, automatic }
    setReload((value) => value + 1)
  }, [route, vod, lineIndex, epIndex, lines, episode])

  // 有现成实例时，地址变化（切集）或地址未变但需恢复时，原位换源不整实例重建；
  // 安卓路径沿用 resolved 拉起原生播放器，不走这里（resolved 变化已由下方 effect 处理）。
  useEffect(() => {
    if (isAndroid || !playUrl) return
    if (currentUrlRef.current === playUrl) {
      // 地址未变：只有恢复（reload 已递增且 retrySelection 已就绪）才原位重载一次。
      if (recoveryRef.current?.route === route) setSwitchToken((value) => value + 1)
      return
    }
    currentUrlRef.current = playUrl
  }, [playUrl, reload, route])

  // 安卓：解析完直接唤起原生播放器；返回后刷新历史（进度已由原生侧回写）
  useEffect(() => {
    if (!isAndroid || !resolved || !vod || !episode) return
    let disposed = false
    const launch = async (): Promise<void> => {
      try {
        // 防止同一页面内重渲染重复拉起播放器
        if (nativeLaunched.current) return
        nativeLaunched.current = true
        await window.libretv.player.play({
          url: resolved.url,
          referer: resolved.referer,
          userAgent: resolved.userAgent,
          kind: resolved.kind ?? (/\.flv(\?|$)/i.test(resolved.url) ? 'flv' : 'hls'),
          playTicket: resolved.playTicket,
          title: `${vod.vod_name} ${episode.name}`,
          pic: vod.vod_pic ? String(vod.vod_pic) : undefined,
          startAt,
          historyKey: `${sourceId}:${vodId}`,
          vodId,
          sourceId,
          sourceName: source?.name ?? '',
          episodeIndex: epIndex,
          episodeName: episode.name,
          lineIndex,
          lineName: lines[lineIndex]?.name,
          lines: lines.map((l) => ({ name: l.name, episodes: l.episodes.map((e) => ({ name: e.name, url: e.url })) }))
        })
        if (disposed) return
        nav(-1)
      } catch (err) {
        nativeLaunched.current = false
        setError(`无法启动播放器：${err instanceof Error ? err.message : String(err)}。请重试或返回详情页重新选择。`)
      }
    }
    void launch()
    return () => {
      disposed = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved])

  const onProgress = useCallback(
    (position: number, duration: number, force = false) => {
      if (Number.isFinite(position) && position > 0) positionRef.current = position
      if (!settings?.rememberProgress || !vod || !episode) return
      const now = Date.now()
      if (!force && now - lastReport.current < 4000) return
      lastReport.current = now
      void upsertHistory({
        key: `${sourceId}:${vodId}`,
        title: String(vod.vod_name),
        pic: vod.vod_pic ? String(vod.vod_pic) : undefined,
        sourceId,
        sourceName: source?.name ?? '',
        vodId,
        episodeIndex: epIndex,
        episodeName: episode.name,
        lineIndex,
        lineName: lines[lineIndex]?.name,
        position,
        duration
      })
    },
    [settings, vod, episode, sourceId, vodId, epIndex, lineIndex, lines, source, upsertHistory]
  )

  const goEpisode = useCallback(
    (nextLineIndex: number, nextEpIndex: number) => {
      const nextLine = lines[nextLineIndex]
      const next = nextLine?.episodes[nextEpIndex]
      if (!next) return
      retrySelection.current = null
      positionRef.current = 0
      const search = playbackSearchParams({
        lineIndex: nextLineIndex, episodeIndex: nextEpIndex,
        lineName: nextLine.name, episodeName: next.name
      })
      nav(`/watch/${sourceId}/${vodId}?${search}`, { replace: true })
    },
    [lines, nav, sourceId, vodId]
  )

  const cycleFit = useCallback((): void => {
    const next = nextVideoFit(fit)
    setFit(next)
    setVideoFit(next)
    toast(`画面：${VIDEO_FITS.find((item) => item.id === next)?.label ?? next}`)
  }, [fit, toast])

  const hasNext = lines[lineIndex] ? epIndex < lines[lineIndex].episodes.length - 1 : false
  const nextEpisode = useCallback(() => {
    if (hasNext) goEpisode(lineIndex, epIndex + 1)
  }, [hasNext, goEpisode, lineIndex, epIndex])

  // 键盘/遥控器：桌面保留 Alt+←/→ 切集；电视模式方向键直接控制播放。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const stealth = useStealthStore.getState()
      if (stealth.active || stealth.previewTemplate) return
      if (isEditableTarget(e.target)) return
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault()
        if (showPanel) setShowPanel(false)
        else nav(-1)
        return
      }
      if (e.key.toLowerCase() === 'v') cycleFit()
      if (e.key === 'ArrowRight' && e.altKey) nextEpisode()
      if (e.key === 'ArrowLeft' && e.altKey) {
        if (epIndex > 0) goEpisode(lineIndex, epIndex - 1)
      }
      if (!getTvNavigationEnabled()) return

      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const inSurface = !active || active === document.body || Boolean(active.closest('[data-player-surface]'))
      if (!inSurface) return

      const controls = getPlayerControls()
      if (showPanel && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        const panel = document.querySelector<HTMLElement>('[data-player-panel]')
        if (panel) focusableElements(panel)[0]?.focus()
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        controls?.togglePlayback?.()
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        controls?.seekBy?.(e.key === 'ArrowRight' ? 10 : -10)
        return
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        controls?.showControls?.()
        const bar = document.querySelector<HTMLElement>('[data-player-controls]')
        if (bar) focusableElements(bar)[0]?.focus()
        return
      }
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault()
        controls?.toggleFullscreen?.()
      }
      if (e.key.toLowerCase() === 'e') {
        e.preventDefault()
        setShowPanel((value) => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [nav, nextEpisode, epIndex, lineIndex, goEpisode, cycleFit, showPanel])

  // 电视模式打开选集后，焦点直接进入侧栏，避免还要从控制栏摸索方向。
  useEffect(() => {
    if (!showPanel || !getTvNavigationEnabled()) return
    const timer = window.setTimeout(() => {
      const panel = document.querySelector<HTMLElement>('[data-player-panel]')
      if (panel) focusableElements(panel)[0]?.focus()
    }, 50)
    return () => window.clearTimeout(timer)
  }, [showPanel])

  if (loading) return <Loading title="正在准备播放…" />
  if (error) return (
    <EmptyState
      text="播放准备失败"
      detail={error}
      onRetry={() => refreshPlayback()}
      action={<button className="rounded-full bg-white/10 px-4 py-2 text-sm text-white" onClick={() => nav(`/detail/${sourceId}/${vodId}`)}>返回详情选集 / 换源</button>}
    />
  )
  if (!vod) return <EmptyState text="影片不存在" />

  return (
    <div className="relative flex h-full bg-black">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="relative flex-1 bg-black" data-player-surface>
          {isAndroid ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-slate-400">
              <Loading title="正在唤起播放器…" />
              <button className="rounded-full bg-white/[0.08] px-4 py-1.5 text-xs text-slate-200" onClick={() => nav(-1)}>
                返回
              </button>
            </div>
          ) : playUrl ? (
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <Loading title="正在加载播放器…" />
                </div>
              }
            >
              <Player
                url={playUrl}
                mediaUrl={episode?.url}
                title={`${vod.vod_name} ${episode?.name ?? ''}`}
                startAt={startAt}
                switchToken={switchToken}
                onProgress={onProgress}
                onRefresh={refreshPlayback}
                onEnded={() => {
                  if (settings?.autoNext && hasNext) nextEpisode()
                }}
                onNext={nextEpisode}
                hasNext={hasNext}
                nextTitle={hasNext ? lines[lineIndex]?.episodes[epIndex + 1]?.name : undefined}
                rate={initialRate}
                theme={accentColor}
                fit={fit}
                className="h-full w-full"
              />
            </Suspense>
          ) : (
            <div className="flex h-full items-center justify-center">
              <Loading title={episode ? '正在解析播放地址…' : '没有可播放的剧集'} />
            </div>
          )}
        </div>

        {/* 底部影院控制栏 */}
        <div className="player-control-bar flex h-12 shrink-0 items-center gap-3 border-t border-white/[0.07] bg-ink-950/95 px-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl" data-player-controls>
          <button
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/[0.09] hover:text-white"
            onClick={() => nav(-1)}
            title="返回详情"
          >
            <Icon name="arrow-left" size={12} />
            <span className="hidden sm:inline">返回详情</span>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-[13.5px] font-semibold text-white">{vod.vod_name}</p>
              {episode?.name && (
                <span className="shrink-0 rounded-full border border-accent/30 bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent-soft">
                  {episode.name}
                </span>
              )}
            </div>
            <p className="truncate text-[10.5px] text-slate-500">
              线路：{lines[lineIndex]?.name} · 来源：{source?.name}
            </p>
          </div>
          <div className="flex-1" />
          <span className="hidden rounded-full border border-white/[0.06] bg-white/[0.025] px-2.5 py-1 text-[10px] text-slate-500 lg:block">
            V 切换画面 · Alt + ←/→ 切集 · Esc 返回
          </span>
          <button
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.06] px-3 py-1.5 text-xs text-slate-200 transition hover:bg-white/[0.12] hover:text-white"
            onClick={cycleFit}
            title={VIDEO_FITS.find((item) => item.id === fit)?.hint}
          >
            <Icon name="maximize" size={12} />
            {VIDEO_FITS.find((item) => item.id === fit)?.label ?? '适应'}
          </button>
          <button
            className={cx(
              'shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium transition',
              showPanel
                ? 'border-accent/40 bg-accent/20 text-white'
                : 'border-white/[0.1] bg-white/[0.06] text-slate-200 hover:bg-white/[0.12] hover:text-white'
            )}
            onClick={() => setShowPanel((v) => !v)}
          >
            {showPanel ? '收起选集' : '选集 ▸'}
          </button>
        </div>
      </div>

      {showPanel && (
        <>
          <button
            aria-label="关闭选集"
            className="absolute inset-0 z-20 bg-black/50 xl:hidden"
            onClick={() => setShowPanel(false)}
          />
          <aside className="player-episode-panel flex w-[320px] max-w-[86vw] shrink-0 flex-col border-l border-white/[0.08] bg-ink-950/95 shadow-[inset_1px_0_0_rgba(255,255,255,0.06)] backdrop-blur-2xl max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-30 max-xl:animate-slide-in-right max-xl:shadow-2xl" data-player-panel>
            <div className="border-b border-white/[0.06] p-3.5">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-white">
                  <Icon name="layers" size={13} className="text-accent-soft" />
                  播放线路
                  <span className="ml-1 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                    {lines.length} 条
                  </span>
                </p>
                <button
                  aria-label="关闭选集"
                  className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 transition hover:bg-white/[0.08] hover:text-slate-200 xl:hidden"
                  onClick={() => setShowPanel(false)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {lines.map((line, i) => (
                  <button
                    key={i}
                    onClick={() => goEpisode(i, 0)}
                    className={cx(
                      'flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] transition',
                      i === lineIndex
                        ? 'btn-accent-gradient font-medium text-white'
                        : 'border border-white/[0.07] bg-white/[0.04] text-slate-400 hover:bg-white/[0.08] hover:text-slate-200'
                    )}
                  >
                    {line.name}
                    <span className={i === lineIndex ? 'text-[9.5px] text-white/75' : 'text-[9.5px] text-slate-500'}>
                      {line.episodes.length}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5 text-[11px] text-slate-500">
              <span>剧集列表</span>
              <span>{lines[lineIndex]?.episodes.length ?? 0} 集</span>
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-3 content-start gap-1.5 overflow-y-auto px-3.5 pb-3.5">
              {lines[lineIndex]?.episodes.map((ep, i) => (
                <button
                  key={`${ep.name}-${i}`}
                  onClick={() => goEpisode(lineIndex, i)}
                  className={cx(
                    'truncate rounded-xl px-2 py-2.5 text-center text-[11.5px] transition',
                    i === epIndex
                      ? 'btn-accent-gradient font-semibold text-white'
                      : 'border border-white/[0.06] bg-white/[0.035] text-slate-300 hover:border-white/[0.12] hover:bg-white/[0.08] hover:text-white'
                  )}
                  title={ep.name}
                >
                  {ep.name}
                </button>
              ))}
            </div>
          </aside>
        </>
      )}
    </div>
  )
}
