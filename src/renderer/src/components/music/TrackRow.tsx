import { memo, type KeyboardEvent, type ReactNode } from 'react'
import type { MusicTrack } from '../../music/types'
import { onlineBadgeLabel } from '../../music/online'
import { useMusicStore } from '../../state/music'
import { formatTime, cx } from '../../lib/utils'
import CoverArt from './CoverArt'
import Equalizer from './Equalizer'
import Icon from '../ui/Icon'
import IconButton from '../ui/IconButton'

interface Props {
  track: MusicTrack
  /** 点击播放时使用的队列；不传则沿用当前队列 */
  queue?: string[]
  index?: number
  onMore?: (track: MusicTrack) => void
  showAlbum?: boolean
  compact?: boolean
  /** 行尾附加操作（例如从歌单移除） */
  trailing?: ReactNode
  /** 在线搜索结果尚未进入曲库时，由调用方负责播放 */
  onPlay?: (track: MusicTrack) => void
  /** 在线搜索结果收藏前需要先写入曲库 */
  onFavorite?: (track: MusicTrack) => void
}

function TrackRow({
  track,
  queue,
  index,
  onMore,
  showAlbum = true,
  compact = false,
  trailing,
  onPlay,
  onFavorite
}: Props): JSX.Element {
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  // 布尔选择器：只关心「本曲是否收藏」，收藏任意他曲时本行选择结果不变，不触发重渲染。
  // （父组件未传 isFav 且收藏状态全网共享 store 内，改为在此处收敛，不扩散到两个调用方签名。）
  const favorite = useMusicStore((state) => state.favorites.includes(track.id))
  const playTrack = useMusicStore((state) => state.playTrack)
  const toggle = useMusicStore((state) => state.toggle)
  const toggleFavorite = useMusicStore((state) => state.toggleFavorite)

  const active = currentId === track.id
  const isPlaying = active && playing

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

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      play()
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={play}
      onKeyDown={onKeyDown}
      className={cx(
        'group relative flex cursor-pointer items-center gap-3 rounded-2xl border px-3 py-2 outline-none transition duration-200',
        active
          ? 'border-accent/30 bg-gradient-to-r from-accent/[0.14] via-accent/[0.04] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
          : 'border-transparent hover:border-white/[0.06] hover:bg-white/[0.045] focus-visible:ring-2 focus-visible:ring-accent/60'
      )}
    >
      {active && (
        <span className="absolute inset-y-2.5 left-0 w-[3px] rounded-r-full bg-accent shadow-[0_0_10px_rgb(var(--accent))]" />
      )}
      {typeof index === 'number' && (
        <span
          className={cx(
            'hidden w-6 shrink-0 text-center font-mono text-[11px] tabular-nums sm:block',
            active ? 'font-bold text-accent-soft' : 'text-slate-600 group-hover:text-slate-400'
          )}
        >
          {String(index + 1).padStart(2, '0')}
        </span>
      )}

      <div className={cx('relative shrink-0', compact ? 'h-9 w-9' : 'h-11 w-11')}>
        <CoverArt
          track={track}
          rounded={compact ? 'rounded-lg' : 'rounded-xl'}
          label={false}
          className="h-full w-full"
        />
        <span
          className={cx(
            'absolute inset-0 flex items-center justify-center rounded-xl bg-black/50 transition',
            isPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          )}
        >
          {isPlaying ? (
            <Equalizer playing bars={3} className="h-3.5 text-white" />
          ) : (
            <Icon name="play" size={13} className="ml-0.5 text-white" />
          )}
        </span>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <p className={cx('truncate text-[13.5px]', active ? 'font-semibold text-white' : 'font-medium text-slate-200')}>
            {track.title}
          </p>
          {track.radio && (
            <span className="shrink-0 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-wide text-emerald-300">
              LIVE
            </span>
          )}
          {track.source === 'local' && (
            <span className="hidden shrink-0 rounded-full border border-white/[0.08] bg-white/[0.05] px-1.5 py-0.5 text-[8.5px] text-slate-400 sm:inline">
              本地
            </span>
          )}
          {track.source === 'online' && (
            <span
              className={cx(
                'shrink-0 rounded-full px-1.5 py-0.5 text-[8.5px] font-medium',
                track.preview
                  ? 'border border-amber-400/20 bg-amber-400/10 text-amber-300'
                  : 'border border-fuchsia-400/20 bg-fuchsia-500/10 text-fuchsia-300'
              )}
            >
              {onlineBadgeLabel(track)}
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate text-[11px] text-slate-500">
          {track.artist}
          {showAlbum && track.album ? ` · ${track.album}` : ''}
        </p>
      </div>

      {!compact && (
        <span className="hidden w-14 shrink-0 text-right font-mono text-[11px] tabular-nums text-slate-500 md:block">
          {track.radio ? '直播' : track.duration > 0 ? formatTime(track.duration) : '--:--'}
        </span>
      )}

      <IconButton
        icon={favorite ? 'heart-filled' : 'heart'}
        label={favorite ? '取消收藏' : '收藏'}
        size={14}
        variant="ghost"
        className={cx('h-8 w-8', favorite && 'text-rose-400 hover:text-rose-300')}
        onClick={(event) => {
          event.stopPropagation()
          if (onFavorite) onFavorite(track)
          else toggleFavorite(track.id)
        }}
      />
      {trailing}
      {onMore && (
        <IconButton
          icon="more"
          label="更多操作"
          size={15}
          variant="ghost"
          className="h-8 w-8"
          onClick={(event) => {
            event.stopPropagation()
            onMore(track)
          }}
        />
      )}
    </div>
  )
}

// memo 化：列表父层只在 items 变化时重渲染，行 props（track 引用、queue 数组）稳定时跳过重渲染。
// 注意：调用方若内联传入 queue={items.map(...)}（新数组）或 trailing（新节点），浅比较会失效 → 功能无变化、
// 仅少一次跳过机会；当前两处音乐页调用方即属此形态，未改其签名（清单外文件不扩散）。
export default memo(TrackRow)
