import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Poster from '../components/Poster'
import EmptyState from '../components/EmptyState'
import Button from '../components/ui/Button'
import IconButton from '../components/ui/IconButton'
import Icon from '../components/ui/Icon'
import Sheet from '../components/ui/Sheet'
import ProgressBar from '../components/ui/ProgressBar'
import { useAppStore } from '../state/app'
import { playbackSearchParams } from '@shared/playbackRecovery'
import { formatTime, relativeTime } from '../lib/utils'

export default function HistoryPage(): JSX.Element {
  const nav = useNavigate()
  const history = useAppStore((s) => s.history)
  const rememberProgress = useAppStore((s) => s.settings?.rememberProgress ?? true)
  const loadHistory = useAppStore((s) => s.loadHistory)
  const removeHistory = useAppStore((s) => s.removeHistory)
  const clearHistory = useAppStore((s) => s.clearHistory)
  const toast = useAppStore((s) => s.toastShow)
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    void loadHistory()
  }, [loadHistory])

  const groups = useMemo(() => {
    const map = new Map<string, typeof history>()
    for (const item of history) {
      const label = dayLabel(item.updatedAt)
      const list = map.get(label) ?? []
      list.push(item)
      map.set(label, list)
    }
    return [...map.entries()]
  }, [history])

  const resume = (item: (typeof history)[number]): void => {
    nav(`/watch/${item.sourceId}/${item.vodId}?${playbackSearchParams(item, rememberProgress)}`)
  }

  const totalMinutes = useMemo(
    () => Math.round(history.reduce((sum, h) => sum + (h.position || 0), 0) / 60),
    [history]
  )
  const completedCount = useMemo(
    () => history.filter((h) => h.duration > 0 && h.position / h.duration >= 0.95).length,
    [history]
  )

  return (
    <div className="stream-page">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="stream-page-heading">观看历史</h1>
            <span className="rounded-sm border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[10px] font-semibold text-accent-soft">
              {history.length} 条记录
            </span>
          </div>
          <p className="stream-kicker mt-2">自动记忆原播放源、线路与秒级进度点</p>
        </div>
        {history.length > 0 && (
          <Button
            variant="secondary"
            size="sm"
            icon={<Icon name="trash" size={14} />}
            onClick={() => setConfirmClear(true)}
          >
            清空
          </Button>
        )}
      </div>

      {/* Bento 概览仪表条 */}
      {history.length > 0 && (
        <div className="mb-6 grid grid-cols-3 gap-2 sm:gap-3">
          <div className="stream-panel min-w-0 p-2.5 sm:p-3.5">
            <span className="block truncate text-[10.5px] text-slate-400">续播队列</span>
            <p className="mt-1 text-[20px] font-bold tabular-nums text-white">{history.length}</p>
            <span className="text-[9.5px] text-slate-500">跨源自动定位</span>
          </div>
          <div className="stream-panel min-w-0 p-2.5 sm:p-3.5">
            <span className="block truncate text-[10.5px] text-slate-400">累计观看</span>
            <p className="mt-1 text-[20px] font-bold tabular-nums text-white">{totalMinutes}m</p>
            <span className="text-[9.5px] text-slate-500">本机留存</span>
          </div>
          <div className="stream-panel min-w-0 p-2.5 sm:p-3.5">
            <span className="block truncate text-[10.5px] text-slate-400">进行中 / 已完结</span>
            <p className="mt-1 text-[20px] font-bold tabular-nums text-white">
              {history.length - completedCount} / {completedCount}
            </p>
            <span className="text-[9.5px] text-slate-500">点击卡片立即续播</span>
          </div>
        </div>
      )}

      {history.length === 0 ? (
        <EmptyState
          text="还没有观看记录"
          detail="播放影片后这里会记录进度，再次点击即可从上次的位置继续。"
          icon="clock"
          action={
            <Button size="sm" onClick={() => nav('/discover')} icon={<Icon name="compass" size={14} />}>
              去发现好片
            </Button>
          }
        />
      ) : (
        <div className="stream-shelf space-y-6">
          {groups.map(([label, list]) => (
            <section key={label}>
              <h2 className="stream-kicker mb-3 flex items-center gap-2">
                <span className="live-dot h-1.5 w-1.5 bg-accent" />
                {label}
                <span className="rounded-sm bg-surface-raised px-2 py-0.5 text-[10px] tabular-nums text-slate-500">
                  {list.length}
                </span>
              </h2>
              <div className="grid gap-3 lg:grid-cols-2">
                {list.map((h) => {
                  const percent = h.duration > 0 ? Math.min(100, (h.position / h.duration) * 100) : 0
                  return (
                    <div
                      key={h.key}
                      className="stream-panel group relative flex cursor-pointer items-center gap-3.5 p-3 transition hover:border-accent/40"
                      onClick={() => resume(h)}
                    >
                      <div className="relative shrink-0 overflow-hidden rounded-md ring-1 ring-white/10">
                        <Poster src={h.pic} alt={h.title} className="h-[82px] w-[58px] transition duration-500 group-hover:scale-105" />
                        <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition group-hover:opacity-100">
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-ink-950 shadow">
                            <Icon name="play" size={12} className="ml-0.5" />
                          </span>
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-[14px] font-semibold text-white transition group-hover:text-accent-soft">
                            {h.title}
                          </p>
                          <span className="hidden shrink-0 rounded-full border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 text-[9.5px] text-slate-400 sm:inline">
                            {h.sourceName}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-[11px] text-slate-400">
                          <span className="font-medium text-emerald-300/90">{h.episodeName}</span>
                          {h.lineName ? ` · ${h.lineName}` : ''} · {relativeTime(h.updatedAt)}
                        </p>
                        <div className="mt-2.5 flex items-center gap-2.5">
                          <ProgressBar value={percent} className="max-w-[220px] flex-1" height={4} />
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-slate-400">
                            已看 {formatTime(h.position)}
                            {h.duration > 0 ? ` / ${formatTime(h.duration)}` : ''}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="hidden rounded-full border border-accent/30 bg-accent/15 px-2.5 py-1 text-[10.5px] font-medium text-accent-soft transition group-hover:bg-accent group-hover:text-white sm:inline">
                          {percent >= 95 ? '已看完' : '继续'}
                        </span>
                        <IconButton
                          icon="close"
                          label="删除记录"
                          size={13}
                          variant="danger"
                          className="h-8 w-8 opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                          onClick={(e) => {
                            e.stopPropagation()
                            void removeHistory(h.key).then(() => toast('已删除记录'))
                          }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <Sheet
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="清空观看历史？"
        subtitle={`共 ${history.length} 条记录，清空后无法恢复（收藏不受影响）。`}
        side="center"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setConfirmClear(false)}>
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={async () => {
                await clearHistory()
                setConfirmClear(false)
                toast('已清空历史', 'success')
              }}
            >
              确认清空
            </Button>
          </div>
        }
      >
        <p className="py-2 text-xs leading-relaxed text-slate-500">
          历史记录只保存在本机，用于「继续观看」。清空后所有影片会从头开始播放。
        </p>
      </Sheet>
    </div>
  )
}

function dayLabel(ts: number): string {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (ts >= startOfToday) return '今天'
  if (ts >= startOfToday - 86400000) return '昨天'
  if (ts >= startOfToday - 7 * 86400000) return '最近 7 天'
  if (ts >= startOfToday - 30 * 86400000) return '最近 30 天'
  return '更早'
}
