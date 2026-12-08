import type { ReactNode } from 'react'
import { cx } from '../../lib/utils'

interface Props {
  children: ReactNode
  className?: string
  compact?: boolean
}

/** 非沉浸式页面的统一内容宽度与内边距。 */
export default function PageFrame({ children, className, compact }: Props): JSX.Element {
  return <div className={cx('page-frame', compact && 'page-frame-compact', className)}>{children}</div>
}
