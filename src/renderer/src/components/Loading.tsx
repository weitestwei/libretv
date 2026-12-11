import Icon from './ui/Icon'
import { cx } from '../lib/utils'

interface Props {
  title?: string
  className?: string
  /** 紧凑模式：用于按钮/小卡片内部 */
  compact?: boolean
}

/** 统一的加载指示：脉冲光环 + 跳动圆点 + 流光进度条 */
export default function Loading({ title = '加载中…', className, compact = false }: Props): JSX.Element {
  return (
    <div
      className={cx(
        'flex flex-col items-center justify-center gap-3 py-16 text-slate-500',
        className
      )}
    >
      <div className={cx('loader-mark', compact && 'loader-mark-sm')} aria-hidden>
        <span className="loader-ring" />
        <span className="loader-ring loader-ring-delay" />
        <span className="loader-core">
          <Icon name="play" size={compact ? 12 : 16} className="ml-0.5" />
        </span>
      </div>
      <div className="loader-dots" aria-hidden>
        {[0, 1, 2].map((index) => (
          <span key={index} style={{ animationDelay: `${index * 0.14}s` }} />
        ))}
      </div>
      <span className="text-caption">{title}</span>
      {!compact && (
        <span className="loader-track" aria-hidden>
          <span className="loader-track-bar" />
        </span>
      )}
    </div>
  )
}
