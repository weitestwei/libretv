import { cx } from '../../lib/utils'

interface Props<T extends string> {
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (value: T) => void
  className?: string
  size?: 'sm' | 'md'
}

/** 分段控件 */
export default function Segmented<T extends string>({
  options,
  value,
  onChange,
  className,
  size = 'md'
}: Props<T>): JSX.Element {
  return (
    <div
      className={cx(
        'inline-flex items-center gap-0.5 rounded-full border border-white/[0.07] bg-white/[0.035] p-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]',
        className
      )}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          className={cx(
            'rounded-full font-medium transition duration-200',
            size === 'sm' ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-[12px]',
            value === opt.value
              ? 'bg-white/[0.1] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.1),0_4px_12px_-6px_rgba(0,0,0,0.9)]'
              : 'text-slate-500 hover:text-slate-300'
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
