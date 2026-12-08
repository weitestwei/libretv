import type { ReactNode } from 'react'
import { cx } from '../../lib/utils'

interface Props {
  children: ReactNode
  className?: string
  sticky?: boolean
}

/** 搜索、筛选、排序和视图切换的统一工具条。 */
export default function Toolbar({ children, className, sticky }: Props): JSX.Element {
  return (
    <div
      className={cx(
        'mb-4 flex flex-wrap items-center gap-2',
        sticky && 'sticky top-0 z-20 -mx-4 bg-canvas/90 px-4 py-2 backdrop-blur-xl sm:-mx-6 sm:px-6',
        className
      )}
    >
      {children}
    </div>
  )
}
