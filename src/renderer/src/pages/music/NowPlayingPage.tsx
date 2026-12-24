import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMusicStore } from '../../state/music'
import { activeLyricIndex, isSyncedLyrics, parseLrc } from '../../music/lyrics'
import { providerLabel } from '../../music/online'
import { paletteFor } from '../../music/catalog'
import { canDownloadTrack } from '../../music/download'
import { useAssetUrl } from '../../music/useAssetUrl'
import { useAppStore } from '../../state/app'
import { formatTime, cx } from '../../lib/utils'
import CoverArt from '../../components/music/CoverArt'
import Equalizer, { BufferingBars } from '../../components/music/Equalizer'
import MusicSlider from '../../components/music/MusicSlider'
import MusicSourceBadge from '../../components/music/MusicSourceBadge'
import QueueSheet from '../../components/music/QueueSheet'
import TrackMenu from '../../components/music/TrackMenu'
import EmptyState from '../../components/EmptyState'
import { registerAndroidBackHandler } from '../../mobile/backHandler'
import { isAndroid } from '../../mobile/platform'
import { getTvNavigationEnabled } from '../../lib/tvMode'
import Button from '../../components/ui/Button'
import Icon from '../../components/ui/Icon'
import IconButton from '../../components/ui/IconButton'

const RATES = [1, 1.25, 1.5, 2, 0.75]

const SOURCE_LABEL: Record<string, string> = {
  local: '本地音乐',
  demo: '公共示例音源',
  url: '网络音频',
  radio: 'LIVE 电台',
  online: '在线音乐'
}

