import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import IconButton from './IconButton'
import { cx } from '../../lib/utils'

interface Props {
  title: ReactNode
  subtitle?: ReactNode
  right?: ReactNode
  onBack?: () => void
  className?: string
  sticky?: boolean
}

export default function PageHeader({ title, subtitle, right, onBack, className, sticky }: Props): JSX.Element {
  const nav = useNavigate()
  return (
    <div
      className={cx(
        'flex items-center gap-2.5',
        sticky &&
          'sticky top-0 z-20 -mx-4 border-b border-white/[0.06] bg-ink-950/85 px-4 py-3 backdrop-blur-2xl sm:-mx-6 sm:px-6',
        className
      )}
    >
      <IconButton icon="arrow-left" label="返回" variant="soft" onClick={onBack ?? (() => nav(-1))} />
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[17.5px] font-semibold tracking-tight text-white">{title}</h1>
        {subtitle && <p className="truncate text-[11px] text-slate-500">{subtitle}</p>}
      </div>
      {right}
    </div>
  )
}
