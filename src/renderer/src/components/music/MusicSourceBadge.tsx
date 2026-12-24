import type { MusicQuality, OnlineProvider } from '../../music/types'
import { MUSIC_SOURCE_REGISTRY } from '../../music/providers'
import { qualityLabel } from '../../music/providers/quality'
import { cx } from '../../lib/utils'

interface Props {
  provider?: OnlineProvider
  quality?: MusicQuality
  preview?: boolean
  license?: string
  size?: 'xs' | 'sm'
  showSource?: boolean
  showQuality?: boolean
}

export default function MusicSourceBadge({
  provider,
  quality,
  preview,
  license,
  size = 'xs',
  showSource = true,
  showQuality = true
}: Props): JSX.Element | null {
  const descriptor = provider ? MUSIC_SOURCE_REGISTRY[provider] : undefined
  const textSize = size === 'sm' ? 'text-[10.5px]' : 'text-[9.5px]'
  const pad = size === 'sm' ? 'px-2 py-0.5' : 'px-1.5 py-[1px]'

  const qualityBadge =
    showQuality && quality && quality !== 'unknown' && qualityLabel(quality) !== '未知' ? (
      <span
        className={cx(
          'shrink-0 rounded-md border font-semibold tracking-wide',
          textSize,
          pad,
          quality === 'flac'
            ? 'border-amber-300/30 bg-amber-400/10 text-amber-200'
            : quality === '320k'
              ? 'border-cyan-300/25 bg-cyan-400/10 text-cyan-200'
              : 'border-white/10 bg-white/[0.04] text-slate-300'
        )}
        title={`标称音质：${qualityLabel(quality)}（实际以音源返回为准）`}
      >
        {quality === 'flac' ? 'FLAC' : quality === '320k' ? 'SQ' : quality === '192k' ? 'HQ' : '128K'}
      </span>
    ) : null

  const sourceBadge =
    showSource && descriptor ? (
      <span
        className={cx('inline-flex min-w-0 items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.04] font-medium text-slate-200', textSize, pad)}
        title={descriptor.note}
      >
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: descriptor.accent }}
        />
        <span className="max-w-[92px] truncate">{descriptor.short}</span>
      </span>
    ) : null

  const licenseBadge = license ? (
    <span
      className={cx('shrink-0 rounded-md border border-emerald-300/25 bg-emerald-400/[0.08] font-semibold text-emerald-200', textSize, pad)}
      title={`许可：${license}`}
    >
      CC
    </span>
  ) : null

  const previewBadge = preview ? (
    <span
      className={cx('shrink-0 rounded-md border border-amber-400/25 bg-amber-400/10 font-medium text-amber-200', textSize, pad)}
    >
      30S 试听
    </span>
  ) : null

  if (!sourceBadge && !qualityBadge && !licenseBadge && !previewBadge) return null

  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      {sourceBadge}
      {qualityBadge}
      {licenseBadge}
      {previewBadge}
    </span>
  )
}
