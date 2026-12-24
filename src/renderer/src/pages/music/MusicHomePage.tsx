import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { MusicTrack } from '../../music/types'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import { NETEASE_BOARDS } from '../../music/online'
import { useAudiusTrending, useNeteasePlaylist } from '../../music/useOnline'
import { FEATURED_PLAYLIST_ID } from '../../music/catalog'
import { MUSIC_SOURCE_REGISTRY } from '../../music/providers'
import { activeLyricIndex, isSyncedLyrics, parseLrc } from '../../music/lyrics'
import { formatTime, cx } from '../../lib/utils'
import { isAndroid } from '../../mobile/platform'
import ModeSwitch from '../../components/music/ModeSwitch'
import CoverArt, { PlaylistCover } from '../../components/music/CoverArt'
import Equalizer from '../../components/music/Equalizer'
import { PlaylistCard, RadioCard, TrackCard } from '../../components/music/MusicCards'
import CreatePlaylistDialog from '../../components/music/CreatePlaylistDialog'
import MusicNav from '../../components/music/MusicNav'
import MusicSearchHero from '../../components/music/MusicSearchHero'
import MusicSourceBadge from '../../components/music/MusicSourceBadge'
import TrackRow from '../../components/music/TrackRow'
import TrackMenu from '../../components/music/TrackMenu'
import Button from '../../components/ui/Button'
import Icon, { type IconName } from '../../components/ui/Icon'
import IconButton from '../../components/ui/IconButton'
import MusicSlider from '../../components/music/MusicSlider'

const HOME_SUGGESTIONS = ['林俊杰', '陈奕迅', '独立民谣', 'Ambient', 'Lo-Fi', '钢琴', '电子', '古典'] as const

