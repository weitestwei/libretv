import type { ButtonHTMLAttributes } from 'react'
import Icon, { type IconName } from './Icon'
import { cx } from '../../lib/utils'

type Variant = 'plain' | 'soft' | 'ghost' | 'danger'

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName
  label: string
  size?: number
  variant?: Variant
  active?: boolean
  iconClassName?: string
}

const variants: Record<Variant, string> = {
  plain: 'text-slate-400 hover:bg-white/[0.07] hover:text-slate-100',
  soft: 'bg-white/[0.06] text-slate-300 ring-1 ring-white/10 shadow-elevation-1 hover:bg-white/10 hover:text-white',
  ghost: 'text-slate-500 hover:bg-white/[0.05] hover:text-slate-200',
  danger: 'text-slate-500 hover:bg-red-500/15 hover:text-red-300'
}

/** 正方形图标按钮，默认 36px，满足桌面/触屏点击 */
export default function IconButton({
  icon,
  label,
  size = 17,
  variant = 'plain',
  active,
  className,
  iconClassName,
  ...rest
}: Props): JSX.Element {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cx(
        'ui-icon-button inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition duration-200 active:scale-95',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-not-allowed disabled:opacity-40',
        active
          ? 'bg-gradient-to-b from-accent-soft via-accent to-accent-deep text-white shadow-elevation-1 hover:brightness-110'
          : variants[variant],
        className
      )}
      {...rest}
    >
      <Icon name={icon} size={size} className={iconClassName} />
    </button>
  )
}
