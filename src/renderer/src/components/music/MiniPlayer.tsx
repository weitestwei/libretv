import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMusicStore } from '../../state/music'
import { cx, formatTime } from '../../lib/utils'
import CoverArt from './CoverArt'
import Equalizer, { BufferingBars } from './Equalizer'
import MusicSlider from './MusicSlider'
import QueueSheet from './QueueSheet'
import Icon from '../ui/Icon'
import IconButton from '../ui/IconButton'

interface Props {
  /** 安卓端：更紧凑的悬浮条 */
  compact?: boolean
}

/** 紧凑条顶部进度条：独立订阅 position/duration，避免父组件整树随 position 重渲染 */
function MiniProgressBar({ live }: { live: boolean }): JSX.Element {
  const position = useMusicStore((state) => state.position)
  const duration = useMusicStore((state) => state.duration)
  const percent = !live && duration > 0 ? Math.min(100, (position / duration) * 100) : 0
  return (
    <div
      className={cx('h-full transition-[width] duration-300', live ? 'bg-emerald-400' : 'bg-accent')}
      style={{ width: live ? '100%' : `${percent}%` }}
    />
  )
}

/** 紧凑条时间文本：独立订阅 position/duration */
function MiniTimeText({ live }: { live: boolean }): JSX.Element {
  const position = useMusicStore((state) => state.position)
  const duration = useMusicStore((state) => state.duration)
  return (
    <>
      {!live && duration > 0 ? ` · ${formatTime(position)} / ${formatTime(duration)}` : ''}
    </>
  )
}

/** 桌面条进度区：独立订阅 position/duration/seek，父组件不再随 position 重渲染 */
function MiniProgressControls({ live }: { live: boolean }): JSX.Element {
  const position = useMusicStore((state) => state.position)
  const duration = useMusicStore((state) => state.duration)
  const seek = useMusicStore((state) => state.seek)
  return (
    <div className="flex w-full min-w-0 max-w-[560px] items-center gap-2.5">
      <span className="w-9 shrink-0 text-right font-mono text-[10px] tabular-nums text-slate-500">
        {live ? 'LIVE' : formatTime(position)}
      </span>
      <MusicSlider
        value={position}
        max={live ? 0 : duration}
        onChange={seek}
        disabled={live || duration <= 0}
        className="min-w-0 flex-1"
      />
      <span className="w-9 shrink-0 font-mono text-[10px] tabular-nums text-slate-500">
        {live ? '∞' : formatTime(duration)}
      </span>
    </div>
  )
}