const SOURCE_GROUPS: Array<{ label: string; note: string; keys: string[] }> = [
  {
    label: '商业平台试听',
    note: '音源标注音质；受版权保护，仅在线试听',
    keys: ['netease', 'kuwo', 'qq', 'kugou', 'fivesing']
  },
  {
    label: 'CC / 公有领域曲库',
    note: '艺术家开放授权，可按许可下载保存',
    keys: ['ccmixter', 'fma', 'jamendo', 'audius', 'wikimedia', 'archive']
  }
]

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了，听点安静的'
  if (hour < 12) return '上午好，来点灵感'
  if (hour < 14) return '午后时光，放松一下'
  if (hour < 18) return '傍晚好，来首好歌'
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
  const addOnlineTracks = useMusicStore((state) => state.addOnlineTracks)
  const toast = useAppStore((state) => state.toastShow)
  const netease = useNeteasePlaylist(NETEASE_BOARDS[0].id)
  const audius = useAudiusTrending('all', 'week', 12)
  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [menuTrack, setMenuTrack] = useState<MusicTrack | null>(null)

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
    if (!featured) return songTracks.slice(0, 8)
    return featured.trackIds
      .map((id) => tracks.find((track) => track.id === id))
      .filter((track): track is MusicTrack => Boolean(track))
  }, [featured, tracks, songTracks])
  const recentTracks = useMemo(
    () =>
      recents
        .map((recent) => tracks.find((track) => track.id === recent.trackId))
        .filter((track): track is MusicTrack => Boolean(track))
        .slice(0, 12),
    [recents, tracks]
  )
  const currentTrack = tracks.find((track) => track.id === currentId)
  const continueTrack = currentTrack ?? recentTracks[0]
  const localCount = tracks.filter((track) => track.source === 'local').length

  const searchNow = (value = query): void => {
    const keyword = value.trim()
    void nav(keyword ? `/music/discover?q=${encodeURIComponent(keyword)}` : '/music/discover')
  }

  const openOnlineList = (items: MusicTrack[], start?: MusicTrack): void => {
    playOnlineQueue(items, start?.id)
  }

  const quickCards: Array<{ label: string; value: string; icon: IconName; to: string }> = [
    { label: '全部歌曲', value: `${songTracks.length} 首`, icon: 'music-2', to: '/music/library?tab=songs' },
    { label: '我的收藏', value: `${favorites.length} 首`, icon: 'heart', to: '/music/favorites' },
    { label: '最近播放', value: `${recentTracks.length} 首`, icon: 'clock', to: '/music/recent' },
    { label: '我的歌单', value: `${playlists.length} 个`, icon: 'library', to: '/music/library?tab=playlists' }
  ]

  return (
    <div className="music-page stream-page music-studio" data-accent="rose">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="studio-kicker">
          <span className="live-dot h-1.5 w-1.5" />
          LIBRETV MUSIC STUDIO · 音乐馆
        </span>
        {isAndroid && <ModeSwitch iconsOnly />}
      </div>

      <MusicNav active="home" />

      {/* 顶部舞台 Hero */}
      <section className="studio-hero mb-7">
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'radial-gradient(720px 380px at 8% 10%, rgba(14,165,233,0.24), transparent 62%), radial-gradient(520px 360px at 92% 18%, rgba(167,139,250,0.2), transparent 65%), linear-gradient(135deg, rgba(14,25,42,0.95), rgba(10,15,26,0.96))'
          }}
        />
        <div className="studio-orb left-[12%] top-[-120px] h-[260px] w-[260px]" style={{ background: 'rgba(56,189,248,0.18)' }} />
        <div className="studio-orb right-[14%] bottom-[-130px] h-[280px] w-[280px]" style={{ background: 'rgba(167,139,250,0.16)' }} />

        <div className="studio-hero-grid relative z-10">
          <div className="min-w-0">
            <p className="studio-kicker">{greeting()}</p>
            <h1 className="mt-2 text-[28px] font-extrabold leading-tight tracking-tight text-white sm:text-[38px]">
              让好音乐，<span className="bg-gradient-to-r from-sky-300 to-violet-300 bg-clip-text text-transparent">自由流动</span>
            </h1>
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-slate-300/85">
              11 个公开音源一次并发搜索，逐源返回不等待最慢节点；无损标称一目了然，CC / 公有领域曲库支持离线归档。
            </p>
            <div className="mt-5 max-w-2xl">
              <MusicSearchHero
                value={query}
                onChange={setQuery}
                onSubmit={() => searchNow()}
                suggestions={HOME_SUGGESTIONS}
                onPickSuggestion={(word) => {
                  setQuery(word)
                  searchNow(word)
                }}
              />
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400">
              <span className="rounded-full border border-sky-400/20 bg-sky-400/[0.08] px-2.5 py-1 text-sky-200">
                {Object.keys(MUSIC_SOURCE_REGISTRY).length} 个音源已接入
              </span>
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1">
                就绪 {ready ? `${songTracks.length} 首曲目` : '整理曲库中…'}
              </span>
              <span className="rounded-full border border-emerald-400/20 bg-emerald-400/[0.06] px-2.5 py-1 text-emerald-200">
                开放曲库实时推荐
              </span>
            </div>
          </div>

          <div className="relative hidden min-h-[250px] items-center justify-center sm:flex">
            <div className={cx('studio-disc', playing ? '' : 'studio-disc-paused')}>
              <div className="studio-disc-label h-[76px] w-[76px] ring-2 ring-white/20">
                <CoverArt track={continueTrack ?? featuredTracks[0]} label={false} className="h-full w-full" rounded="" />
              </div>
            </div>
            <div className="studio-panel-compact absolute -left-2 bottom-2 flex max-w-[210px] items-center gap-2.5 p-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-400/15 text-sky-200">
                <Icon name="waveform" size={16} />
              </span>
              <div className="min-w-0">
                <p className="truncate text-[11.5px] font-semibold text-white">
                  {continueTrack ? continueTrack.title : '多音源聚合'}
                </p>
                <p className="truncate text-[10.5px] text-slate-400">
                  {continueTrack ? continueTrack.artist : '无损优先 · 歌词同步'}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 音源广场 */}
      <section className="stream-shelf">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="studio-section-title">音源广场</h2>
            <p className="mt-1 text-[12px] text-slate-400">点击任意音源，直接进入该源的专属搜索或试听列表</p>
          </div>
          <button type="button" className="studio-chip" onClick={() => nav('/music/discover')}>
            <Icon name="layers" size={13} />
            多源混搜
          </button>
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          {SOURCE_GROUPS.map((group) => (
            <div key={group.label} className="studio-panel-compact p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13.5px] font-semibold text-white">{group.label}</h3>
                <span className="text-[11px] text-slate-400">{group.note}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {group.keys.map((key) => {
                  const descriptor = MUSIC_SOURCE_REGISTRY[key]
                  if (!descriptor) return null
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => nav(`/music/discover?source=${encodeURIComponent(key)}`)}
                      className="studio-panel-compact studio-panel-hover flex items-center gap-2.5 p-2.5 text-left"
                    >
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold text-white/95"
                        style={{ background: `linear-gradient(135deg, ${descriptor.accent}dd, ${descriptor.accent}44)` }}
                      >
                        {descriptor.short.slice(0, 2)}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[12.5px] font-semibold text-slate-100">{descriptor.short}</span>
                        <span className="block text-[10px] text-slate-500">
                          {descriptor.supportsLossless ? 'FLAC / 多档' : '标准音质'}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 主体双栏 */}
      <div className="studio-main-grid">
        <div className="min-w-0">
          {continueTrack && (
            <ContinueBanner
              track={continueTrack}
              isCurrent={Boolean(currentTrack)}
              onOpen={() => nav('/music/now')}
            />
          )}

          {featured && (
            <section className="stream-shelf">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <h2 className="studio-section-title">精选歌单</h2>
                  <p className="mt-1 text-[12px] text-slate-400">内置精选与你的收藏歌单，一键开启连播</p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Icon name="plus" size={13} />}
                  onClick={() => setCreateOpen(true)}
                >
                  新建歌单
                </Button>
              </div>
              <div className="studio-panel flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
                <div className="min-w-0">
                  <span className="studio-chip studio-chip-active mb-3">主推歌单 · {featuredTracks.length} 首</span>
                  <h3 className="text-[20px] font-bold leading-tight text-white">{featured.name}</h3>
                  {featured.description && (
                    <p className="mt-1.5 line-clamp-2 max-w-xl text-[12.5px] leading-relaxed text-slate-400">
                      {featured.description}
                    </p>
                  )}
                  <div className="mt-4 flex flex-wrap items-center gap-2.5">
                    <Button size="md" icon={<Icon name="play" size={15} />} onClick={() => playPlaylist(featured.id)}>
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
                      className="studio-chip"
                    >
                      查看歌单
                      <Icon name="chevron-right" size={13} />
                    </button>
                  </div>
                </div>
                <div className="flex shrink-0 justify-center">
                  <PlaylistCover tracks={featuredTracks} gradient={featured.gradient} rounded="rounded-2xl" className="h-32 w-32" />
                </div>
              </div>
            </section>
          )}

          <section className="stream-shelf">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="studio-section-title">我的歌单</h2>
              <button type="button" className="text-[12px] text-sky-300 hover:text-sky-200" onClick={() => nav('/music/library?tab=playlists')}>
                查看全部 {playlists.length} 个
              </button>
            </div>
            <div className="h-scroll fade-mask">
              {playlists.map((playlist) => (
                <PlaylistCard
                  key={playlist.id}
                  playlist={playlist}
                  tracks={tracks}
                  className="music-rail-item w-[156px] shrink-0 sm:w-[176px]"
                />
              ))}
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="studio-panel-compact music-rail-item flex aspect-square w-[156px] shrink-0 flex-col items-center justify-center gap-2.5 text-slate-400 transition hover:border-sky-400/35 hover:text-sky-200 sm:w-[176px]"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-400/10 text-sky-200">
                  <Icon name="plus" size={18} />
                </span>
                <span className="text-[13px] font-semibold">新建歌单</span>
              </button>
            </div>
          </section>

          {recentTracks.length > 0 && (
            <section className="stream-shelf">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="studio-section-title">最近播放</h2>
                <button type="button" className="text-[12px] text-sky-300 hover:text-sky-200" onClick={() => nav('/music/recent')}>
                  更多记录
                </button>
              </div>
              <div className="h-scroll fade-mask">
                {recentTracks.map((track) => (
                  <TrackCard
                    key={track.id}
                    track={track}
                    className="music-rail-item w-[134px] shrink-0 sm:w-[150px]"
                    queue={recentTracks.map((item) => item.id)}
                  />
                ))}
              </div>
            </section>
          )}

          <section className="stream-shelf">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="studio-section-title">全球电台</h2>
              <button type="button" className="text-[12px] text-sky-300 hover:text-sky-200" onClick={() => nav('/music/radio')}>
                电台目录
              </button>
            </div>
            <div className="h-scroll fade-mask">
              {radioStations.slice(0, 8).map((station) => (
                <RadioCard key={station.id} station={station} />
              ))}
            </div>
          </section>
        </div>

        {/* 右侧实时推荐栏 */}
        <aside className="min-w-0 space-y-5">
          <div className="studio-panel p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-[14.5px] font-bold text-white">开放曲库 · 整曲即听</h3>
                <p className="mt-0.5 text-[11px] text-slate-400">Audius 热门独立音乐，整曲播放</p>
              </div>
              <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[10px] text-emerald-200">
                {audius.tracks.length} 首
              </span>
            </div>
            {audius.tracks.length > 0 ? (
              <div className="space-y-1">
                {audius.tracks.slice(0, 5).map((track, index) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    index={index}
                    compact
                    onPlay={(item) => openOnlineList(audius.tracks, item)}
                    onFavorite={(item) => {
                      const added = toggleOnlineFavorite(item)
                      toast(added ? '已收藏到我的音乐' : '已取消收藏', added ? 'success' : 'info')
                    }}
                    onMore={(item) => {
                      addOnlineTracks([item])
                      setMenuTrack(item)
                    }}
                  />
                ))}
              </div>
            ) : (
              <p className="py-4 text-center text-[12px] text-slate-500">
                {audius.loading ? '正在拉取开放曲库…' : '开放曲库暂不可用，可尝试多源搜索'}
              </p>
            )}
            <button
              type="button"
              onClick={() => nav('/music/discover')}
              className="studio-chip studio-chip-active mt-3 w-full justify-center"
            >
              进入多源聚合搜索
              <Icon name="chevron-right" size={13} />
            </button>
          </div>

          <div className="studio-panel p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-[14.5px] font-bold text-white">网易云流行榜</h3>
                <p className="mt-0.5 text-[11px] text-slate-400">公开聚合节点提供，在线试听</p>
              </div>
              <button
                type="button"
                onClick={() => nav('/music/discover?tab=netease')}
                className="text-[11px] text-sky-300 hover:text-sky-200"
              >
                全部
              </button>
            </div>
            {netease.tracks.length > 0 ? (
              <div className="space-y-1">
                {netease.tracks.slice(0, 5).map((track, index) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    index={index}
                    compact
                    onPlay={(item) => openOnlineList(netease.tracks, item)}
                    onFavorite={(item) => {
                      const added = toggleOnlineFavorite(item)
                      toast(added ? '已收藏到我的音乐' : '已取消收藏', added ? 'success' : 'info')
                    }}
                    onMore={(item) => {
                      addOnlineTracks([item])
                      setMenuTrack(item)
                    }}
                  />
                ))}
              </div>
            ) : (
              <p className="py-4 text-center text-[12px] text-slate-500">
                {netease.loading ? '正在拉取榜单…' : '当前网络暂不可达该榜单节点'}
              </p>
            )}
            <button
              type="button"
              onClick={() => nav('/music/discover?tab=netease')}
              className="studio-chip mt-3 w-full justify-center"
            >
              网易云流行更多榜单
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {quickCards.map((card) => (
              <button
                key={card.label}
                type="button"
                onClick={() => nav(card.to)}
                className="studio-panel-compact studio-panel-hover flex flex-col p-3.5 text-left"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-400/10 text-sky-200">
                  <Icon name={card.icon} size={15} />
                </span>
                <p className="mt-2.5 text-[12.5px] font-semibold text-white">{card.label}</p>
                <p className="mt-0.5 text-[11px] text-slate-400">{card.value}{card.label === '全部歌曲' ? ` · 本地 ${localCount}` : ''}</p>
              </button>
            ))}
          </div>
        </aside>
      </div>

      <p className="pb-3 pt-2 text-center text-[11.5px] leading-relaxed text-slate-500">
        音源接口来自公开网络；商业曲目仅供试听，下载仅限开放许可内容。当前网络下部分海外 / 国内节点可用性可能不同。
      </p>

      <CreatePlaylistDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(playlist) => nav(`/music/playlist/${playlist.id}`)}
      />
      <TrackMenu track={menuTrack} open={Boolean(menuTrack)} onClose={() => setMenuTrack(null)} />
    </div>
  )
}

