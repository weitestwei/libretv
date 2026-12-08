import type { ReactNode } from 'react'
import Button from './Button'
import { cx } from '../../lib/utils'

interface Props {
  summary?: string
  onClear?: () => void
  children: ReactNode
  className?: string
}

/** 筛选摘要与清除入口。筛选控件本身由页面传入。 */
export default function FilterBar({ summary, onClear, children, className }: Props): JSX.Element {
  return (
    <div className={cx('mb-4 flex flex-wrap items-center gap-2', className)}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>
      {(summary || onClear) && (
        <div className="flex items-center gap-2">
          {summary && <span className="text-[12px] text-text-tertiary">{summary}</span>}
          {onClear && (
            <Button size="sm" variant="ghost" onClick={onClear}>
              清除筛选
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