/** 常驻底部播放条：路由切换不中断播放 */
export default function MiniPlayer({ compact = false }: Props): JSX.Element | null {
  const nav = useNavigate()
  const currentId = useMusicStore((state) => state.currentId)
  // 按 id 取当前曲目，避免订阅整个 tracks 数组随任意曲目变更重渲染
  const track = useMusicStore((state) => state.tracks.find((item) => item.id === currentId))
  const playing = useMusicStore((state) => state.playing)
  const buffering = useMusicStore((state) => state.buffering)
  const volume = useMusicStore((state) => state.volume)
  const muted = useMusicStore((state) => state.muted)
  const repeat = useMusicStore((state) => state.repeat)
  const shuffle = useMusicStore((state) => state.shuffle)
  const favorites = useMusicStore((state) => state.favorites)
  const toggle = useMusicStore((state) => state.toggle)
  const next = useMusicStore((state) => state.next)
  const prev = useMusicStore((state) => state.prev)
  const setVolume = useMusicStore((state) => state.setVolume)
  const toggleMute = useMusicStore((state) => state.toggleMute)
  const cycleRepeat = useMusicStore((state) => state.cycleRepeat)
  const toggleShuffle = useMusicStore((state) => state.toggleShuffle)
  const toggleFavorite = useMusicStore((state) => state.toggleFavorite)
  const closePlayer = useMusicStore((state) => state.closePlayer)

  const [queueOpen, setQueueOpen] = useState(false)
  if (!track) return null

  const favorite = favorites.includes(track.id)
  const live = Boolean(track.radio)

  const openNowPlaying = (): void => { void nav('/music/now') }
  const playButton = (size: number): JSX.Element => (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        toggle()
      }}
      aria-label={playing ? '暂停' : '播放'}
      className={cx(
        'flex shrink-0 items-center justify-center rounded-full bg-white text-ink-950 shadow-[0_8px_22px_-6px_rgba(255,255,255,0.45)] transition hover:scale-105 active:scale-95',
        size === 34 ? 'h-[34px] w-[34px]' : 'h-9 w-9'
      )}
    >
      {buffering ? (
        <BufferingBars bars={3} className="h-3.5 text-ink-950" />
      ) : (
        <Icon name={playing ? 'pause' : 'play'} size={size === 34 ? 14 : 15} className={playing ? '' : 'ml-0.5'} />
      )}
    </button>
  )

  if (compact) {
    return (
      <>
        <div className="shrink-0 px-3 pb-1">
          <div className="tv-mini-player stream-panel relative overflow-hidden rounded-[8px]" data-accent="rose">
            <div className="absolute inset-x-0 top-0 h-[2px] bg-white/[0.08]">
              <MiniProgressBar live={live} />
            </div>
            <div
              role="button"
              tabIndex={0}
              onClick={openNowPlaying}
              onKeyDown={(event) => {
                if (event.key === 'Enter') openNowPlaying()
              }}
              className="flex items-center gap-2.5 p-2 pr-2.5"
            >
              <div className="relative h-10 w-10 shrink-0">
                <CoverArt track={track} label={false} rounded="rounded-xl" className="h-full w-full" />
                {live && (
                  <span className="absolute -right-1 -top-1 flex h-4 items-center gap-0.5 rounded-full border border-emerald-400/40 bg-ink-950 px-1 text-[7px] font-bold tracking-wide text-emerald-300">
                    <span className="live-dot h-1 w-1" />
                    LIVE
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-[12.5px] font-medium text-slate-100">{track.title}</p>
                  {track.preview && (
                    <span className="shrink-0 rounded-full bg-amber-400/10 px-1.5 py-0.5 text-[8px] text-amber-300">
                      试听
                    </span>
                  )}
                  {playing && !live && <Equalizer playing bars={3} className="h-2.5 text-accent-soft" />}
                </div>
                <p className="mt-0.5 truncate text-[10px] text-slate-500">
                  {track.artist}
                  <MiniTimeText live={live} />
                </p>
              </div>
              {playButton(34)}
              <IconButton
                icon="skip-next"
                label="下一首"
                size={16}
                variant="ghost"
                className="h-8 w-8"
                onClick={(event) => {
                  event.stopPropagation()
                  next()
                }}
              />
              <IconButton
                icon="queue"
                label="播放队列"
                size={16}
                variant="ghost"
                className="h-8 w-8"
                onClick={(event) => {
                  event.stopPropagation()
                  setQueueOpen(true)
                }}
              />
              <IconButton
                icon="close"
                label="关闭播放条"
                size={14}
                variant="ghost"
                className="h-8 w-8"
                onClick={(event) => {
                  event.stopPropagation()
                  closePlayer()
                }}
              />
            </div>
          </div>
        </div>
        <QueueSheet open={queueOpen} onClose={() => setQueueOpen(false)} />
      </>
    )
  }

  return (
    <>
      <div className="shrink-0 px-3 pb-2.5 pt-1">
        <div className="tv-mini-player player-dock relative overflow-hidden" data-accent="rose">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/35 to-transparent" />
          <div className="flex items-center gap-3 overflow-hidden px-3.5 py-2">
            {/* 曲目信息 */}
            <div
              role="button"
              tabIndex={0}
              onClick={openNowPlaying}
              onKeyDown={(event) => {
                if (event.key === 'Enter') openNowPlaying()
              }}
              className="group flex min-w-0 max-w-[34%] shrink-0 cursor-pointer items-center gap-3 text-left lg:w-[27%]"
            >
              <div className="relative h-12 w-12 shrink-0">
                <CoverArt track={track} label={false} rounded="rounded-xl" className="h-full w-full transition group-hover:scale-[1.04]" />
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-black/45 opacity-0 transition group-hover:opacity-100">
                  <Icon name="maximize" size={14} className="text-white" />
                </span>
                {live && (
                  <span className="absolute -right-1.5 -top-1.5 rounded-full border border-emerald-400/40 bg-ink-950 px-1.5 py-0.5 text-[7.5px] font-bold tracking-wide text-emerald-300">
                    LIVE
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-[13px] font-semibold text-slate-100 transition group-hover:text-accent-soft">
                    {track.title}
                  </p>
                  {track.preview && (
                    <span className="shrink-0 rounded-full border border-amber-400/20 bg-amber-400/10 px-1.5 py-0.5 text-[8px] font-medium text-amber-300">
                      试听
                    </span>
                  )}
                  {playing && !live && <Equalizer playing bars={3} className="h-2.5 text-accent-soft" />}
                </div>
                <p className="mt-0.5 truncate text-[11px] text-slate-400">
                  {track.artist}
                  {track.album ? ` · ${track.album}` : ''}
                </p>
              </div>
            </div>

            {/* 控制区 */}
            <div className="hidden min-w-0 flex-1 flex-col items-center gap-1 md:flex">
              <div className="flex items-center gap-1">
                <IconButton
                  icon="shuffle"
                  label="随机播放"
                  size={14}
                  variant="ghost"
                  active={shuffle}
                  className="hidden h-8 w-8 sm:inline-flex"
                  onClick={toggleShuffle}
                />
                <IconButton icon="skip-prev" label="上一首" size={16} variant="ghost" className="h-8 w-8" onClick={prev} />
                {playButton(36)}
                <IconButton icon="skip-next" label="下一首" size={16} variant="ghost" className="h-8 w-8" onClick={() => next()} />
                <IconButton
                  icon={repeat === 'one' ? 'repeat-one' : 'repeat'}
                  label={repeat === 'off' ? '循环关闭' : repeat === 'one' ? '单曲循环' : '列表循环'}
                  size={14}
                  variant="ghost"
                  active={repeat !== 'off'}
                  className="hidden h-8 w-8 sm:inline-flex"
                  onClick={cycleRepeat}
                />
              </div>
              <MiniProgressControls live={live} />
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-1 md:hidden">
              {playButton(36)}
              <IconButton icon="skip-next" label="下一首" size={16} variant="ghost" className="h-11 w-11" onClick={() => next()} />
              <IconButton icon="queue" label="播放队列" size={16} variant="ghost" className="h-11 w-11" onClick={() => setQueueOpen(true)} />
            </div>
            {/* 右侧 */}
            <div className="hidden shrink-0 items-center gap-0.5 md:flex">
              <IconButton
                icon={favorite ? 'heart-filled' : 'heart'}
                label={favorite ? '取消收藏' : '收藏'}
                size={15}
                variant="ghost"
                className={cx('hidden h-8 w-8 md:inline-flex', favorite && 'text-rose-400')}
                onClick={() => toggleFavorite(track.id)}
              />
              <IconButton
                icon={muted || volume === 0 ? 'volume-mute' : 'volume'}
                label={muted ? '取消静音' : '静音'}
                size={15}
                variant="ghost"
                className="hidden h-8 w-8 sm:inline-flex"
                onClick={toggleMute}
              />
              <div className="hidden w-20 items-center lg:flex">
                <MusicSlider
                  value={muted ? 0 : volume}
                  max={1}
                  onChange={setVolume}
                  ariaLabel="音量"
                  className="w-full"
                />
              </div>
              <IconButton
                icon="queue"
                label="播放队列"
                size={15}
                variant="ghost"
                className="h-8 w-8"
                onClick={() => setQueueOpen(true)}
              />
              <IconButton
                icon="maximize"
                label="打开全屏播放器"
                size={14}
                variant="ghost"
                className="hidden h-8 w-8 sm:inline-flex"
                onClick={openNowPlaying}
              />
              <IconButton
                icon="close"
                label="关闭播放条"
                size={14}
                variant="ghost"
                className="h-8 w-8"
                onClick={closePlayer}
              />
            </div>
          </div>
        </div>
      </div>
      <QueueSheet open={queueOpen} onClose={() => setQueueOpen(false)} />
    </>
  )
}
