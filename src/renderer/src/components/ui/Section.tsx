import type { ReactNode } from 'react'
import SectionHeader from './SectionHeader'
import type { IconName } from './Icon'
import { cx } from '../../lib/utils'

interface Props {
  title?: ReactNode
  subtitle?: ReactNode
  icon?: IconName
  action?: ReactNode
  onMore?: () => void
  moreLabel?: string
  children: ReactNode
  className?: string
}

/** 内容分区：标题与内容间距固定，避免每页各自发明区块。 */
export default function Section({
  title,
  subtitle,
  icon,
  action,
  onMore,
  moreLabel,
  children,
  className
}: Props): JSX.Element {
  return (
    <section className={cx('mb-8', className)}>
      {title && (
        <SectionHeader
          title={title}
          subtitle={subtitle}
          icon={icon}
          action={action}
          onMore={onMore}
          moreLabel={moreLabel}
        />
      )}
      {children}
    </section>
  )
}
