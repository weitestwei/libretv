import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { CacheStats, VideoCacheStatus } from '@shared/types'
import Poster from '../components/Poster'
import EmptyState from '../components/EmptyState'
import Button from '../components/ui/Button'
import Icon from '../components/ui/Icon'
import ProgressBar from '../components/ui/ProgressBar'
import { useAppStore } from '../state/app'
import { formatTime, relativeTime } from '../lib/utils'

interface EnrichedCacheStats extends CacheStats {
  activeVideoCache?: VideoCacheStatus
  videoQuotaBytes?: number
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`
}

function statusLabel(status: VideoCacheStatus): string {
  switch (status.state) {
    case 'complete':
      return '当前集已缓存完整'
    case 'downloading':
      return '正在后台缓存当前集'
    case 'limited':
      return '已达缓存或磁盘上限'
    case 'error':
      return status.error ?? '缓存下载失败，可稍后重试'
    default:
      return '暂无正在缓存的剧集'
  }
}

export default function DownloadsPage(): JSX.Element {
  const nav = useNavigate()
  const toast = useAppStore((s) => s.toastShow)
  const history = useAppStore((s) => s.history)
  const loadHistory = useAppStore((s) => s.loadHistory)
  const settings = useAppStore((s) => s.settings)
  const [cache, setCache] = useState<EnrichedCacheStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [clearing, setClearing] = useState(false)
  const mountedRef = useRef(true)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const stats = (await window.libretv.system.cacheStats()) as EnrichedCacheStats
      if (mountedRef.current) setCache(stats)
    } catch {
      if (mountedRef.current) setCache(null)
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void loadHistory()
    void refresh()
    const timer = window.setInterval(() => void refresh(), 3000)
    return () => {
      mountedRef.current = false
      window.clearInterval(timer)
    }
  }, [loadHistory, refresh])

  const clearCache = async (): Promise<void> => {
    setClearing(true)
    try {
      await window.libretv.system.cacheClear()
      await refresh()
      toast('视频缓存已清空', 'success')
    } catch (err) {
      toast(`清空失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setClearing(false)
    }
  }

  const videoBytes = cache?.videoBytes ?? 0
  const quotaBytes = cache?.videoQuotaBytes ?? (settings?.videoCacheMaxMb ? settings.videoCacheMaxMb * 1024 * 1024 : 0)
  const quotaPercent = quotaBytes > 0 ? Math.min(100, (videoBytes / quotaBytes) * 100) : 0
  const active = cache?.activeVideoCache
  const activePercent = active && active.duration > 0 ? Math.min(100, (active.cachedUntil / active.duration) * 100) : 0
  const recent = history.slice(0, 6)

  return (
    <div className="stream-page">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="stream-page-heading">下载与缓存</h1>
          <p className="stream-kicker mt-2">当前剧集的分片缓存与磁盘占用</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<Icon name="refresh" size={14} />} onClick={() => void refresh()}>
            刷新状态
          </Button>
          <Button size="sm" variant="danger" loading={clearing} disabled={videoBytes === 0} onClick={() => void clearCache()}>
            清空缓存
          </Button>
        </div>
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        <div className="stream-panel p-4">
          <span className="text-[11px] text-slate-400">视频缓存占用</span>
          <p className="mt-1 text-[22px] font-bold tabular-nums text-white">{formatBytes(videoBytes)}</p>
          <p className="mt-1 text-[11px] text-slate-500">{quotaBytes > 0 ? `额度 ${formatBytes(quotaBytes)}` : '按设置中的缓存额度回收'}</p>
          {quotaBytes > 0 && <ProgressBar value={quotaPercent} height={5} className="mt-3" />}
        </div>
        <div className="stream-panel p-4">
          <span className="text-[11px] text-slate-400">当前集缓存</span>
          <p className="mt-1 text-[15px] font-semibold text-white">{active ? statusLabel(active) : '暂无正在缓存的剧集'}</p>
          <p className="mt-1 text-[11px] text-slate-500">
            {active && active.totalSegments > 0
              ? `已缓存 ${active.cachedSegments}/${active.totalSegments} 片 · ${formatBytes(active.cacheBytes)}`
              : '播放一集后，这里会显示它的后台缓存进度'}
          </p>
          {active && active.duration > 0 && <ProgressBar value={activePercent} height={5} className="mt-3" />}
        </div>
        <div className="stream-panel p-4">
          <span className="text-[11px] text-slate-400">缓存设置</span>
          <p className="mt-1 text-[15px] font-semibold text-white">
            {settings?.videoCacheContinuous === false ? '持续缓存已关闭' : '持续缓存已开启'}
          </p>
          <p className="mt-1 text-[11px] leading-5 text-slate-500">
            播放或暂停时都会在额度内继续缓存当前集；缓存按分片复用，清空后会重新下载。
          </p>
        </div>
      </div>

      {loading && !cache ? (
        <div className="stream-panel p-5 text-sm text-slate-400">正在读取缓存状态…</div>
      ) : (
        <>
          <section className="stream-panel p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-white">当前缓存状态</h2>
              <span className="text-[11px] text-slate-500">目录缓存 {cache ? formatBytes(cache.bytes) : '—'}</span>
            </div>
            {active ? (
              <div className="mt-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <span className="font-medium text-accent-soft">{statusLabel(active)}</span>
                  <span className="tabular-nums text-slate-400">
                    已缓存至 {formatTime(active.cachedUntil)} / {formatTime(active.duration)}
                  </span>
                </div>
                <ProgressBar value={activePercent} height={6} className="mt-3" />
                <p className="mt-3 text-[11px] leading-5 text-slate-500">
                  正在播放的这一集会优先复用已缓存分片；切集后缓存状态会随新剧集切换。
                </p>
              </div>
            ) : (
              <p className="mt-3 text-[13px] leading-6 text-slate-400">
                目前没有正在缓存的剧集。打开任意一集播放后，当前集的缓存进度会显示在这里；清空缓存不会删除收藏和观看历史。
              </p>
            )}
          </section>

          <section className="mt-6">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-[15px] font-semibold text-white">最近播放</h2>
              <button type="button" className="text-[12px] text-slate-400 transition hover:text-white" onClick={() => nav('/history')}>
                查看全部
              </button>
            </div>
            {recent.length === 0 ? (
              <EmptyState
                text="还没有可缓存的剧集"
                detail="先播放任意一集，当前集的后台缓存进度和占用会显示在本页。"
                icon="download"
                action={
                  <Button size="sm" onClick={() => nav('/discover')} icon={<Icon name="compass" size={14} />}>
                    去发现好片
                  </Button>
                }
              />
            ) : (
              <div className="grid gap-2.5 lg:grid-cols-2">
                {recent.map((item) => {
                  const percent = item.duration > 0 ? Math.min(100, (item.position / item.duration) * 100) : 0
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className="stream-panel group flex items-center gap-3.5 p-3 text-left transition hover:border-accent/40"
                      onClick={() => nav(`/detail/${item.sourceId}/${item.vodId}`)}
                    >
                      <div className="shrink-0 overflow-hidden rounded-md ring-1 ring-white/10">
                        <Poster src={item.pic} alt={item.title} className="h-[82px] w-[58px]" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-semibold text-white group-hover:text-accent-soft">{item.title}</p>
                        <p className="mt-1 truncate text-[11px] text-slate-400">
                          {item.episodeName}
                          {item.lineName ? ` · ${item.lineName}` : ''} · {relativeTime(item.updatedAt)}
                        </p>
                        <div className="mt-2.5 flex items-center gap-2.5">
                          <ProgressBar value={percent} className="max-w-[220px] flex-1" height={4} />
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-slate-400">
                            {formatTime(item.position)}
                            {item.duration > 0 ? ` / ${formatTime(item.duration)}` : ''}
                          </span>
                        </div>
                      </div>
                      <span className="hidden shrink-0 rounded-full border border-white/[0.08] bg-white/[0.05] px-2.5 py-1 text-[10.5px] text-slate-300 sm:inline">
                        详情
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
