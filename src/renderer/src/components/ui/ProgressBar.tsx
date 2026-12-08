import { cx } from '../../lib/utils'

interface Props {
  value: number
  className?: string
  barClassName?: string
  height?: number
}

export default function ProgressBar({ value, className, barClassName, height = 4 }: Props): JSX.Element {
  const percent = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0
  return (
    <div
      className={cx('w-full overflow-hidden rounded-full bg-white/[0.1] shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)]', className)}
      style={{ height }}
      role="progressbar"
      aria-valuenow={Math.round(percent)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cx('h-full rounded-full transition-[width] duration-300', barClassName)}
        style={{
          width: `${percent}%`,
          backgroundImage: 'linear-gradient(90deg, rgb(var(--accent)), rgb(var(--accent-2)))',
          boxShadow: '0 0 10px rgb(var(--accent) / 0.5)'
        }}
      />
    </div>
  )
}
