import { useEffect, useMemo, useState } from 'react'
import type { MusicTrack } from '../../music/types'
import { useNavigate } from 'react-router-dom'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import { NETEASE_BOARDS } from '../../music/online'
import { useNeteasePlaylist } from '../../music/useOnline'
import { FEATURED_PLAYLIST_ID } from '../../music/catalog'
import { formatTime, cx } from '../../lib/utils'
import { isAndroid } from '../../mobile/platform'
import ModeSwitch from '../../components/music/ModeSwitch'
import CoverArt, { PlaylistCover } from '../../components/music/CoverArt'
import Equalizer from '../../components/music/Equalizer'
import { PlaylistCard, RadioCard, TrackCard } from '../../components/music/MusicCards'
import CreatePlaylistDialog from '../../components/music/CreatePlaylistDialog'
import SectionHeader from '../../components/ui/SectionHeader'
import Button from '../../components/ui/Button'
import Icon, { type IconName } from '../../components/ui/Icon'
import IconButton from '../../components/ui/IconButton'
import MusicSlider from '../../components/music/MusicSlider'

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '凌晨好，还醒着吗'
  if (hour < 12) return '上午好，听点什么'
  if (hour < 14) return '中午好，放松一下'
  if (hour < 18) return '下午好，来点声音'
  return '晚上好，今晚听点什么'
}

