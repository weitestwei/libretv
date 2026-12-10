import { lazy, Suspense, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import EmptyState from '../components/EmptyState'
import Icon from '../components/ui/Icon'
import { useAppStore } from '../state/app'
import { getVideoFit, nextVideoFit, setVideoFit, VIDEO_FITS, ACCENTS, getAccent, type VideoFit } from '../lib/prefs'
import { isAndroid, normalizeResolvedPlay } from '../mobile/platform'
import { getPlayerControls } from '../lib/playerBus'
import { focusableElements, isEditableTarget } from '../lib/spatialNavigation'
import { getTvNavigationEnabled } from '../lib/tvMode'

// 与 PlayerPage 共用同一个播放器 chunk；安卓端不会渲染，因此不会下载
const Player = lazy(() => import('../components/Player'))

interface LivePlayInfo {
  /** 旧会话可能尚未保存所属直播源 */
  sourceId?: string
  name: string
  url: string
  group: string
  /** 嵌套 HLS：安卓 ExoPlayer 不支持，改用 WebView 里的 hls.js */
  nested?: boolean
  headers?: { userAgent?: string; referer?: string }
}

export default function LivePlayerPage(): JSX.Element {
  const nav = useNavigate()
  const toast = useAppStore((state) => state.toastShow)
  const [info, setInfo] = useState<LivePlayInfo | null>(null)
  const [playUrl, setPlayUrl] = useState('')
  const [error, setError] = useState('')
  const [fit, setFit] = useState<VideoFit>(() => getVideoFit())
  const accentColor = ACCENTS.find((item) => item.id === getAccent())?.color ?? '#e44c34'

  const cycleFit = (): void => {
    const next = nextVideoFit(fit)
    setFit(next)
    setVideoFit(next)
    toast(`画面：${VIDEO_FITS.find((item) => item.id === next)?.label ?? next}`)
  }

  useEffect(() => {
    const raw = sessionStorage.getItem('live-play')
    if (!raw) {
      setError('没有频道播放信息，请返回直播页重新选择')
      return
    }
    try {
      setInfo(JSON.parse(raw) as LivePlayInfo)
    } catch {
      setError('播放信息解析失败')
    }
  }, [])

  useEffect(() => {
    if (!info) return
    let disposed = false
    const resolve = async (): Promise<void> => {
      try {
        const value = await window.libretv.vod.resolvePlay({
          url: info.url,
          liveSourceId: info.sourceId,
          referer: info.headers?.referer,
          userAgent: info.headers?.userAgent
        })
        const resolved = normalizeResolvedPlay(value, info.headers)
        if (disposed) return
        if (!resolved.url) throw new Error('未解析到播放地址')
        setPlayUrl(resolved.url)

        // 安卓：交给原生播放器；嵌套 HLS 由 FlatteningHlsDataSource 在数据源层展平
        if (isAndroid) {
          await window.libretv.player.play({
            url: resolved.url,
            referer: resolved.referer,
            userAgent: resolved.userAgent,
            kind: resolved.kind ?? (/\.flv(\?|$)/i.test(resolved.url) ? 'flv' : 'hls'),
            playTicket: resolved.playTicket,
            liveSourceId: info.sourceId,
            startAt: 0,
            live: true,
            nested: Boolean(info.nested)
          })
          nav(-1)
        }
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : String(err))
      }
    }
    void resolve()
    return () => {
      disposed = true
    }
  }, [info, nav])

  // 电视/遥控器：直播页 Enter 播放暂停，↑/↓ 进入底部控制栏，Esc 返回频道列表。
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (isEditableTarget(event.target)) return
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault()
        nav('/live')
        return
      }
      if (!getTvNavigationEnabled()) return
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (active && active !== document.body && !active.closest('[data-player-surface]')) return
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        getPlayerControls()?.togglePlayback?.()
        return
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        getPlayerControls()?.showControls?.()
        const bar = document.querySelector<HTMLElement>('[data-player-controls]')
        if (bar) focusableElements(bar)[0]?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [nav])

  if (error) return <EmptyState text="无法播放直播" detail={error} onRetry={() => nav('/live')} />
  if (!info) return <EmptyState text="正在准备直播…" />

  if (isAndroid) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-black text-slate-400">
        <span className="text-sm">正在唤起播放器…</span>
        <button className="rounded-full bg-white/[0.08] px-4 py-1.5 text-xs text-slate-200" onClick={() => nav('/live')}>
          返回直播列表
        </button>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-black">
      <div className="flex min-h-0 flex-1" data-player-surface>
        {playUrl ? (
          <Suspense
            fallback={
              <div className="flex h-full w-full items-center justify-center text-sm text-slate-500">
                正在加载播放器…
              </div>
            }
          >
            <Player
              key={playUrl}
              url={playUrl}
              title={info.name}
              live
              fit={fit}
              theme={accentColor}
              className="h-full w-full"
            />
          </Suspense>
        ) : (
          <div className="flex h-full w-full items-center justify-center text-sm text-slate-500">
            正在解析直播地址…
          </div>
        )}
      </div>
      <div className="player-control-bar flex h-12 shrink-0 items-center gap-3 border-t border-white/[0.07] bg-ink-950/95 px-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl" data-player-controls>
        <button
          className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/[0.09] hover:text-white"
          onClick={() => nav('/live')}
        >
          <Icon name="arrow-left" size={12} />
          返回直播列表
        </button>
        <span className="text-[13.5px] font-semibold text-white">{info.name}</span>
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-emerald-300">
          <span className="live-dot h-1 w-1" />
          LIVE
        </span>
        <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] text-slate-400">{info.group}</span>
        <div className="flex-1" />
        <button
          className="flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.06] px-3 py-1.5 text-xs text-slate-200 transition hover:bg-white/[0.12] hover:text-white"
          onClick={cycleFit}
          title={VIDEO_FITS.find((item) => item.id === fit)?.hint}
        >
          <Icon name="maximize" size={12} />
          {VIDEO_FITS.find((item) => item.id === fit)?.label ?? '适应'}
        </button>
      </div>
    </div>
  )
}
