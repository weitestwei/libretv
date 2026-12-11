import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../../lib/utils'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  icon?: ReactNode
  /** 遥控器模式下首次按方向键时的默认焦点 */
  'data-tv-autofocus'?: string
}

const variants: Record<ButtonVariant, string> = {
  primary:
    'bg-gradient-to-b from-accent-soft via-accent to-accent-deep text-white shadow-elevation-1 hover:brightness-110',
  secondary:
    'bg-surface-raised text-slate-200 ring-1 ring-white/[0.11] shadow-elevation-1 hover:bg-white/[0.11] hover:text-white',
  ghost: 'text-slate-400 hover:bg-white/[0.06] hover:text-slate-100',
  danger: 'bg-red-500/15 text-red-300 ring-1 ring-red-500/30 hover:bg-red-500/25 hover:text-red-200',
  // hover 不写 text-white：global.css 对 .ui-button[class*='bg-accent/'] 已锁定 accent-soft 字色
  soft: 'bg-accent/[0.12] text-accent-soft ring-1 ring-accent/25 hover:bg-accent/[0.2]'
}

const sizes: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 rounded-control px-3.5 text-xs',
  md: 'h-9 gap-2 rounded-control px-4 text-[13px]',
  lg: 'h-11 gap-2 rounded-control px-5 text-sm'
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, icon, className, children, disabled, ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx(
        'ui-button inline-flex select-none items-center justify-center font-medium transition duration-200 active:scale-[0.98]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        variants[variant],
        sizes[size],
        className
      )}
      {...rest}
    >
      {loading ? (
        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current/30 border-t-current" />
      ) : (
        icon
      )}
      {children}
    </button>
  )
})

export default Button
