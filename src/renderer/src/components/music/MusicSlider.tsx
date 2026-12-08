import type { CSSProperties } from 'react'
import { cx } from '../../lib/utils'

interface Props {
  value: number
  max: number
  onChange: (value: number) => void
  onCommit?: (value: number) => void
  disabled?: boolean
  className?: string
  ariaLabel?: string
}

/** 音乐风格进度条 / 音量条 */
export default function MusicSlider({
  value,
  max,
  onChange,
  onCommit,
  disabled,
  className,
  ariaLabel = '播放进度'
}: Props): JSX.Element {
  const safeMax = max > 0 ? max : 1
  const percent = Math.min(100, Math.max(0, (value / safeMax) * 100))
  return (
    <input
      type="range"
      min={0}
      max={safeMax}
      step={0.1}
      value={Math.min(value, safeMax)}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(event) => onChange(Number(event.target.value))}
      onMouseUp={(event) => onCommit?.(Number((event.target as HTMLInputElement).value))}
      onTouchEnd={(event) => onCommit?.(Number((event.target as HTMLInputElement).value))}
      className={cx('music-range min-w-0', className)}
      style={{ '--music-progress': `${percent}%` } as CSSProperties}
    />
  )
}