export default function NowPlayingPage(): JSX.Element {
  const nav = useNavigate()
  const init = useMusicStore((state) => state.init)
  const tracks = useMusicStore((state) => state.tracks)
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  const buffering = useMusicStore((state) => state.buffering)
  const position = useMusicStore((state) => state.position)
  const duration = useMusicStore((state) => state.duration)
  const volume = useMusicStore((state) => state.volume)
  const muted = useMusicStore((state) => state.muted)
  const rate = useMusicStore((state) => state.rate)
  const repeat = useMusicStore((state) => state.repeat)
  const shuffle = useMusicStore((state) => state.shuffle)
  const favorites = useMusicStore((state) => state.favorites)
  const error = useMusicStore((state) => state.error)
  const toggle = useMusicStore((state) => state.toggle)
  const next = useMusicStore((state) => state.next)
  const prev = useMusicStore((state) => state.prev)
  const seek = useMusicStore((state) => state.seek)
  const setVolume = useMusicStore((state) => state.setVolume)
  const toggleMute = useMusicStore((state) => state.toggleMute)
  const setRate = useMusicStore((state) => state.setRate)
  const cycleRepeat = useMusicStore((state) => state.cycleRepeat)
  const toggleShuffle = useMusicStore((state) => state.toggleShuffle)
  const toggleFavorite = useMusicStore((state) => state.toggleFavorite)
  const downloadTrack = useMusicStore((state) => state.downloadTrack)
  const downloadingId = useMusicStore((state) => state.downloadingId)
  const downloadProgress = useMusicStore((state) => state.downloadProgress)
  const toast = useAppStore((state) => state.toastShow)

  const [queueOpen, setQueueOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const lyricsRef = useRef<HTMLDivElement>(null)
  const lineRefs = useRef<Array<HTMLParagraphElement | null>>([])

  const track = tracks.find((item) => item.id === currentId)
  const localCover = useAssetUrl(track?.coverKey)
  const lyrics = useMemo(() => parseLrc(track?.lyrics), [track?.lyrics])
  const synced = isSyncedLyrics(lyrics)
  // 仅 position/lyrics 变化时重算；音量/队列/下载进度等无关重渲染不扫歌词
  const active = useMemo(
    () => (synced ? activeLyricIndex(lyrics, position) : -1),
    [synced, lyrics, position]
  )
  const favorite = track ? favorites.includes(track.id) : false
  const palette = paletteFor(track?.id ?? 'libretv', track?.gradient)
  const coverUrl = track?.cover ?? localCover
  const live = Boolean(track?.radio)
  const sourceLabel = SOURCE_LABEL[track?.source ?? ''] ?? '音乐'
  const onlineProvider = providerLabel(track)
  const albumLabel =
    track && !track.radio && track.album && track.album !== sourceLabel ? track.album : undefined
  const subtitle = [sourceLabel, onlineProvider, albumLabel].filter(Boolean).join(' · ')

  useEffect(() => {
    init()
  }, [init])

  useEffect(() => {
    const container = lyricsRef.current
    const line = active >= 0 ? lineRefs.current[active] : null
    if (!container || !line) return
    container.scrollTo({
      top: line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2,
      behavior: 'smooth'
    })
  }, [active])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      if (event.code === 'Space') {
        if ((target as HTMLElement | null)?.closest('button')) return
        event.preventDefault()
        toggle()
      } else if (event.key === 'ArrowRight' && !live) {
        event.preventDefault()
        seek(position + 5)
      } else if (event.key === 'ArrowLeft' && !live) {
        event.preventDefault()
        seek(Math.max(0, position - 5))
      } else if (event.key === 'Escape' && !queueOpen && !menuOpen) {
        nav(-1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle, seek, position, live, nav, queueOpen, menuOpen])

  // Android 实体返回键没有 Escape 事件，必须走原生返回栈；
  // 与 Escape 同语义：先关队列/菜单浮层，其次退回上一页。
  useEffect(() => {
    if (!isAndroid) return
    return registerAndroidBackHandler(() => {
      if (queueOpen) {
        setQueueOpen(false)
        return true
      }
      if (menuOpen) {
        setMenuOpen(false)
        return true
      }
      nav(-1)
      return true
    })
  }, [queueOpen, menuOpen, nav])

  if (!track) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon="music"
          text="还没有正在播放的音乐"
          detail="去音乐馆挑一首，或导入自己的本地音乐。"
          action={
            <Button size="sm" icon={<Icon name="music" size={13} />} onClick={() => nav('/music')}>
              去音乐馆
            </Button>
          }
        />
      </div>
    )
  }

  const rateLabel = `${rate.toFixed(rate % 1 === 0 ? 0 : 2).replace(/0$/, '')}x`

  const cycleRate = (): void => {
    const index = RATES.indexOf(rate)
    setRate(RATES[(index + 1) % RATES.length])
  }

  return (
    <div className="music-now-page music-now-studio relative flex h-full min-h-0 flex-col overflow-hidden bg-ink-1000" data-accent="rose">
      {/* 背景：封面模糊 + 渐变极光 */}
      <div className="pointer-events-none absolute inset-0">
        <div
          className="absolute inset-0 opacity-60"
          style={{
            backgroundImage: `linear-gradient(135deg, ${palette.from} 0%, ${palette.via} 45%, ${palette.to} 100%)`
          }}
        />
        {coverUrl && (
          <img
            src={coverUrl}
            alt=""
            aria-hidden
            referrerPolicy="no-referrer"
            className="absolute inset-0 h-full w-full scale-125 object-cover opacity-35 blur-[95px]"
          />
        )}
        <div className="absolute inset-0" style={{ backgroundImage: 'linear-gradient(135deg, rgba(6,14,26,0.78) 0%, rgba(8,15,28,0.86) 50%, rgba(10,12,24,0.92) 100%)' }} />
        <div className="music-aurora absolute -left-32 top-[-18%] h-[420px] w-[420px] rounded-full bg-accent/25 blur-[120px]" />
        <div className="music-aurora music-aurora-slow absolute -right-24 bottom-[-12%] h-[380px] w-[380px] rounded-full bg-fuchsia-500/20 blur-[130px]" />
        <div className="music-grain absolute inset-0 opacity-[0.08]" />
      </div>

      <header className="now-header relative z-10 flex shrink-0 items-center gap-3 px-4 py-3 sm:px-6">
        <IconButton
          icon="chevron-down"
          label="收起播放器"
          variant="soft"
          className="bg-black/30 backdrop-blur-xl"
          onClick={() => nav(-1)}
        />
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-accent-soft">Now Playing</p>
          <p className="truncate text-[11px] text-slate-300/80">{subtitle}</p>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <IconButton
            icon={favorite ? 'heart-filled' : 'heart'}
            label={favorite ? '取消收藏' : '收藏'}
            variant="ghost"
            className={cx(favorite && 'text-rose-400')}
            onClick={() => toggleFavorite(track.id)}
          />
          {canDownloadTrack(track).ok && (
            <IconButton
              icon="download"
              label={
                downloadingId === track.id
                  ? `下载中 ${Math.round(downloadProgress * 100)}%`
                  : '下载到本地'
              }
              variant="ghost"
              className={cx(downloadingId === track.id && 'text-sky-300')}
              disabled={Boolean(downloadingId)}
              onClick={() => {
                void downloadTrack(track.id)
                  .then((result) => {
                    toast(
                      result.duplicate
                        ? '这首歌已经在本地音乐库中'
                        : '已下载到本地音乐库，可离线播放',
                      'success'
                    )
                  })
                  .catch((error: unknown) => {
                    toast(error instanceof Error ? error.message : '下载失败', 'error')
                  })
              }}
            />
          )}
          <IconButton icon="more" label="更多操作" variant="ghost" onClick={() => setMenuOpen(true)} />
          <IconButton
            icon="queue"
            label="播放队列"
            variant="soft"
            className="bg-black/30 backdrop-blur-xl"
            onClick={() => setQueueOpen(true)}
          />
        </div>
      </header>

      <div className="relative z-10 min-h-0 flex-1 overflow-y-auto px-4 pb-3 sm:px-6 lg:overflow-hidden lg:px-12">
        <div className="now-content-grid mx-auto flex h-full max-w-6xl flex-col gap-6 lg:grid lg:grid-cols-[minmax(310px,430px)_1fr] lg:items-center lg:gap-14">
          {/* 封面 + 曲目信息 */}
          <div className="now-hero flex shrink-0 flex-col items-center gap-5 pt-1 lg:items-start lg:pt-0">
            <div className="relative">
              <div
                className={cx(
                  'now-vinyl absolute -right-12 top-[8%] hidden h-[84%] w-[84%] rounded-full bg-[radial-gradient(circle_at_35%_28%,#42424d,#111_58%,#050505)] shadow-[0_34px_84px_-20px_rgba(0,0,0,0.95)] ring-1 ring-white/15 sm:block',
                  playing && 'vinyl-spin'
                )}
              >
                <div className="absolute inset-[5%] rounded-full border border-white/[0.1]" />
                <div className="absolute inset-[11%] rounded-full border border-white/[0.07]" />
                <div className="absolute inset-[18%] rounded-full border border-white/[0.04]" />
                <div className="absolute inset-0 rounded-full bg-[conic-gradient(from_210deg,transparent_0deg,rgba(255,255,255,0.1)_40deg,transparent_90deg,transparent_250deg,rgba(255,255,255,0.06)_300deg,transparent_340deg)]" />
                <div className="now-disc-label absolute left-1/2 top-1/2 h-[34%] w-[34%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-900/90 ring-1 ring-white/15" />
                <span className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/50" />
              </div>
              <CoverArt
                track={track}
                className="now-cover relative h-[228px] w-[228px] shadow-[0_36px_80px_-24px_rgba(0,0,0,0.96)] sm:h-[300px] sm:w-[300px] lg:h-[372px] lg:w-[372px]"
                rounded="rounded-[28px]"
              />
            </div>

            <div className="now-info w-full max-w-[420px] text-center lg:text-left">
              <div className="now-badges flex flex-wrap items-center justify-center gap-2 lg:justify-start">
                <span className="rounded-full border border-white/15 bg-black/30 px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-200 backdrop-blur-xl">
                  {SOURCE_LABEL[track.source] ?? '音乐'}
                </span>
                <MusicSourceBadge provider={track.provider} quality={track.quality} showSource={false} showQuality size="sm" />
                {track.preview && (
                  <span className="rounded-full border border-amber-300/35 bg-amber-400/10 px-2.5 py-1 text-[9px] font-semibold tracking-wide text-amber-200">
                    30 秒试听
                  </span>
                )}
                {track.provider === 'audius' && (
                  <span className="rounded-full border border-fuchsia-300/30 bg-fuchsia-500/10 px-2.5 py-1 text-[9px] font-semibold tracking-wide text-fuchsia-200">
                    AUDIUS
                  </span>
                )}
                {track.license && (
                  <span className="max-w-[220px] truncate rounded-full border border-emerald-300/30 bg-emerald-500/10 px-2.5 py-1 text-[9px] font-semibold tracking-wide text-emerald-200">
                    {track.license}
                  </span>
                )}
                {live && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-1 text-[9px] font-semibold tracking-wide text-emerald-300">
                    <span className="live-dot" />
                    LIVE
                  </span>
                )}
                <button
                  type="button"
                  onClick={cycleRate}
                  className="rounded-full border border-white/15 bg-black/30 px-2.5 py-1 text-[9px] font-semibold text-slate-200 backdrop-blur-xl transition hover:border-accent/35 hover:text-white"
                  title="播放速度"
                >
                  {rateLabel}
                </button>
              </div>
              <h1 className="mt-3 text-headline font-bold leading-tight tracking-tight text-white sm:text-display">
                {track.title}
              </h1>
              <p className="mt-1.5 text-[13px] text-slate-300/80">
                {track.artist}
                {track.album ? ` · ${track.album}` : ''}
              </p>
              {track.description && !live && (
                <p className="mt-2 line-clamp-2 text-[11.5px] leading-relaxed text-slate-400">{track.description}</p>
              )}
              {live && (
                <div className="mt-3 flex flex-wrap justify-center gap-1.5 lg:justify-start">
                  {track.tags?.map((tag) => (
                    <span key={tag} className="rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1 text-[9.5px] text-slate-300">
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 歌词 / 电台信息 */}
          <div className="now-lyrics relative flex min-h-[240px] flex-col overflow-hidden rounded-[28px] border border-white/[0.09] bg-black/25 p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-2xl sm:p-6 lg:h-[560px] lg:min-h-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-accent/15 text-accent-soft">
                  <Icon name="mic" size={13} />
                </span>
                <span className="text-[11.5px] font-semibold tracking-wide text-slate-200">
                  {live ? '正在直播' : '歌词'}
                </span>
              </div>
              {synced && (
                <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[9.5px] text-slate-400">
                  逐句滚动
                </span>
              )}
            </div>

            {live ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-2 text-center">
                <Equalizer playing={playing} bars={7} className="h-16 text-accent-soft/80" />
                <p className="text-[14px] font-semibold text-white">{track.title}</p>
                <p className="max-w-md text-[12px] leading-relaxed text-slate-400">
                  {track.description ?? '正在接收直播流，声音会随着电台节目继续。'}
                </p>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/[0.1] px-3 py-1 text-[9.5px] text-emerald-300">
                  <span className="live-dot" />
                  直播流 · 无法拖动进度
                </span>
              </div>
            ) : lyrics.length > 0 ? (
              <div
                ref={lyricsRef}
                className="no-scrollbar relative min-h-0 flex-1 overflow-y-auto pb-[38%] pt-[24%] [mask-image:linear-gradient(to_bottom,transparent,black_12%,black_88%,transparent)]"
              >
                {lyrics.map((line, index) => {
                  const isActive = synced && index === active
                  return (
                    <p
                      key={`${line.time}-${index}`}
                      ref={(node) => {
                        lineRefs.current[index] = node
                      }}
                      onClick={() => {
                        if (synced && line.time >= 0) seek(line.time)
                      }}
                      title={synced && line.time >= 0 ? `跳转到 ${formatTime(line.time)}` : undefined}
                      className={cx(
                        'px-1 py-2 text-center text-[14px] leading-relaxed transition-all duration-300 lg:text-left lg:text-[15px]',
                        synced && line.time >= 0 && 'now-lyric-interactive',
                        isActive
                          ? 'scale-[1.03] text-[19px] font-bold text-white drop-shadow-[0_0_20px_rgba(99,179,255,0.5)] lg:text-[21px]'
                          : synced
                            ? 'text-slate-500/80 hover:text-slate-300'
                            : 'text-slate-400'
                      )}
                    >
                      {line.text}
                    </p>
                  )
                })}
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-2 text-center">
                <Equalizer playing={playing} bars={5} className="h-12 text-accent-soft/75" />
                <p className="text-[15.5px] font-semibold text-white">
                  {track.preview ? '30 秒试听片段' : track.source === 'online' ? '在线音乐' : '纯音乐 · 请享受此刻'}
                </p>
                <p className="max-w-sm text-[11.5px] leading-relaxed text-slate-400">
                  {track.preview
                    ? '这是 Apple 提供的官方试听片段，完整歌曲请在 Apple Music 收听。'
                    : track.source === 'online'
                      ? '在线曲目暂未提供歌词，先把注意力交给声音。'
                      : track.description ??
                        '这首歌没有内嵌歌词。导入本地音乐时，会自动读取 ID3 中的歌词与封面。'}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 底部控制区 */}
      <div className="now-controls relative z-10 shrink-0 border-t border-white/[0.08] bg-black/35 px-4 pb-4 pt-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl sm:px-6 lg:px-12">
        <div className="mx-auto max-w-4xl">
          {error && (
            <div className="mb-2 flex flex-col items-center gap-1.5">
              <div className="flex items-center justify-center gap-1.5 text-[10.5px] text-rose-300">
                <Icon name="alert" size={12} />
                <span className="text-center">{error}</span>
              </div>
              {track.provider === 'netease' && (
                <button
                  type="button"
                  onClick={() => nav(`/music/discover?tab=netease&q=${encodeURIComponent(track.title)}&focus=1`)}
                  className="rounded-full border border-red-400/30 bg-red-500/[0.12] px-3 py-1 text-[10px] font-medium text-red-200 transition hover:bg-red-500/[0.2]"
                >
                  回到网易云搜索「{track.title}」
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-2.5">
            <span className="w-10 shrink-0 text-right font-mono text-[10px] tabular-nums text-slate-400">
              {live ? 'LIVE' : formatTime(position)}
            </span>
            <MusicSlider
              value={position}
              max={live ? 0 : duration}
              onChange={seek}
              disabled={live || duration <= 0}
              className="flex-1"
            />
            <span className="w-10 shrink-0 font-mono text-[10px] tabular-nums text-slate-400">
              {live ? '∞' : formatTime(duration)}
            </span>
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-0.5">
              <IconButton
                icon="shuffle"
                label="随机播放"
                size={16}
                variant="ghost"
                active={shuffle}
                onClick={toggleShuffle}
              />
              <IconButton
                icon={favorite ? 'heart-filled' : 'heart'}
                label={favorite ? '取消收藏' : '收藏'}
                size={16}
                variant="ghost"
                className={cx(favorite && 'text-rose-400')}
                onClick={() => toggleFavorite(track.id)}
              />
            </div>

            <div className="flex items-center gap-2.5 sm:gap-4">
              <IconButton icon="skip-prev" label="上一首" size={22} variant="soft" className="bg-white/[0.07]" onClick={prev} />
              <button
                type="button"
                onClick={toggle}
                {...(getTvNavigationEnabled() ? { 'data-tv-autofocus': 'true' } : {})}
                aria-label={playing ? '暂停' : '播放'}
                className="now-play relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-white text-ink-950 shadow-elevation-2 ring-2 ring-accent/35 transition hover:scale-[1.04] active:scale-95"
              >
                {buffering ? (
                  <BufferingBars bars={4} className="h-5 text-ink-950" />
                ) : (
                  <Icon name={playing ? 'pause' : 'play'} size={22} className={playing ? '' : 'ml-1'} />
                )}
                {playing && !live && (
                  <span className="pointer-events-none absolute -inset-1.5 rounded-full border border-white/20" />
                )}
              </button>
              <IconButton icon="skip-next" label="下一首" size={22} variant="soft" className="bg-white/[0.07]" onClick={() => next()} />
            </div>

            <div className="flex min-w-0 items-center justify-end gap-0.5">
              <IconButton
                icon={repeat === 'one' ? 'repeat-one' : 'repeat'}
                label={repeat === 'off' ? '循环关闭' : repeat === 'one' ? '单曲循环' : '列表循环'}
                size={16}
                variant="ghost"
                active={repeat !== 'off'}
                onClick={cycleRepeat}
              />
              <IconButton
                icon={muted || volume === 0 ? 'volume-mute' : 'volume'}
                label={muted ? '取消静音' : '静音'}
                size={16}
                variant="ghost"
                className="hidden sm:inline-flex"
                onClick={toggleMute}
              />
              <div className="hidden w-24 items-center md:flex">
                <MusicSlider
                  value={muted ? 0 : volume}
                  max={1}
                  onChange={setVolume}
                  ariaLabel="音量"
                  className="w-full"
                />
              </div>
              <IconButton icon="queue" label="播放队列" size={16} variant="ghost" onClick={() => setQueueOpen(true)} />
            </div>
          </div>
        </div>
      </div>

      <QueueSheet open={queueOpen} onClose={() => setQueueOpen(false)} />
      <TrackMenu track={track} open={menuOpen} onClose={() => setMenuOpen(false)} />
    </div>
  )
}
