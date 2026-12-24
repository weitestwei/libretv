import { MUSIC_SOURCE_REGISTRY } from '../../music/providers'
import type { OnlineProvider } from '../../music/types'
import { cx } from '../../lib/utils'
import Icon from '../ui/Icon'

export interface SourceRuntimeStatus {
  loading?: boolean
  count?: number
  error?: string
  ms?: number
  done?: boolean
}

interface Props {
  selected: OnlineProvider[]
  onChange: (keys: OnlineProvider[]) => void
  statuses?: Record<string, SourceRuntimeStatus>
  compact?: boolean
}

const ORDER = Object.values(MUSIC_SOURCE_REGISTRY)

export default function MusicSourcePicker({ selected, onChange, statuses, compact = false }: Props): JSX.Element {
  const allSelected = ORDER.every((item) => selected.includes(item.key))

  const toggle = (key: OnlineProvider): void => {
    if (selected.includes(key)) {
      if (selected.length <= 1) return // 至少保留一个源
      onChange(selected.filter((item) => item !== key))
    } else {
      onChange([...selected, key])
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-400">
        <span>
          已选 <strong className="text-sky-200">{selected.length}</strong> / {ORDER.length} 个音源
          <span className="ml-2 hidden sm:inline">单源超时 12 秒隔离，不影响其它源返回</span>
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onChange(ORDER.map((item) => item.key))}
            className="text-sky-300/90 transition hover:text-sky-200"
          >
            {allSelected ? '已全选' : '全选音源'}
          </button>
        </div>
      </div>
      <div className={cx('flex flex-wrap gap-2', compact && 'gap-1.5')}>
        {ORDER.map((descriptor) => {
          const key = descriptor.key as OnlineProvider
          const active = selected.includes(key)
          const status = statuses?.[key]
          return (
            <button
              key={key}
              type="button"
              className="studio-source-chip"
              data-active={active}
              aria-pressed={active}
              onClick={() => toggle(key)}
              title={`${descriptor.name}：${descriptor.note}${status?.error ? `（本次搜索：${status.error}）` : ''}`}
            >
              <span className="studio-source-dot" style={{ backgroundColor: descriptor.accent }} />
              <span>{descriptor.short}</span>
              {status?.loading ? (
                <Icon name="refresh" size={11} className="animate-spin text-sky-300" />
              ) : status?.done ? (
                status.error ? (
                  <span className="rounded bg-rose-400/15 px-1 text-[9.5px] text-rose-300" title={status.error}>不可用</span>
                ) : (
                  <span className="rounded bg-white/[0.06] px-1 text-[10px] text-sky-200">{status.count ?? 0}</span>
                )
              ) : null}
              {active && !status?.loading && (
                <Icon name="check" size={11} className="text-sky-300" />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
