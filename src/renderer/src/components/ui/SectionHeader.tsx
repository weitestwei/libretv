import type { ReactNode } from 'react'
import Icon, { type IconName } from './Icon'
import { cx } from '../../lib/utils'

interface Props {
  title: ReactNode
  subtitle?: ReactNode
  icon?: IconName
  action?: ReactNode
  onMore?: () => void
  moreLabel?: string
  className?: string
}

export default function SectionHeader({
  title,
  subtitle,
  icon,
  action,
  onMore,
  moreLabel = '查看全部',
  className
}: Props): JSX.Element {
  return (
    <div className={cx('stream-shelf-heading', className)}>
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && <Icon name={icon} size={15} className="shrink-0 text-accent-soft" />}
        <div className="min-w-0">
          <h2 className="stream-shelf-title truncate">{title}</h2>
          {subtitle && <p className="mt-1 truncate text-[11px] text-text-tertiary">{subtitle}</p>}
        </div>
      </div>
      {action ?? (
        onMore && (
          <button
            onClick={onMore}
            className="group flex min-h-9 shrink-0 items-center gap-1 px-2 text-[12px] text-text-secondary transition hover:text-accent-soft"
          >
            {moreLabel}
            <Icon name="chevron-right" size={12} className="transition group-hover:translate-x-0.5" />
          </button>
        )
      )}
    </div>
  )
}
