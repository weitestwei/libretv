import { useNavigate } from 'react-router-dom'
import type { MusicPlaylist, MusicTrack } from '../../music/types'
import { paletteFor } from '../../music/catalog'
import { onlineBadgeLabel } from '../../music/online'
import { useMusicStore } from '../../state/music'
import { cx } from '../../lib/utils'
import CoverArt, { PlaylistCover } from './CoverArt'
import Equalizer from './Equalizer'
import Icon from '../ui/Icon'

/** 歌单卡片 */
export function PlaylistCard({
  playlist,
  tracks,
  className
}: {
  playlist: MusicPlaylist
  tracks: MusicTrack[]
  className?: string
}): JSX.Element {
  const nav = useNavigate()
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  const playPlaylist = useMusicStore((state) => state.playPlaylist)
  const toggle = useMusicStore((state) => state.toggle)
  const items = playlist.trackIds
    .map((id) => tracks.find((track) => track.id === id))
    .filter((track): track is MusicTrack => Boolean(track))
  const active = Boolean(currentId && playlist.trackIds.includes(currentId))
  const hasCurrent = active && playing

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => nav(`/music/playlist/${playlist.id}`)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') nav(`/music/playlist/${playlist.id}`)
      }}
      className={cx('group cursor-pointer text-left', className ?? 'w-[160px] shrink-0 sm:w-[180px]')}
    >
      <div className="relative">
        <PlaylistCover
          tracks={items}
          gradient={playlist.gradient}
          rounded="rounded-[20px]"
          className="aspect-square w-full transition duration-300 group-hover:-translate-y-1 group-hover:shadow-[0_24px_54px_-22px_rgba(0,0,0,0.92)]"
        />
        <span className="pointer-events-none absolute inset-0 rounded-[20px] bg-black/25 opacity-0 transition group-hover:opacity-100" />
        <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-full border border-white/20 bg-black/40 px-2 py-0.5 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-white/85 backdrop-blur-md">
          {playlist.builtin ? '精选' : '歌单'}
        </span>
        {hasCurrent && (
          <span className="pointer-events-none absolute right-2.5 top-2.5 flex h-6 items-center gap-1 rounded-full border border-white/20 bg-black/45 px-2 backdrop-blur-md">
            <Equalizer playing={playing} bars={3} className="h-2.5 text-white" />
            <span className="text-[8px] font-medium text-white/90">播放中</span>
          </span>
        )}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            if (active) toggle()
            else playPlaylist(playlist.id)
          }}
          aria-label={hasCurrent ? `暂停歌单 ${playlist.name}` : `播放歌单 ${playlist.name}`}
          className={cx(
            'absolute bottom-2.5 right-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-white text-ink-950 shadow-[0_10px_24px_rgba(0,0,0,0.65)] transition hover:scale-105 active:scale-95',
            active ? 'opacity-100' : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
          )}
        >
          {hasCurrent ? <Icon name="pause" size={14} /> : <Icon name="play" size={14} className="ml-0.5" />}
        </button>
      </div>
      <p className="mt-2.5 truncate text-[13px] font-semibold text-slate-100 transition group-hover:text-accent-soft">
        {playlist.name}
      </p>
      <p className="mt-0.5 truncate text-[10.5px] text-slate-500">
        {items.length} 首
        {playlist.description ? ` · ${playlist.description}` : ''}
      </p>
    </div>
  )
}

