import Sheet from './Sheet'
import Button from './Button'
import { cx } from '../../lib/utils'

export interface SourceOption {
  id: string
  name: string
  meta?: string
  active?: boolean
}

interface Props {
  open: boolean
  title?: string
  subtitle?: string
  options: SourceOption[]
  onClose: () => void
  onPick: (id: string) => void
}

/** 首页、发现、搜索、详情共用的来源选择。 */
export default function SourcePickerSheet({
  open,
  title = '选择来源',
  subtitle,
  options,
  onClose,
  onPick
}: Props): JSX.Element {
  return (
    <Sheet open={open} onClose={onClose} title={title} subtitle={subtitle ?? `${options.length} 个可用来源`} side="center">
      <div className="flex flex-col gap-2">
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            onClick={() => onPick(option.id)}
            className={cx(
              'flex items-center justify-between gap-3 rounded-xl border px-3 py-3 text-left transition',
              option.active ? 'border-accent/40 bg-accent/10' : 'border-border-subtle bg-surface hover:border-border'
            )}
          >
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium text-text-primary">{option.name}</span>
              {option.meta && <span className="mt-0.5 block truncate text-[12px] text-text-tertiary">{option.meta}</span>}
            </span>
            <Button size="sm" variant={option.active ? 'soft' : 'secondary'} tabIndex={-1}>
              {option.active ? '当前' : '使用'}
            </Button>
          </button>
        ))}
      </div>
    </Sheet>
  )
}
