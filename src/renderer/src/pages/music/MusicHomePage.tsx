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
  const openOnlineSearch = (): void => { void nav('/music/discover?focus=1') }

  const quickCards: Array<{ label: string; value: string; icon: IconName; to: string }> = [
    { label: '全部歌曲', value: `${songTracks.length} 首`, icon: 'music-2', to: '/music/library?tab=songs' },
    { label: '我的收藏', value: `${favorites.length} 首`, icon: 'heart', to: '/music/favorites' },
    { label: '最近播放', value: `${recentTracks.length} 首`, icon: 'clock', to: '/music/recent' },
    { label: '我的歌单', value: `${playlists.length} 个`, icon: 'library', to: '/music/library?tab=playlists' }
  ]

  return (
    <div className="music-page stream-page" data-accent="rose">
      <header className="mb-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-accent-soft">
              <span className="live-dot h-1.5 w-1.5" />
              音乐
            </div>
            <h1 className="mt-1 truncate text-[24px] font-semibold tracking-tight text-white sm:text-[28px]">
              {isAndroid ? greeting() : '音乐馆'}
            </h1>
            <p className="mt-1 truncate text-[12px] text-text-tertiary">
              {ready
                ? `${songTracks.length} 首歌曲 · ${radioStations.length} 个电台 · 本地 ${localCount} 首`
                : '正在整理音乐库…'}
            </p>
          </div>
          {isAndroid && <ModeSwitch iconsOnly />}
        </div>

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={openSearch}
            className="stream-control flex h-11 min-w-0 flex-1 items-center gap-2.5 border border-border-subtle bg-surface px-3.5 text-left transition hover:border-border hover:bg-surface-raised"
          >
            <Icon name="search" size={15} className="text-text-secondary" />
            <span className="truncate text-[13px] text-text-secondary">搜索我的音乐</span>
          </button>
          <button
            type="button"
            onClick={openOnlineSearch}
            className="stream-control flex h-11 shrink-0 items-center gap-2 border border-accent/30 bg-accent/[0.12] px-3.5 text-[13px] font-medium text-accent-soft transition hover:border-accent/45 hover:bg-accent/[0.18]"
          >
            <Icon name="compass" size={14} />
            在线搜索
          </button>
        </div>
      </header>

      {featured && (
        <section className="stream-panel mb-5 overflow-hidden">
          <div className="grid gap-4 p-4 sm:grid-cols-[minmax(0,1fr)_144px] sm:items-center sm:p-5">
            <div className="min-w-0">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-accent/30 bg-accent/[0.1] px-2.5 text-[12px] font-medium text-accent-soft">
                  <Icon name="sparkles" size={13} />
                  精选歌单
                </span>
                <span className="rounded-md border border-border-subtle bg-surface px-2.5 py-1 text-[12px] text-text-secondary">
                  {featuredTracks.length} 首
                </span>
              </div>
              <h2 className="max-w-xl text-[21px] font-semibold leading-tight text-text-primary sm:text-[24px]">
                {featured.name}
              </h2>
              {featured.description && (
                <p className="mt-1.5 line-clamp-2 max-w-xl text-[13px] leading-relaxed text-text-tertiary">
                  {featured.description}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  size="md"
                  icon={<Icon name="play" size={15} />}
                  onClick={() => playPlaylist(featured.id)}
                >
                  播放全部
                </Button>
                <Button
                  size="md"
                  variant="secondary"
                  icon={<Icon name="shuffle" size={14} />}
                  onClick={() => playPlaylist(featured.id, true)}
                >
                  随机播放
                </Button>
                <button
                  type="button"
                  onClick={() => nav(`/music/playlist/${featured.id}`)}
                  className="stream-control flex min-h-11 items-center gap-1 px-3 text-[13px] text-text-secondary transition hover:bg-surface-raised hover:text-text-primary"
                >
                  查看歌单
                  <Icon name="chevron-right" size={14} />
                </button>
              </div>
            </div>

            <div className="hidden justify-self-end sm:block">
              <PlaylistCover
                tracks={featuredTracks}
                gradient={featured.gradient}
                rounded="rounded-md"
                className="h-32 w-32"
              />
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
          title="歌单"
          subtitle={`${playlists.length} 个歌单`}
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
            <span className="text-[13px] font-medium">新建歌单</span>
            <span className="text-[12px] text-text-tertiary">将歌曲加入歌单</span>
          </button>
        </div>
      </section>

      {/* 在线发现 */}
      <section className="stream-shelf">
        <SectionHeader
          title="在线发现"
          subtitle="网易云榜单曲目"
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
            className="flex items-center gap-1.5 rounded-md border border-border-subtle bg-surface px-3 py-2 text-[12px] font-medium text-text-secondary transition hover:border-accent/40 hover:bg-surface-raised hover:text-accent-soft"
          >
            <Icon name="music" size={11} />
            网易云榜单
          </button>
        </div>
      </section>

      {/* 最近播放 */}
      {recentTracks.length > 0 && (
        <section className="stream-shelf">
          <SectionHeader
            title="最近播放"
            subtitle="最近播放记录"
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
          subtitle="电台频道"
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
              className="stream-panel group relative flex min-h-[100px] flex-col overflow-hidden p-3.5 text-left transition hover:border-accent/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-[6px] bg-accent/[0.11] text-accent-soft">
                <Icon name={card.icon} size={16} />
              </span>
              <p className="mt-3 text-[13px] font-semibold text-text-primary">{card.label}</p>
              <p className="mt-0.5 text-[12px] text-text-tertiary">{card.value}</p>
              <Icon name="chevron-right" size={15} className="absolute right-3 top-3 text-white/25 transition group-hover:translate-x-0.5 group-hover:text-white/55" />
            </button>
          ))}
        </div>
      </section>

      <p className="pb-3 pt-1 text-center text-[12px] leading-relaxed text-text-tertiary">
        在线曲目来自当前榜单来源，播放可用性以曲目与网络状态为准。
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
            <span className="text-[12px] font-medium text-accent-soft">
              {isCurrent ? '正在播放' : '继续聆听'}
            </span>
            {isCurrent && playing && <Equalizer playing bars={3} className="h-2.5 text-accent-soft" />}
          </div>
          <p className="truncate text-[13px] font-semibold text-white">{track.title}</p>
          <p className="truncate text-[12px] text-slate-400">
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