export default function MusicHomePage(): JSX.Element {
  const nav = useNavigate()
  const init = useMusicStore((state) => state.init)
  const ready = useMusicStore((state) => state.ready)
  const tracks = useMusicStore((state) => state.tracks)
  const playlists = useMusicStore((state) => state.playlists)
  const recents = useMusicStore((state) => state.recents)
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  const playPlaylist = useMusicStore((state) => state.playPlaylist)
  const favorites = useMusicStore((state) => state.favorites)
  const playOnlineQueue = useMusicStore((state) => state.playOnlineQueue)
  const toggleOnlineFavorite = useMusicStore((state) => state.toggleOnlineFavorite)
  const toast = useAppStore((state) => state.toastShow)
  const online = useNeteasePlaylist(NETEASE_BOARDS[0].id)
  const onlinePreview = online.tracks.slice(0, 8)
  const [createOpen, setCreateOpen] = useState(false)

  useEffect(() => {
    init()
  }, [init])

  const songTracks = useMemo(() => tracks.filter((track) => !track.radio), [tracks])
  const radioStations = useMemo(() => tracks.filter((track) => track.radio), [tracks])
  const featured =
    playlists.find((playlist) => playlist.id === FEATURED_PLAYLIST_ID) ??
    playlists.find((playlist) => playlist.builtin) ??
    playlists[0]
  const featuredTracks = useMemo(() => {
    if (!featured) return songTracks.slice(0, 12)
    return featured.trackIds
      .map((id) => tracks.find((track) => track.id === id))
      .filter((track): track is NonNullable<typeof track> => Boolean(track))
  }, [featured, tracks, songTracks])
  const recentTracks = useMemo(
    () =>
      recents
        .map((recent) => tracks.find((track) => track.id === recent.trackId))
        .filter((track): track is NonNullable<typeof track> => Boolean(track))
        .slice(0, 10),
    [recents, tracks]
  )
  const currentTrack = tracks.find((track) => track.id === currentId)
  const continueTrack = currentTrack ?? recentTracks[0]
  const localCount = tracks.filter((track) => track.source === 'local').length

  const openSearch = (): void => { void nav('/music/library?focus=1') }

  const quickCards: Array<{ label: string; value: string; icon: IconName; to: string; tint: string }> = [
    { label: '全部歌曲', value: `${songTracks.length} 首`, icon: 'music-2', to: '/music/library?tab=songs', tint: 'from-rose-500/[0.08] to-transparent' },
    { label: '我的收藏', value: `${favorites.length} 首`, icon: 'heart', to: '/music/favorites', tint: 'from-rose-500/[0.08] to-transparent' },
    { label: '最近播放', value: `${recentTracks.length} 首`, icon: 'clock', to: '/music/recent', tint: 'from-rose-500/[0.08] to-transparent' },
    { label: '我的歌单', value: `${playlists.length} 个`, icon: 'library', to: '/music/library?tab=playlists', tint: 'from-rose-500/[0.08] to-transparent' }
  ]

  return (
    <div className="music-page stream-page" data-accent="rose">
      {/* 顶部：问候 + 模式切换 + 搜索 */}
      <header className="mb-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="stream-kicker flex items-center gap-1.5">
              <span className="live-dot h-1 w-1 bg-accent" />
              LibreTV Music
            </div>
            <h1 className="stream-page-heading mt-1 truncate">
              {isAndroid ? greeting() : '音乐馆'}
            </h1>
            <p className="mt-1 truncate text-[12px] text-text-tertiary">
              {ready
                ? `${songTracks.length} 首音乐 · ${radioStations.length} 个电台 · 本地 ${localCount} 首`
                : '正在整理你的音乐库…'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isAndroid && <ModeSwitch iconsOnly />}
            <IconButton icon="search" label="搜索音乐" variant="soft" onClick={openSearch} />
          </div>
        </div>

        {/* 手机端保留搜索栏；桌面端改为轻量探索胶囊，避免与顶栏搜索重复 */}
        <div className="mt-3.5 flex items-center gap-2">
          {isAndroid ? (
            <button
              type="button"
              onClick={openSearch}
              className="stream-control flex h-9 min-w-0 flex-1 items-center gap-2 border border-border-subtle bg-surface px-3.5 text-left"
            >
              <Icon name="search" size={13} className="text-slate-500" />
              <span className="truncate text-[11.5px] text-slate-500">搜索歌曲、歌手、专辑或本地音乐…</span>
            </button>
          ) : (
            <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
              {[
                { label: '每日精选', to: featured ? `/music/playlist/${featured.id}` : '/music/library?tab=playlists' },
                { label: '在线发现', to: '/music/discover' },
                { label: '电台直播', to: '/music/radio' },
                { label: '本地导入', to: '/music/library' }
              ].map((item, index) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => nav(item.to)}
                  className={cx(
                    'stream-control shrink-0 border px-3 py-1.5 text-[11.5px] transition',
                    index === 0
                      ? 'border-accent/35 bg-accent/[0.14] font-medium text-accent-soft'
                      : 'border-border-subtle bg-surface text-text-tertiary hover:border-border hover:text-text-primary'
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => nav('/music/discover?focus=1')}
            className="stream-control flex h-9 shrink-0 items-center gap-1.5 border border-accent/30 bg-accent/[0.12] px-3.5 text-[11px] font-medium text-accent-soft transition hover:border-accent/45 hover:bg-accent/[0.18]"
          >
            <Icon name="compass" size={12} />
            在线
          </button>
        </div>
      </header>

      {/* Hero：每日精选 */}
      {featured && (
        <section className="stream-panel relative mb-6 overflow-hidden">
          <div className="pointer-events-none absolute inset-y-0 left-0 w-1 bg-accent" />
          <div className="relative grid gap-5 p-5 sm:p-7 lg:grid-cols-[1.15fr_0.85fr] lg:items-center">
            <div className="min-w-0">
              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-[5px] border border-accent/35 bg-accent/[0.12] px-2.5 py-1 text-[9.5px] font-semibold tracking-wide text-accent-soft">
                  <Icon name="sparkles" size={11} />
                  每日精选
                </span>
                <span className="rounded-[5px] border border-border-subtle bg-ink-950/60 px-2.5 py-1 text-[9.5px] text-text-secondary">
                  {featuredTracks.length} 首
                </span>
                <span className="hidden rounded-[5px] border border-border-subtle bg-ink-950/60 px-2.5 py-1 text-[9.5px] text-text-secondary sm:inline">
                  公共示例音源
                </span>
              </div>
              <h2 className="max-w-xl text-headline font-bold leading-tight text-text-primary sm:text-display">
                {featured.name}
              </h2>
              <p className="mt-2 line-clamp-2 max-w-xl text-[12px] leading-relaxed text-text-tertiary">
                {featured.description ?? '把今天交给声音，慢慢进入属于自己的节奏。'}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button
                  size="lg"
                  icon={<Icon name="play" size={15} />}
                  onClick={() => playPlaylist(featured.id)}
                >
                  播放全部
                </Button>
                <Button
                  size="lg"
                  variant="secondary"
                  icon={<Icon name="shuffle" size={14} />}
                  className="border border-border bg-surface-raised text-text-primary hover:bg-surface-overlay"
                  onClick={() => playPlaylist(featured.id, true)}
                >
                  随机播放
                </Button>
                <button
                  type="button"
                  onClick={() => nav(`/music/playlist/${featured.id}`)}
                  className="stream-control flex h-11 items-center gap-1 px-3 text-[11.5px] text-text-secondary transition hover:bg-surface-raised hover:text-text-primary"
                >
                  查看歌单
                  <Icon name="chevron-right" size={13} />
                </button>
              </div>
            </div>

            <div className="relative hidden items-center justify-center lg:flex">
              <div className="absolute left-0 top-1/2 h-[236px] w-[236px] -translate-y-1/2">
                <div
                  className={cx(
                    'relative h-full w-full rounded-full bg-[radial-gradient(circle_at_36%_30%,#42424c,#111_58%,#050505)] shadow-[0_34px_74px_-24px_rgba(0,0,0,0.98)] ring-1 ring-white/10',
                    playing && currentId && featured.trackIds.includes(currentId) && 'vinyl-spin'
                  )}
                >
                  <div className="absolute inset-[5%] rounded-full border border-white/[0.09]" />
                  <div className="absolute inset-[12%] rounded-full border border-white/[0.06]" />
                  <div className="absolute inset-[19%] rounded-full border border-white/[0.04]" />
                  {/* 唱片高光扇区 */}
                  <div className="absolute inset-0 rounded-full bg-[conic-gradient(from_210deg,transparent_0deg,rgba(255,255,255,0.09)_40deg,transparent_90deg,transparent_250deg,rgba(255,255,255,0.05)_300deg,transparent_340deg)]" />
                  <div className="absolute left-1/2 top-1/2 h-[30%] w-[30%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/85 ring-1 ring-white/15" />
                  <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/45" />
                </div>
              </div>
              <div className="relative ml-20">
                <PlaylistCover
                  tracks={featuredTracks}
                  gradient={featured.gradient}
                  rounded="rounded-[8px]"
                  className="h-[218px] w-[218px]"
                />
                <span className="absolute -bottom-3 left-4 rounded-[5px] border border-border-subtle bg-ink-950 px-3 py-1 text-[9px] font-semibold uppercase tracking-[0.16em] text-text-secondary">
                  {featured.builtin ? 'Curated' : 'Your playlist'}
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 继续聆听 */}
      {continueTrack && (
        <ContinueCard
          track={continueTrack}
          isCurrent={Boolean(currentTrack)}
          onOpen={() => nav('/music/now')}
        />
      )}

      {/* 为你精选 */}
      <section className="stream-shelf">
        <SectionHeader
          title="为你精选"
          subtitle="按情绪整理的声音合集"
          icon="sparkles"
          onMore={() => nav('/music/library?tab=playlists')}
        />
        <div className="h-scroll fade-mask">
          {playlists.map((playlist) => (
            <PlaylistCard
              key={playlist.id}
              playlist={playlist}
              tracks={tracks}
              className="music-rail-item w-[160px] shrink-0 transition-shadow duration-panel ease-cinema hover:shadow-elevation-2 sm:w-[180px]"
            />
          ))}
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="music-rail-item flex aspect-square w-[160px] shrink-0 flex-col items-center justify-center gap-2.5 rounded-[8px] border border-dashed border-border bg-surface text-text-tertiary transition hover:border-accent/35 hover:bg-accent/[0.05] hover:text-accent-soft sm:w-[180px]"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-[6px] border border-border-subtle bg-surface-raised">
              <Icon name="plus" size={18} />
            </span>
            <span className="text-[11.5px] font-medium">新建歌单</span>
            <span className="text-[9.5px] text-slate-600">收藏你的专属情绪</span>
          </button>
        </div>
      </section>

      {/* 在线发现 */}
      <section className="stream-shelf">
        <SectionHeader
          title="在线发现"
          subtitle="网易云官方榜单 · 热歌与新歌"
          icon="waveform"
          onMore={() => nav('/music/discover')}
        />
        {onlinePreview.length > 0 && (
          <div className="h-scroll fade-mask">
            {onlinePreview.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                className="music-rail-item w-[130px] shrink-0 transition-shadow duration-panel ease-cinema hover:shadow-elevation-2 sm:w-[144px]"
                onPlay={(item) => playOnlineQueue([item], item.id)}
                onFavorite={(item) => {
                  const added = toggleOnlineFavorite(item)
                  toast(added ? '已收藏到我的音乐' : '已取消收藏', added ? 'success' : 'info')
                }}
                favorite={favorites.includes(track.id)}
              />
            ))}
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => nav('/music/discover?tab=netease')}
            className="flex items-center gap-1.5 rounded-full border border-red-300/35 bg-red-500/[0.14] px-2.5 py-1.5 text-[10px] font-medium text-red-100 transition hover:border-red-300/55 hover:bg-red-500/[0.22]"
          >
            <Icon name="music" size={11} />
            网易云热歌
          </button>
        </div>
      </section>

      {/* 最近播放 */}
      {recentTracks.length > 0 && (
        <section className="stream-shelf">
          <SectionHeader
            title="最近播放"
            subtitle="接着上次的情绪继续"
            icon="clock"
            onMore={() => nav('/music/recent')}
          />
          <div className="h-scroll fade-mask">
            {recentTracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                className="music-rail-item w-[130px] shrink-0 transition-shadow duration-panel ease-cinema hover:shadow-elevation-2 sm:w-[144px]"
                queue={recentTracks.map((item) => item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {/* 电台 */}
      <section className="stream-shelf">
        <SectionHeader
          title="电台"
          subtitle="24 小时不停播 · 公共直播流"
          icon="radio"
          onMore={() => nav('/music/radio')}
        />
        <div className="h-scroll fade-mask">
          {radioStations.slice(0, 8).map((station) => (
            <RadioCard key={station.id} station={station} />
          ))}
        </div>
      </section>

      {/* 我的音乐快捷入口 */}
      <section className="stream-shelf">
        <SectionHeader title="我的音乐" subtitle="歌曲、收藏与歌单" icon="library" onMore={() => nav('/music/library')} />
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {quickCards.map((card) => (
            <button
              key={card.label}
              type="button"
              onClick={() => nav(card.to)}
              className={cx(
                'stream-panel group relative flex min-h-[116px] flex-col overflow-hidden bg-gradient-to-br p-3.5 text-left transition hover:border-accent/35',
                card.tint
              )}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-[6px] bg-accent/[0.11] text-accent-soft">
                <Icon name={card.icon} size={16} />
              </span>
              <p className="mt-3 text-[12.5px] font-semibold text-text-primary">{card.label}</p>
              <p className="mt-0.5 text-[10px] text-text-tertiary">{card.value}</p>
              <Icon
                name="chevron-right"
                size={14}
                className="absolute right-3 top-3 text-white/25 transition group-hover:translate-x-0.5 group-hover:text-white/55"
              />
            </button>
          ))}
        </div>
      </section>

      <p className="pb-3 pt-1 text-center text-[10px] leading-relaxed text-slate-600">
        网易云官方榜单与公开试听由接口提供；电台由各电台提供直播流；本地音乐仅存储在你的设备上
      </p>

      <CreatePlaylistDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(playlist) => nav(`/music/playlist/${playlist.id}`)}
      />
    </div>
  )
}

/** 继续聆听卡片：单独订阅进度，避免整页按 timeupdate 重渲染 */
function ContinueCard({
  track,
  isCurrent,
  onOpen
}: {
  track: MusicTrack
  isCurrent: boolean
  onOpen: () => void
}): JSX.Element {
  const playing = useMusicStore((state) => state.playing)
  const position = useMusicStore((state) => state.position)
  const duration = useMusicStore((state) => state.duration)
  const seek = useMusicStore((state) => state.seek)
  const toggle = useMusicStore((state) => state.toggle)
  const playTrack = useMusicStore((state) => state.playTrack)
  const showProgress = isCurrent && duration > 0

  return (
    <section className="mb-6">
      <div className="stream-panel relative flex items-center gap-3.5 overflow-hidden p-3.5">
        <div className="pointer-events-none absolute inset-y-0 left-0 w-1 bg-accent" />
        <button
          type="button"
          onClick={() => (isCurrent ? onOpen() : playTrack(track.id))}
          className="relative h-14 w-14 shrink-0 overflow-hidden rounded-[6px] ring-1 ring-white/10"
        >
          <CoverArt track={track} label={false} className="h-full w-full" rounded="rounded-[6px]" />
          <span className="absolute inset-0 flex items-center justify-center bg-black/35">
            {isCurrent && playing ? (
              <Equalizer playing bars={3} className="h-3.5 text-white" />
            ) : (
              <Icon name="play" size={16} className="ml-0.5 text-white" />
            )}
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[9px] font-semibold uppercase tracking-[0.2em] text-accent-soft">
              {isCurrent ? '正在播放' : '继续聆听'}
            </span>
            {isCurrent && playing && <Equalizer playing bars={3} className="h-2.5 text-accent-soft"/>}
          </div>
              <p className="mt-0.5 truncate text-title font-semibold text-white">{track.title}</p>
          <p className="truncate text-[10.5px] text-slate-400">
            {track.artist}
            {showProgress ? ` · ${formatTime(position)} / ${formatTime(duration)}` : ''}
          </p>
          {showProgress && (
            <div className="mt-1.5 flex items-center gap-2">
              <MusicSlider value={position} max={duration} onChange={seek} className="flex-1" />
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            icon={isCurrent && playing ? 'pause' : 'play'}
            label={isCurrent && playing ? '暂停' : '播放'}
            variant="soft"
            onClick={() => (isCurrent ? toggle() : playTrack(track.id))}
          />
          {isCurrent && (
            <IconButton icon="maximize" label="打开全屏播放器" variant="ghost" onClick={onOpen} />
          )}
        </div>
      </div>
    </section>
  )
}
