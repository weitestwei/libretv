import { useMusicStore } from '../../state/music'
import { isAndroid } from '../../mobile/platform'
import { cx, formatTime } from '../../lib/utils'
import Sheet from '../ui/Sheet'
import CoverArt from './CoverArt'
import Equalizer from './Equalizer'
import Icon from '../ui/Icon'
import IconButton from '../ui/IconButton'

interface Props {
  open: boolean
  onClose: () => void
}

/** 当前播放队列 */
export default function QueueSheet({ open, onClose }: Props): JSX.Element {
  const queue = useMusicStore((state) => state.queue)
  const tracks = useMusicStore((state) => state.tracks)
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  const shuffle = useMusicStore((state) => state.shuffle)
  const playTrack = useMusicStore((state) => state.playTrack)
  const removeFromQueue = useMusicStore((state) => state.removeFromQueue)
  const clearQueue = useMusicStore((state) => state.clearQueue)
  const toggleShuffle = useMusicStore((state) => state.toggleShuffle)

  const items = queue
    .map((id) => tracks.find((track) => track.id === id))
    .filter((track): track is NonNullable<typeof track> => Boolean(track))

  return (
    <Sheet
      open={open}
      onClose={onClose}
      side={isAndroid ? 'bottom' : 'right'}
      title="播放队列"
      subtitle={`${items.length} 首${shuffle ? ' · 随机播放' : ''}`}
      footer={
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={toggleShuffle}
            className={cx(
              'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] transition',
              shuffle
                ? 'bg-accent/20 text-accent-soft ring-1 ring-accent/30'
                : 'text-slate-500 hover:bg-white/[0.06] hover:text-slate-200'
            )}
          >
            <Icon name="shuffle" size={13} />
            随机播放
          </button>
          <button
            type="button"
            onClick={clearQueue}
            disabled={items.length <= 1}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] text-slate-500 transition hover:bg-white/[0.06] hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Icon name="trash" size={13} />
            清空队列
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-0.5 pb-2">
        {items.length === 0 && <p className="px-2 py-6 text-center text-[11.5px] text-slate-500">队列是空的</p>}
        {items.map((track, index) => {
          const active = track.id === currentId
          return (
            <div
              key={`${track.id}-${index}`}
              role="button"
              tabIndex={0}
              onClick={() => playTrack(track.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') playTrack(track.id)
              }}
              className={cx(
                'group flex cursor-pointer items-center gap-2.5 rounded-xl border px-2.5 py-2 transition',
                active
                  ? 'border-accent/25 bg-accent/[0.1]'
                  : 'border-transparent hover:border-white/[0.06] hover:bg-white/[0.045]'
              )}
            >
              <span className="w-5 shrink-0 text-center font-mono text-[10px] tabular-nums text-slate-600">
                {active ? <span className="live-dot h-1.5 w-1.5 bg-accent" /> : String(index + 1).padStart(2, '0')}
              </span>
              <div className="relative h-9 w-9 shrink-0">
                <CoverArt track={track} label={false} rounded="rounded-lg" className="h-full w-full" />
                {active && (
                  <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/45">
                    <Equalizer playing={playing} bars={3} className="h-3 text-white" />
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className={cx('truncate text-[12.5px]', active ? 'font-semibold text-accent-soft' : 'text-slate-200')}>
                  {track.title}
                </p>
                <p className="truncate text-[10px] text-slate-500">{track.artist}</p>
              </div>
              <span className="shrink-0 font-mono text-[10px] tabular-nums text-slate-500">
                {track.radio ? 'LIVE' : track.duration > 0 ? formatTime(track.duration) : '--:--'}
              </span>
              <IconButton
                icon="close"
                label="从队列移除"
                size={12}
                variant="ghost"
                className="h-7 w-7 opacity-60 sm:opacity-0 sm:group-hover:opacity-100"
                onClick={(event) => {
                  event.stopPropagation()
                  removeFromQueue(track.id)
                }}
              />
            </div>
          )
        })}
      </div>
    </Sheet>
  )
}
