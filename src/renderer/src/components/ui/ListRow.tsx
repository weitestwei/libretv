import type { ReactNode } from 'react'
import { cx } from '../../lib/utils'

interface Props {
  leading?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  trailing?: ReactNode
  onClick?: () => void
  active?: boolean
  className?: string
}

/** 列表行：封面、标题、辅助信息和操作区对齐。 */
export default function ListRow({ leading, title, subtitle, trailing, onClick, active, className }: Props): JSX.Element {
  const Comp = onClick ? 'button' : 'div'
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cx(
        'flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition',
        active ? 'border-accent/30 bg-accent/10' : 'border-transparent hover:border-border-subtle hover:bg-white/[0.04]',
        className
      )}
    >
      {leading}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-text-primary">{title}</div>
        {subtitle && <div className="mt-0.5 truncate text-[12px] text-text-tertiary">{subtitle}</div>}
      </div>
      {trailing}
    </Comp>
  )
}
