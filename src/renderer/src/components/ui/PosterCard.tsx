import { memo } from 'react'
import Poster from '../Poster'
import Icon from './Icon'
import { cx } from '../../lib/utils'

interface Props {
  title: string
  pic?: string
  meta?: string
  remarks?: string
  badge?: string
  progress?: number
  onClick?: () => void
  className?: string
  emphasis?: boolean
  rank?: number
  sourceCount?: number
  sourceLabel?: string
}

function PosterCard({
  title,
  pic,
  meta,
  remarks,
  badge,
  progress,
  onClick,
  className,
  emphasis,
  rank,
  sourceCount,
  sourceLabel
}: Props): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx('media-poster-card group block w-full text-left focus-ring', emphasis && 'media-poster-card-featured', className)}
    >
      <div className="media-poster-art rounded-poster ring-1 ring-white/10">
        <Poster src={pic} alt={title} className="h-full w-full" />
        {(badge || remarks) && (
          <span className="media-poster-badge absolute left-2 top-2 max-w-[calc(100%-16px)] truncate rounded-[4px] px-2 py-1 text-[10px] font-semibold text-ink-1000">
            {badge ?? remarks}
          </span>
        )}
        {rank !== undefined && rank > 0 && (
          <span className="absolute bottom-1 left-2 font-mono text-[28px] font-bold leading-none text-white [text-shadow:0_2px_10px_rgba(0,0,0,.85)]" aria-label={`排名 ${rank}`}>
            {String(rank).padStart(2, '0')}
          </span>
        )}
        <span className="media-poster-play absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-white text-black opacity-0 transition-opacity group-hover:opacity-100">
          <Icon name="play" size={13} className="ml-0.5" />
        </span>
        {typeof progress === 'number' && progress > 0 && (
          <div className="absolute inset-x-0 bottom-0 h-1 overflow-hidden rounded-b-poster bg-black/55">
            <div className="h-full rounded-r-full bg-accent" style={{ width: `${Math.min(100, progress)}%` }} />
          </div>
        )}
      </div>
      <p className="media-poster-title mt-2 truncate text-body font-semibold text-text-primary transition-colors group-hover:text-accent-soft">{title}</p>
      {(meta || sourceLabel || sourceCount) && (
        <div className="media-poster-meta mt-0.5 flex min-h-4 items-center justify-between gap-2 text-[11px] text-text-tertiary">
          <span className="truncate">{sourceLabel ?? meta}</span>
          {sourceCount !== undefined && sourceCount > 0 && <span className="shrink-0">{sourceCount} 源</span>}
        </div>
      )}
    </button>
  )
}

// 纯展示组件：默认浅比较 memo。调用方须保证 onClick 引用稳定（见各页 item 级回调缓存），
// 否则 memo 失效但功能不变。
export default memo(PosterCard)
