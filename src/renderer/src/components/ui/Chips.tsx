import { cx } from '../../lib/utils'

export interface ChipOption {
  value: string
  label: string
  count?: number
}

interface Props {
  options: ChipOption[]
  value: string
  onChange: (value: string) => void
  className?: string
  scroll?: boolean
}

export default function Chips({ options, value, onChange, className, scroll }: Props): JSX.Element {
  return (
    <div className={cx(scroll ? 'no-scrollbar flex gap-1.5 overflow-x-auto' : 'flex flex-wrap gap-1.5', className)}>
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            className={cx(
              'shrink-0 rounded-full px-3 py-1.5 text-[12px] transition duration-200',
              active
                ? 'border border-accent/40 bg-gradient-to-b from-accent/[0.22] to-accent/[0.1] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.1),0_6px_18px_-10px_rgb(var(--accent)/0.6)]'
                : 'border border-white/[0.06] bg-white/[0.035] text-slate-400 hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-slate-200'
            )}
          >
            {opt.label}
            {typeof opt.count === 'number' && (
              <span className={cx('ml-1.5 text-[10px] tabular-nums', active ? 'text-white/70' : 'text-slate-600')}>
                {opt.count}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
