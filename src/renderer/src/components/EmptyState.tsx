import type { ReactNode } from 'react'
import Icon, { type IconName } from './ui/Icon'
import Button from './ui/Button'
import { cx } from '../lib/utils'

interface Props {
  text: string
  detail?: string
  onRetry?: () => void
  icon?: IconName
  action?: ReactNode
  className?: string
}

export default function EmptyState({ text, detail, onRetry, icon = 'film', action, className }: Props): JSX.Element {
  return (
    <div
      className={cx(
        'relative flex flex-col items-center justify-center gap-2.5 overflow-hidden rounded-3xl border border-white/[0.06] bg-white/[0.018] px-6 py-16 text-center text-slate-500 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]',
        className
      )}
    >
      <div className="pointer-events-none absolute -top-12 h-32 w-32 rounded-full bg-accent/10 blur-3xl" />
      <span className="relative mb-1 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-white/[0.07] to-white/[0.02] text-slate-400 ring-1 ring-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
        <Icon name={icon} size={26} strokeWidth={1.4} />
      </span>
      <p className="relative text-[14px] font-medium text-slate-200">{text}</p>
      {detail && <p className="relative max-w-md text-xs leading-relaxed text-slate-500">{detail}</p>}
      {onRetry && (
        <Button variant="secondary" size="sm" className="relative mt-2" onClick={onRetry}>
          重试
        </Button>
      )}
      {action && <div className="relative mt-2">{action}</div>}
    </div>
  )
}
