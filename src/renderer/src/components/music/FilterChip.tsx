import type { ReactNode } from 'react'
import { cx } from '../../lib/utils'

/** 音乐模块通用筛选胶囊：风格、曲库、国家、标签 */
export default function FilterChip({
  active,
  onClick,
  children,
  className
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
  className?: string
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        'inline-flex h-7 items-center rounded-full px-3 text-[11px] transition duration-200',
        active
          ? 'border border-accent/40 bg-gradient-to-b from-accent/[0.22] to-accent/[0.1] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]'
          : 'border border-white/[0.06] bg-white/[0.035] text-slate-400 hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-slate-200',
        className
      )}
    >
      {children}
    </button>
  )
}
