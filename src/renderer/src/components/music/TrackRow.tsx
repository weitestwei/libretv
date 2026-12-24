import { memo, type KeyboardEvent, type ReactNode } from 'react'
import type { MusicTrack } from '../../music/types'
import { canDownloadTrack } from '../../music/download'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import { formatTime, cx } from '../../lib/utils'
import CoverArt from './CoverArt'
import Equalizer from './Equalizer'
import MusicSourceBadge from './MusicSourceBadge'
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

/** 行内下载按钮：独立订阅下载状态，避免进度刷新整行 */
function TrackDownloadButton({ track }: { track: MusicTrack }): JSX.Element {
  const downloadingThis = useMusicStore((state) => state.downloadingId === track.id)
  const progress = useMusicStore((state) => (downloadingThis ? state.downloadProgress : 0))
  const downloadingOther = useMusicStore((state) => Boolean(state.downloadingId) && state.downloadingId !== track.id)
  const addOnlineTracks = useMusicStore((state) => state.addOnlineTracks)
  const downloadTrack = useMusicStore((state) => state.downloadTrack)
  const toast = useAppStore((state) => state.toastShow)

  return (
    <IconButton
      icon="download"
      label={downloadingThis ? `下载中 ${Math.round(progress * 100)}%` : '下载到本地'}
      size={14}
      variant="ghost"
      disabled={downloadingOther}
      className={cx('h-8 w-8', downloadingThis && 'text-sky-300')}
      title={downloadingThis ? `下载中 ${Math.round(progress * 100)}%` : '下载到本地音乐库'}
      onClick={(event) => {
        event.stopPropagation()
        if (downloadingThis || downloadingOther) return
        addOnlineTracks([track])
        void downloadTrack(track.id)
          .then((result) => {
            toast(result.duplicate ? '这首已经在本地音乐库中' : '已下载到本地音乐库', 'success')
          })
          .catch((reason: unknown) => {
            toast(reason instanceof Error ? reason.message : '下载失败', 'error')
          })
      }}
    />
  )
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
  const favorite = useMusicStore((state) => state.favorites.includes(track.id))
  const playTrack = useMusicStore((state) => state.playTrack)
  const toggle = useMusicStore((state) => state.toggle)
  const toggleFavorite = useMusicStore((state) => state.toggleFavorite)

  const active = currentId === track.id
  const isPlaying = active && playing
  const downloadAllowed = !compact && canDownloadTrack(track).ok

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
        'group relative flex cursor-pointer items-center gap-3 rounded-2xl border px-3 py-2.5 outline-none transition duration-200',
        active
          ? 'border-accent/35 bg-gradient-to-r from-accent/[0.16] via-accent/[0.06] to-transparent'
          : 'border-transparent hover:border-white/[0.08] hover:bg-white/[0.05] focus-visible:ring-2 focus-visible:ring-accent/60'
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

      <div className={cx('relative shrink-0', compact ? 'h-10 w-10' : 'h-11 w-11 sm:h-12 sm:w-12')}>
        <CoverArt
          track={track}
          rounded="rounded-xl"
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
          <p className={cx('truncate', compact ? 'text-[13px]' : 'text-[13.5px]', active ? 'font-semibold text-white' : 'font-medium text-slate-100')}>
            {track.title}
          </p>
          {track.radio && (
            <span className="shrink-0 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-wide text-emerald-300">
              LIVE
            </span>
          )}
          {track.source === 'local' && (
            <span className="shrink-0 rounded-md border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 text-[9px] text-slate-300">
              本地
            </span>
          )}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-[11.5px] text-slate-400">
            {track.artist}
            {showAlbum && track.album ? ` · ${track.album}` : ''}
          </p>
          {!track.radio && track.source === 'online' && (
            <span className="shrink-0">
              <MusicSourceBadge
                provider={track.provider}
                quality={track.quality}
                preview={track.preview}
                license={track.license}
              />
            </span>
          )}
          {track.source !== 'online' && track.quality && track.quality !== 'unknown' && (
            <span className="shrink-0">
              <MusicSourceBadge quality={track.quality} showSource={false} />
            </span>
          )}
        </div>
      </div>

      {!compact && (
        <span className="hidden w-12 shrink-0 text-right font-mono text-[11px] tabular-nums text-slate-500 sm:block">
          {track.radio ? '直播' : track.duration > 0 ? formatTime(track.duration) : '--:--'}
        </span>
      )}

      <IconButton
        icon={favorite ? 'heart-filled' : 'heart'}
        label={favorite ? '取消收藏' : '收藏'}
        size={14}
        variant="ghost"
        className={cx('h-8 w-8 shrink-0', favorite && 'text-rose-400 hover:text-rose-300')}
        onClick={(event) => {
          event.stopPropagation()
          if (onFavorite) onFavorite(track)
          else toggleFavorite(track.id)
        }}
      />
      {downloadAllowed && <TrackDownloadButton track={track} />}
      {trailing}
      {onMore && (
        <IconButton
          icon="more"
          label="更多操作"
          size={15}
          variant="ghost"
          className="h-8 w-8 shrink-0"
          onClick={(event) => {
            event.stopPropagation()
            onMore(track)
          }}
        />
      )}
    </div>
  )
}

export default memo(TrackRow)
