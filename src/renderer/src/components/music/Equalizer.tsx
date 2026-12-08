import { cx } from '../../lib/utils'

interface Props {
  playing?: boolean
  bars?: number
  className?: string
  barClassName?: string
}

/** 缓冲中的跳动音柱（与播放音柱区分：更短、更快） */
export function BufferingBars({
  bars = 3,
  className
}: {
  bars?: number
  className?: string
}): JSX.Element {
  return (
    <span className={cx('buffering-bars', className)} aria-hidden>
      {Array.from({ length: bars }).map((_, index) => (
        <span
          key={index}
          style={{
            animationDelay: `${index * 0.12}s`,
            animationDuration: `${0.58 + (index % 2) * 0.14}s`
          }}
        />
      ))}
    </span>
  )
}

/** 轻量跳动音柱（纯 CSS，不依赖 Web Audio，跨域音频也能用） */
export default function Equalizer({
  playing = true,
  bars = 4,
  className,
  barClassName
}: Props): JSX.Element {
  return (
    <span className={cx('inline-flex items-end gap-[2px]', className)} aria-hidden>
      {Array.from({ length: bars }).map((_, index) => (
        <span
          key={index}
          className={cx('eq-bar', playing ? 'eq-bar-playing' : 'eq-bar-paused', barClassName)}
          style={{
            animationDelay: `${index * 0.13}s`,
            animationDuration: `${0.72 + (index % 3) * 0.12}s`,
            height: `${40 + ((index * 37) % 55)}%`
          }}
        />
      ))}
    </span>
  )
}
