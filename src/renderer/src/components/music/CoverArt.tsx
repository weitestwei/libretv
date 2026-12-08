import { useEffect, useState, type ReactNode } from 'react'
import Icon from '../ui/Icon'
import { COVER_PALETTES, paletteIndexFor } from '../../music/catalog'
import { useAssetUrl } from '../../music/useAssetUrl'
import type { MusicTrack } from '../../music/types'
import { cx } from '../../lib/utils'

interface Props {
  track?: MusicTrack
  title?: string
  cover?: string
  gradient?: number
  className?: string
  rounded?: string
  /** 渐变封面上是否显示大字/标签 */
  label?: boolean
  children?: ReactNode
}

/**
 * 统一封面：优先使用图片（远程 / 本地 IndexedDB），
 * 没有封面时用确定性渐变 + 唱片纹样生成高级感封面。
 */
export default function CoverArt({
  track,
  title,
  cover,
  gradient,
  className,
  rounded = 'rounded-2xl',
  label = true,
  children
}: Props): JSX.Element {
  const localCover = useAssetUrl(track?.coverKey)
  const src = cover ?? track?.cover ?? localCover
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])
  const paletteIndex = paletteIndexFor(track?.id ?? title ?? 'libretv', gradient ?? track?.gradient)
  const palette = COVER_PALETTES[paletteIndex]
  const text = title ?? track?.title ?? ''
  const initial = text.trim().slice(0, 1).toUpperCase() || 'L'

  return (
    <div
      className={cx(
        'relative isolate overflow-hidden bg-ink-850 shadow-[0_18px_45px_-24px_rgba(0,0,0,0.92)]',
        rounded,
        className
      )}
      style={{ containerType: 'inline-size' }}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={text}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `linear-gradient(140deg, ${palette.from} 0%, ${palette.via} 52%, ${palette.to} 100%)`
          }}
        >
          <div
            className="absolute inset-0"
            style={{
              backgroundImage: `radial-gradient(circle at 78% 16%, ${palette.glow}75, transparent 48%), radial-gradient(circle at 14% 88%, rgba(0,0,0,0.48), transparent 58%)`
            }}
          />
          {/* 抽象声波同心环 */}
          <div className="absolute -right-[20%] -top-[18%] h-[68%] w-[68%] rounded-full border border-white/[0.16]" />
          <div className="absolute -right-[8%] -top-[6%] h-[44%] w-[44%] rounded-full border border-white/[0.1]" />
          <div className="absolute -bottom-[24%] -left-[18%] h-[72%] w-[72%] rounded-full border border-white/[0.08]" />
          <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/35 to-transparent" />
          <Icon
            name="waveform"
            className="absolute right-[9%] top-[10%] text-white/25"
            size={64}
            strokeWidth={1.2}
          />
          {label && (
            <>
              <span className="cover-initial absolute bottom-[9%] left-[9%] text-[clamp(20px,3.2vw,52px)] font-black leading-none tracking-[-0.06em] text-white/95 drop-shadow-[0_4px_18px_rgba(0,0,0,0.4)]">
                {initial}
              </span>
              <span className="cover-micro absolute bottom-[11%] right-[9%] text-[8px] font-semibold uppercase tracking-[0.28em] text-white/55">
                LibreTV Music
              </span>
            </>
          )}
          <div className="music-grain absolute inset-0 opacity-[0.15]" />
        </div>
      )}
      <div className={cx('pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/[0.12]', rounded)} />
      {children}
    </div>
  )
}

/** 歌单封面：有真实封面时 2×2 拼贴，全为内置渐变时渲染高定黑胶艺术封套 */
export function PlaylistCover({
  tracks,
  gradient,
  className,
  rounded = 'rounded-2xl'
}: {
  tracks: MusicTrack[]
  gradient?: number
  className?: string
  rounded?: string
}): JSX.Element {
  const covers = tracks.slice(0, 4)
  const hasRealImage = covers.some((t) => Boolean(t?.cover || t?.coverKey))
  const paletteIndex = paletteIndexFor(tracks[0]?.id ?? 'playlist', gradient)
  const palette = COVER_PALETTES[paletteIndex]
  const subPalette = COVER_PALETTES[(paletteIndex + 2) % COVER_PALETTES.length]

  if (!hasRealImage) {
    return (
      <div
        className={cx('relative isolate overflow-hidden bg-ink-850', rounded, className)}
        style={{
          backgroundImage: `linear-gradient(135deg, ${palette.from} 0%, ${palette.via} 52%, ${palette.to} 100%)`
        }}
      >
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `radial-gradient(circle at 80% 18%, ${palette.glow}80, transparent 48%), radial-gradient(circle at 18% 84%, ${subPalette.glow}55, transparent 52%)`
          }}
        />
        {/* 内部微缩唱片叠层 */}
        <div className="absolute -right-[14%] top-1/2 h-[74%] w-[74%] -translate-y-1/2 rounded-full bg-[radial-gradient(circle_at_35%_30%,#2d2d35,#0c0d12_62%,#050608)] opacity-85 shadow-2xl ring-1 ring-white/15">
          <div className="absolute inset-[10%] rounded-full border border-white/[0.1]" />
          <div className="absolute inset-[22%] rounded-full border border-white/[0.07]" />
          <div
            className="absolute left-1/2 top-1/2 h-[34%] w-[34%] -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-white/20"
            style={{
              backgroundImage: `linear-gradient(135deg, ${palette.glow}, ${palette.via})`
            }}
          />
          <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/80" />
        </div>
        {/* 左侧玻璃铭牌条 */}
        <div className="absolute inset-y-0 left-0 w-[56%] bg-gradient-to-r from-black/45 via-black/20 to-transparent" />
        <div className="absolute left-[10%] top-[12%] flex items-center gap-1 text-[8px] font-bold uppercase tracking-[0.24em] text-white/70">
          <span className="h-1.5 w-1.5 rounded-full bg-white/80" />
          EDITION
        </div>
        <Icon
          name="waveform"
          size={42}
          strokeWidth={1.4}
          className="absolute bottom-[10%] left-[10%] text-white/85 drop-shadow"
        />
        <div className="music-grain pointer-events-none absolute inset-0 opacity-[0.16]" />
        <div className={cx('pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/15', rounded)} />
      </div>
    )
  }

  return (
    <div className={cx('relative overflow-hidden bg-ink-850', rounded, className)}>
      <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-[2px]">
        {Array.from({ length: 4 }).map((_, index) => {
          const track = covers[index]
          return (
            <CoverArt
              key={track?.id ?? `empty-${index}`}
              track={track}
              title={track?.title ?? 'LibreTV'}
              gradient={track?.gradient ?? (typeof gradient === 'number' ? gradient + index : index)}
              rounded="rounded-none"
              label={false}
              className="h-full w-full"
            />
          )
        })}
      </div>
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/10" />
      <div className={cx('pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/15', rounded)} />
    </div>
  )
}