/** 单曲卡片（横向滚动） */
export function TrackCard({
  track,
  queue,
  className,
  onPlay,
  onFavorite,
  onMore,
  favorite = false
}: {
  track: MusicTrack
  queue?: string[]
  className?: string
  /** 在线结果尚未进入曲库时，由调用方负责播放 */
  onPlay?: (track: MusicTrack) => void
  /** 在线结果收藏前需要先写入曲库 */
  onFavorite?: (track: MusicTrack) => void
  onMore?: (track: MusicTrack) => void
  favorite?: boolean
}): JSX.Element {
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  const playTrack = useMusicStore((state) => state.playTrack)
  const toggle = useMusicStore((state) => state.toggle)
  const active = currentId === track.id

  const play = (): void => {
    if (active) {
      toggle()
      return
    }
    if (onPlay) {
      onPlay(track)
      return
    }
    playTrack(track.id, queue)
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={play}
      onKeyDown={(event) => {
        if (event.key === 'Enter') play()
      }}
      className={cx('group cursor-pointer text-left', className ?? 'w-[130px] shrink-0 sm:w-[144px]')}
    >
      <div className="relative">
        <CoverArt
          track={track}
          label={false}
          rounded="rounded-[18px]"
          className="aspect-square w-full transition duration-300 group-hover:-translate-y-1 group-hover:shadow-[0_22px_48px_-20px_rgba(0,0,0,0.92)]"
        />
        <span className="pointer-events-none absolute inset-0 rounded-[18px] bg-black/20 opacity-0 transition group-hover:opacity-100" />
        <span
          className={cx(
            'absolute bottom-2.5 right-2.5 flex h-8 w-8 items-center justify-center rounded-full bg-white text-ink-950 shadow-[0_8px_20px_rgba(0,0,0,0.65)] transition',
            active ? 'opacity-100' : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
          )}
        >
          {active && playing ? <Icon name="pause" size={12} /> : <Icon name="play" size={12} className="ml-0.5" />}
        </span>
        {track.radio ? (
          <span className="absolute left-2 top-2 rounded-full border border-emerald-400/35 bg-black/50 px-1.5 py-0.5 text-[8px] font-semibold tracking-wide text-emerald-300 backdrop-blur-md">
            LIVE
          </span>
        ) : track.source === 'online' ? (
          <span
            className={cx(
              'absolute left-2 top-2 rounded-full border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide backdrop-blur-md',
              track.preview
                ? 'border-amber-300/35 bg-black/50 text-amber-200'
                : 'border-fuchsia-300/35 bg-black/50 text-fuchsia-200'
            )}
          >
            {onlineBadgeLabel(track)}
          </span>
        ) : null}
        {(onFavorite || onMore) && (
          <div className="absolute right-2 top-2 flex flex-col gap-1">
            {onFavorite && (
              <button
                type="button"
                aria-label={favorite ? '取消收藏' : '收藏'}
                onClick={(event) => {
                  event.stopPropagation()
                  onFavorite(track)
                }}
                className={cx(
                  'flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/45 backdrop-blur-md transition hover:bg-black/65',
                  favorite
                    ? 'text-rose-300 opacity-100'
                    : 'text-white/75 opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
                )}
              >
                <Icon name={favorite ? 'heart-filled' : 'heart'} size={13} />
              </button>
            )}
            {onMore && (
              <button
                type="button"
                aria-label="更多操作"
                onClick={(event) => {
                  event.stopPropagation()
                  onMore(track)
                }}
                className="flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white/75 opacity-100 backdrop-blur-md transition hover:bg-black/65 sm:opacity-0 sm:group-hover:opacity-100"
              >
                <Icon name="more" size={13} />
              </button>
            )}
          </div>
        )}
      </div>
      <p className={cx('mt-2 truncate text-[12.5px] font-medium', active ? 'text-accent-soft' : 'text-slate-100')}>
        {track.title}
      </p>
      <p className="mt-0.5 truncate text-[10.5px] text-slate-500">{track.artist}</p>
    </div>
  )
}

/** 电台卡片 */
export function RadioCard({
  station,
  className,
  onPlay
}: {
  station: MusicTrack
  className?: string
  /** 目录电台尚未进入曲库时，由调用方负责播放 */
  onPlay?: (station: MusicTrack) => void
}): JSX.Element {
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  const playTrack = useMusicStore((state) => state.playTrack)
  const toggle = useMusicStore((state) => state.toggle)
  const palette = paletteFor(station.id, station.gradient)
  const active = currentId === station.id

  const play = (): void => {
    if (active) {
      toggle()
      return
    }
    if (onPlay) {
      onPlay(station)
      return
    }
    playTrack(station.id, [station.id])
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={play}
      onKeyDown={(event) => {
        if (event.key === 'Enter') play()
      }}
      className={cx(
        'group relative cursor-pointer overflow-hidden rounded-[22px] border border-white/[0.11] p-4 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_20px_48px_-26px_rgba(0,0,0,0.92)] transition duration-300 hover:-translate-y-0.5 hover:border-white/25',
        className ?? 'w-[224px] shrink-0'
      )}
      style={{
        backgroundImage: `linear-gradient(135deg, ${palette.from} 0%, ${palette.via} 55%, ${palette.to} 100%)`
      }}
    >
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: `radial-gradient(circle at 82% 8%, ${palette.glow}66, transparent 48%), linear-gradient(to top, rgba(0,0,0,0.58), transparent 62%)`
        }}
      />
      {/* 调频刻度装饰线 */}
      <div className="pointer-events-none absolute right-3.5 top-10 flex items-end gap-[3px] opacity-30">
        {[8, 14, 10, 18, 11, 15, 9, 13].map((h, i) => (
          <span key={i} className="w-[1.5px] rounded-full bg-white" style={{ height: `${h}px` }} />
        ))}
      </div>
      <Icon
        name="radio"
        size={92}
        strokeWidth={1}
        className="pointer-events-none absolute -bottom-5 -right-3 text-white/[0.09]"
      />
      <div className="relative flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 rounded-full border border-white/25 bg-black/30 px-2.5 py-0.5 text-[8.5px] font-semibold tracking-[0.16em] text-white/90 backdrop-blur-md">
          <span className="live-dot h-1 w-1" />
          LIVE
        </span>
        {active && <Equalizer playing={playing} bars={4} className="h-3 text-white/90" />}
      </div>
      <div className="relative mt-9">
        <p className="truncate text-[15.5px] font-bold tracking-tight text-white">{station.title}</p>
        <p className="mt-0.5 truncate text-[10.5px] text-white/65">{station.artist}</p>
        <div className="mt-2.5 flex flex-wrap gap-1">
          {station.tags?.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-white/15 bg-black/30 px-2 py-0.5 text-[8.5px] text-white/75 backdrop-blur-sm"
            >
              {tag}
            </span>
          ))}
        </div>
      </div>
      <span className="absolute bottom-3.5 right-3.5 flex h-9 w-9 items-center justify-center rounded-full bg-white text-ink-950 shadow-[0_10px_24px_rgba(0,0,0,0.65)] transition group-hover:scale-105">
        <Icon name={active && playing ? 'pause' : 'play'} size={13} className={active && playing ? '' : 'ml-0.5'} />
      </span>
    </div>
  )
}
