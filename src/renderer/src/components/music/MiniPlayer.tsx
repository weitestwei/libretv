import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMusicStore } from '../../state/music'
import { cx, formatTime } from '../../lib/utils'
import CoverArt from './CoverArt'
import Equalizer, { BufferingBars } from './Equalizer'
import MusicSlider from './MusicSlider'
import QueueSheet from './QueueSheet'
import { activeLyricIndex, isSyncedLyrics, parseLrc } from '../../music/lyrics'
import { canDownloadTrack } from '../../music/download'
import { useAppStore } from '../../state/app'
import MusicSourceBadge from './MusicSourceBadge'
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

/** 底部歌词跑马灯：独立订阅 position 与当前曲歌词，只在当前行变化时更新文字 */
function MiniLyricLine({ trackId, fallback }: { trackId: string; fallback: string }): JSX.Element {
  const position = useMusicStore((state) => state.position)
  const lyrics = useMusicStore((state) => state.tracks.find((item) => item.id === trackId)?.lyrics)
  const lines = useMemo(() => parseLrc(lyrics), [lyrics])
  const active = isSyncedLyrics(lines) ? activeLyricIndex(lines, position) : -1
  const text = active >= 0 && lines[active]?.text ? lines[active].text : fallback
  return (
    <span className={active >= 0 ? 'mini-lyric-ticker block truncate' : 'block truncate'}>
      {text}
    </span>
  )
}

function MiniDownloadButton({ trackId }: { trackId: string }): JSX.Element | null {
  const track = useMusicStore((state) => state.tracks.find((item) => item.id === trackId))
  const addOnlineTracks = useMusicStore((state) => state.addOnlineTracks)
  const downloadTrack = useMusicStore((state) => state.downloadTrack)
  const downloadingId = useMusicStore((state) => state.downloadingId)
  const toast = useAppStore((state) => state.toastShow)
  if (!track || !canDownloadTrack(track).ok) return null
  return (
    <IconButton
      icon="download"
      label="下载到本地"
      size={15}
      variant="ghost"
      disabled={Boolean(downloadingId)}
      className="hidden h-8 w-8 text-sky-300/90 sm:inline-flex"
      onClick={() => {
        addOnlineTracks([track])
        void downloadTrack(track.id)
          .then((r) => toast(r.duplicate ? '这首已经在本地音乐库中' : '已下载到本地音乐库', 'success'))
          .catch((e: unknown) => toast(e instanceof Error ? e.message : '下载失败', 'error'))
      }}
    />
  )
}

