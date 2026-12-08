import type { ReactNode } from 'react'
import EmptyState from '../EmptyState'
import Loading from '../Loading'
import type { IconName } from './Icon'
import { cx } from '../../lib/utils'

interface Props {
  loading?: boolean
  error?: string
  empty?: boolean
  title?: string
  detail?: string
  icon?: IconName
  onRetry?: () => void
  action?: ReactNode
  children?: ReactNode
  className?: string
}

/** 加载、错误、空数据和离线的统一状态出口。 */
export default function StateView({
  loading,
  error,
  empty,
  title,
  detail,
  icon,
  onRetry,
  action,
  children,
  className
}: Props): JSX.Element {
  if (loading) return <Loading title={title ?? '加载中…'} className={className} />
  if (error || empty) {
    const offline = Boolean(error && /network|offline|failed to fetch|网络/i.test(error))
    return (
      <EmptyState
        className={cx(className)}
        icon={icon ?? (error ? 'alert' : 'film')}
        text={error ? (offline ? '网络不可用' : title ?? '加载失败') : title ?? '这里还是空的'}
        detail={error ? (offline ? '检查网络后再试。已有内容不会被清空。' : error) : detail}
        onRetry={onRetry}
        action={action}
      />
    )
  }
  return <>{children}</>
}