/** 继续聆听横幅：显示实时歌词行，增加舞台感 */
function ContinueBanner({ track, isCurrent, onOpen }: { track: MusicTrack; isCurrent: boolean; onOpen: () => void }): JSX.Element {
  const playing = useMusicStore((state) => state.playing)
  const position = useMusicStore((state) => state.position)
  const duration = useMusicStore((state) => state.duration)
  const seek = useMusicStore((state) => state.seek)
  const toggle = useMusicStore((state) => state.toggle)
  const playTrack = useMusicStore((state) => state.playTrack)
  const showProgress = isCurrent && duration > 0
  const lyricLine = useMemo(() => {
    const lines = parseLrc(track.lyrics)
    if (!isSyncedLyrics(lines) || !isCurrent) return undefined
    const idx = activeLyricIndex(lines, position)
    return idx >= 0 ? lines[idx]?.text : undefined
  }, [isCurrent, position, track.lyrics])

  return (
    <section className="stream-shelf">
      <div className="studio-panel studio-panel-hover relative flex flex-wrap items-center gap-4 p-4">
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(110deg, rgba(56,189,248,0.14) 0%, rgba(167,139,250,0.08) 38%, transparent 70%)'
          }}
        />
        <button
          type="button"
          onClick={() => (isCurrent ? onOpen() : playTrack(track.id))}
          className="relative h-16 w-16 shrink-0 overflow-hidden rounded-2xl ring-1 ring-white/15 sm:h-20 sm:w-20"
        >
          <CoverArt track={track} label={false} className="h-full w-full" rounded="rounded-2xl" />
          <span className="absolute inset-0 flex items-center justify-center bg-black/35">
            {isCurrent && playing ? (
              <Equalizer playing bars={3} className="h-4 text-white" />
            ) : (
              <Icon name="play" size={18} className="ml-0.5 text-white" />
            )}
          </span>
        </button>
        <div className="relative min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="studio-kicker text-[10px]">{isCurrent ? 'NOW PLAYING · 正在播放' : 'KEEP LISTENING · 继续聆听'}</span>
            <MusicSourceBadge provider={track.provider} quality={track.quality} preview={track.preview} license={track.license} size="sm" />
          </div>
          <p className="mt-1.5 truncate text-[17px] font-bold text-white">{track.title}</p>
          <p className="truncate text-[12px] text-sky-100/75">
            {lyricLine || `${track.artist}${track.album ? ` · ${track.album}` : ''}`}
            {showProgress ? ` · ${formatTime(position)} / ${formatTime(duration)}` : ''}
          </p>
          {showProgress && (
            <div className="mt-2 flex items-center gap-2">
              <MusicSlider value={position} max={duration} onChange={seek} className="max-w-md flex-1" />
            </div>
          )}
        </div>
        <div className="relative flex shrink-0 items-center gap-2">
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