/** 桌面条进度区：独立订阅 position/duration/seek，父组件不再随 position 重渲染 */
function MiniProgressControls({ live }: { live: boolean }): JSX.Element {
  const position = useMusicStore((state) => state.position)
  const duration = useMusicStore((state) => state.duration)
  const seek = useMusicStore((state) => state.seek)
  return (
    <div className="flex w-full min-w-0 max-w-[560px] items-center gap-2.5">
      <span className="w-9 shrink-0 text-right font-mono text-[12px] tabular-nums text-slate-500">
        {live ? 'LIVE' : formatTime(position)}
      </span>
      <MusicSlider
        value={position}
        max={live ? 0 : duration}
        onChange={seek}
        disabled={live || duration <= 0}
        className="min-w-0 flex-1"
      />
      <span className="w-9 shrink-0 font-mono text-[12px] tabular-nums text-slate-500">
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
        'flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-ink-950 shadow-[0_8px_22px_-6px_rgba(255,255,255,0.45)] transition hover:scale-105 active:scale-95'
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
        <div className="shrink-0 border-t border-border-subtle bg-canvas px-2 pb-1.5 pt-1">
          <div className="tv-mini-player music-player-studio relative" data-accent="rose">
            <div className="absolute inset-x-0 top-0 h-[2px] bg-white/[0.08]">
              <MiniProgressBar live={live} />
            </div>
            <div className="flex items-center gap-1.5 px-1 py-0.5">
              <button
                type="button"
                onClick={openNowPlaying}
                aria-label={`打开正在播放：${track.title}`}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <div className="relative h-9 w-9 shrink-0">
                  <CoverArt track={track} label={false} rounded="rounded-md" className="h-full w-full" />
                  {live && (
                    <span className="absolute -right-1 -top-1 flex h-5 items-center gap-0.5 rounded-full border border-emerald-400/40 bg-ink-950 px-1 text-[12px] font-medium text-emerald-300">
                      <span className="live-dot h-1 w-1" />
                      LIVE
                    </span>
                  )}
                </div>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-text-primary">{track.title}</span>
                    {track.preview && (
                      <span className="shrink-0 rounded bg-amber-400/10 px-1.5 py-0.5 text-[12px] text-amber-300">
                        试听
                      </span>
                    )}
                    {playing && !live && <Equalizer playing bars={3} className="h-2.5 text-accent-soft" />}
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] text-text-tertiary">
                    {live ? track.artist : <MiniLyricLine trackId={track.id} fallback={track.artist} />}
                    <MiniTimeText live={live} />
                  </span>
                </span>
              </button>
              {playButton(44)}
              <IconButton
                icon="skip-next"
                label="下一首"
                size={16}
                variant="ghost"
                className="h-11 w-11"
                onClick={() => next()}
              />
              <IconButton
                icon="queue"
                label="播放队列"
                size={16}
                variant="ghost"
                className="h-11 w-11"
                onClick={() => setQueueOpen(true)}
              />
              <IconButton
                icon="close"
                label="关闭播放条"
                size={14}
                variant="ghost"
                className="h-11 w-11"
                onClick={closePlayer}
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
      <div className="shrink-0 px-0 pb-0 pt-0">
        <div className="tv-mini-player player-dock music-player-studio relative overflow-hidden rounded-none border-x-0 border-b-0" data-accent="rose">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/35 to-transparent" />
          <div className="flex items-center gap-3 overflow-hidden px-3.5 py-2">
            {/* 曲目信息 */}
            <button
              type="button"
              onClick={openNowPlaying}
              aria-label={`打开正在播放：${track.title}`}
              className="group flex min-w-0 max-w-[58%] flex-1 cursor-pointer items-center gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 lg:w-[27%]"
            >
              <div className="relative h-11 w-11 shrink-0">
                <CoverArt track={track} label={false} rounded="rounded-md" className="h-full w-full transition group-hover:scale-[1.04]" />
                <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-black/45 opacity-0 transition group-hover:opacity-100">
                  <Icon name="maximize" size={14} className="text-white" />
                </span>
                {live && (
                  <span className="absolute -right-1.5 -top-1.5 rounded-full border border-emerald-400/40 bg-ink-950 px-1.5 py-0.5 text-[12px] font-medium text-emerald-300">
                    LIVE
                  </span>
                )}
              </div>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-semibold text-slate-100 transition group-hover:text-accent-soft">
                    {track.title}
                  </span>
                  {track.preview && (
                    <span className="shrink-0 rounded-md border border-amber-400/20 bg-amber-400/10 px-1.5 py-0.5 text-[12px] font-medium text-amber-300">
                      试听
                    </span>
                  )}
                  {playing && !live && <Equalizer playing bars={3} className="h-2.5 text-accent-soft" />}
                </span>
                <span className="mt-0.5 flex items-center gap-2 text-[12px] text-slate-400">
                  <span className="min-w-0 flex-1">
                    {live ? `${track.artist}${track.album ? ` · ${track.album}` : ''}` : <MiniLyricLine trackId={track.id} fallback={`${track.artist}${track.album ? ` · ${track.album}` : ''}`} />}
                  </span>
                  <MusicSourceBadge provider={track.provider} quality={track.quality} showSource={false} />
                </span>
              </span>
            </button>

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
              <MiniDownloadButton trackId={track.id} />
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
