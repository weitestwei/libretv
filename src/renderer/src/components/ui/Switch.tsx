import { cx } from '../../lib/utils'

interface Props {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
  label?: string
}

export default function Switch({ checked, onChange, disabled, className, label }: Props): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full transition-all duration-200',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-900',
        checked
          ? 'bg-gradient-to-r from-accent to-accent-deep shadow-[inset_0_1px_2px_rgba(0,0,0,0.25),0_0_14px_rgb(var(--accent)/0.35)]'
          : 'bg-ink-700 shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)]',
        disabled && 'cursor-not-allowed opacity-40',
        className
      )}
    >
      <span
        className={cx(
          'inline-block h-[17px] w-[17px] transform rounded-full bg-white shadow-[0_2px_5px_rgba(0,0,0,0.35)] transition-transform duration-200',
          checked ? 'translate-x-[19px]' : 'translate-x-[2.5px]'
        )}
      />
    </button>
  )
}
