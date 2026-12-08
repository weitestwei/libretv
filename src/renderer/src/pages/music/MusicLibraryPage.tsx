import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { MusicTrack } from '../../music/types'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import { relativeTime, cx } from '../../lib/utils'
import { isAndroid } from '../../mobile/platform'
import ModeSwitch from '../../components/music/ModeSwitch'
import TrackRow from '../../components/music/TrackRow'
import TrackMenu from '../../components/music/TrackMenu'
import AddTrackDialog from '../../components/music/AddTrackDialog'
import CreatePlaylistDialog from '../../components/music/CreatePlaylistDialog'
import { PlaylistCard } from '../../components/music/MusicCards'
import EmptyState from '../../components/EmptyState'
import Button from '../../components/ui/Button'
import Icon, { type IconName } from '../../components/ui/Icon'
import IconButton from '../../components/ui/IconButton'

type TabId = 'songs' | 'playlists' | 'favorites' | 'recent'

const TAB_LABEL: Record<TabId, string> = {
  songs: '歌曲',
  playlists: '歌单',
  favorites: '收藏',
  recent: '最近'
}

interface Props {
  initialTab?: TabId
}

export default function MusicLibraryPage({ initialTab = 'songs' }: Props): JSX.Element {
  const nav = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const init = useMusicStore((state) => state.init)
  const tracks = useMusicStore((state) => state.tracks)
  const playlists = useMusicStore((state) => state.playlists)
  const favorites = useMusicStore((state) => state.favorites)
  const recents = useMusicStore((state) => state.recents)
  const importing = useMusicStore((state) => state.importing)
  const importProgress = useMusicStore((state) => state.importProgress)
  const importFiles = useMusicStore((state) => state.importFiles)
  const playQueue = useMusicStore((state) => state.playQueue)
  const toast = useAppStore((state) => state.toastShow)

  const queryTab = searchParams.get('tab')
  const validTab = (value: string | null): value is TabId =>
    value === 'songs' || value === 'playlists' || value === 'favorites' || value === 'recent'
  const [tab, setTab] = useState<TabId>(validTab(queryTab) ? queryTab : initialTab)
  const [keyword, setKeyword] = useState('')
  const [menuTrack, setMenuTrack] = useState<MusicTrack | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const focusedRef = useRef(false)

  useEffect(() => {
    init()
  }, [init])

  useEffect(() => {
    if (validTab(queryTab)) {
      if (queryTab !== tab) setTab(queryTab)
    } else {
      setTab(initialTab)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryTab, initialTab])

  useEffect(() => {
    if (searchParams.get('focus') !== '1' || focusedRef.current) return
    focusedRef.current = true
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchParams])

  const changeTab = (next: TabId): void => {
    if (next === tab) return
    setTab(next)
    if (initialTab !== 'songs') {
      nav(`/music/library${next === 'songs' ? '' : `?tab=${next}`}`)
      return
    }
    const params: Record<string, string> = {}
    if (next !== 'songs') params.tab = next
    if (searchParams.get('focus') === '1') params.focus = '1'
    setSearchParams(params, { replace: true })
  }

  const songTracks = useMemo(() => tracks.filter((track) => !track.radio), [tracks])
  const favoriteTracks = useMemo(
    () => favorites.map((id) => tracks.find((track) => track.id === id)).filter((track): track is MusicTrack => Boolean(track)),
    [favorites, tracks]
  )
  const recentTracks = useMemo(
    () =>
      recents
        .map((recent) => tracks.find((track) => track.id === recent.trackId))
        .filter((track): track is MusicTrack => Boolean(track)),
    [recents, tracks]
  )
  const localCount = songTracks.filter((track) => track.source === 'local').length
  const onlineCount = songTracks.filter((track) => track.source === 'online').length

  const matches = (track: MusicTrack): boolean => {
    const query = keyword.trim().toLowerCase()
    if (!query) return true
    return [track.title, track.artist, track.album, track.fileName]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query))
  }

  const filteredSongs = songTracks.filter(matches)
  const filteredFavorites = favoriteTracks.filter(matches)
  const filteredRecent = recentTracks.filter(matches)
  const filteredPlaylists = playlists.filter((playlist) => {
    const query = keyword.trim().toLowerCase()
    if (!query) return true
    return [playlist.name, playlist.description]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query))
  })

  const activeTracks =
    tab === 'favorites' ? filteredFavorites : tab === 'recent' ? filteredRecent : filteredSongs

  const tabs: Array<{ id: TabId; count: number; icon: IconName }> = [
    { id: 'songs', count: songTracks.length, icon: 'music-2' },
    { id: 'playlists', count: playlists.length, icon: 'library' },
    { id: 'favorites', count: favoriteTracks.length, icon: 'heart' },
    { id: 'recent', count: recentTracks.length, icon: 'clock' }
  ]

  const onPickFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return
    const count = await importFiles(files)
    toast(count > 0 ? `已导入 ${count} 首音乐` : '没有识别到可导入的音频文件', count > 0 ? 'success' : 'error')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const playAll = (shuffle = false): void => {
    const queue = activeTracks.map((track) => track.id)
    if (queue.length === 0) return
    const start = shuffle ? queue[Math.floor(Math.random() * queue.length)] : queue[0]
    playQueue(queue, start)
  }

  const renderTrackList = (items: MusicTrack[], emptyText: string, emptyDetail: string): JSX.Element => {
    if (items.length === 0) {
      return (
        <EmptyState
          icon={tab === 'favorites' ? 'heart' : tab === 'recent' ? 'clock' : 'music'}
          text={keyword.trim() ? '没有匹配的音乐' : emptyText}
          detail={keyword.trim() ? '换个关键词试试，或清空搜索。' : emptyDetail}
          action={
            keyword.trim() ? (
              <Button size="sm" variant="secondary" onClick={() => setKeyword('')}>
                清空搜索
              </Button>
            ) : tab === 'songs' ? (
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" icon={<Icon name="folder" size={13} />} onClick={() => fileInputRef.current?.click()}>
                  导入本地音乐
                </Button>
                <Button size="sm" variant="secondary" icon={<Icon name="link" size={13} />} onClick={() => setAddOpen(true)}>
                  添加网络歌曲
                </Button>
                <Button size="sm" variant="secondary" icon={<Icon name="compass" size={13} />} onClick={() => nav('/music/discover')}>
                  发现在线音乐
                </Button>
              </div>
            ) : undefined
          }
        />
      )
    }

    return (
      <>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
          <p className="text-[11px] text-slate-500">
            <span className="font-semibold text-slate-300">{items.length}</span> 首{keyword.trim() ? '匹配' : ''}
          </p>
          <div className="flex items-center gap-1.5">
            <Button size="sm" icon={<Icon name="play" size={12} />} onClick={() => playAll(false)}>
              播放全部
            </Button>
            <Button size="sm" variant="secondary" icon={<Icon name="shuffle" size={12} />} onClick={() => playAll(true)}>
              随机
            </Button>
          </div>
        </div>

        {/* 曲目表头 */}
        <div className="mb-1 hidden items-center gap-3 border-b border-white/[0.06] px-3 pb-2 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-slate-500 sm:flex">
          <span className="w-6 text-center">#</span>
          <span className="w-11" />
          <span className="flex-1">标题 / 歌手</span>
          <span className="w-14 text-right">时长</span>
          <span className="w-[88px] text-center">收藏</span>
        </div>

        <div className="flex flex-col gap-0.5 pb-4">
          {items.map((track, index) => (
            <div key={track.id} className="relative">
              <TrackRow
                track={track}
                index={index}
                queue={items.map((item) => item.id)}
                onMore={setMenuTrack}
              />
              {tab === 'recent' && (
                <span className="pointer-events-none absolute right-[92px] top-1/2 hidden -translate-y-1/2 rounded-full bg-white/[0.04] px-2 py-0.5 text-[9.5px] text-slate-500 sm:block">
                  {relativeTime(recents.find((recent) => recent.trackId === track.id)?.playedAt ?? Date.now())}
                </span>
              )}
            </div>
          ))}
        </div>
      </>
    )
  }

  return (
    <div className="music-page stream-page" data-accent="rose">
      {/* 顶部 */}
      <header className="mb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.26em] text-accent-soft/80">
              <span className="live-dot h-1 w-1" />
              My Music
            </div>
            <h1 className="mt-1 text-[24px] font-bold tracking-tight text-white sm:text-[28px]">我的音乐</h1>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {songTracks.length} 首歌曲 · 本地 {localCount} 首 · 在线 {onlineCount} 首 · {playlists.length} 个歌单 · {favoriteTracks.length} 首收藏
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isAndroid && <ModeSwitch iconsOnly />}
            <IconButton icon="search" label="搜索音乐" variant="soft" onClick={() => searchInputRef.current?.focus()} />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            icon={<Icon name="folder" size={13} />}
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
          >
            {importing ? `导入中 ${Math.round(importProgress * 100)}%` : '导入本地音乐'}
          </Button>
          <Button size="sm" variant="secondary" icon={<Icon name="link" size={13} />} onClick={() => setAddOpen(true)}>
            添加网络歌曲
          </Button>
          <Button size="sm" variant="secondary" icon={<Icon name="plus" size={13} />} onClick={() => setCreateOpen(true)}>
            新建歌单
          </Button>
          <Button size="sm" variant="secondary" icon={<Icon name="compass" size={13} />} onClick={() => nav('/music/discover')}>
            发现在线
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="audio/*,.mp3,.flac,.m4a,.aac,.wav,.ogg,.opus"
            className="hidden"
            onChange={(event) => void onPickFiles(event.target.files)}
          />
        </div>

        {importing && (
          <div className="mt-2.5 overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className="h-1 rounded-full bg-gradient-to-r from-accent to-accent-2 transition-[width] duration-300"
              style={{ width: `${Math.max(4, importProgress * 100)}%` }}
            />
          </div>
        )}

        {/* 搜索 */}
        <div className="relative mt-3.5">
          <Icon name="search" size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            ref={searchInputRef}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索歌曲、歌手、专辑或文件名…"
            className="music-input h-10 w-full pl-9 pr-9"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword('')}
              className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-slate-500 transition hover:bg-white/[0.06] hover:text-slate-200"
              aria-label="清空搜索"
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>

        {/* 标签页 */}
        <div className="mt-3.5 flex flex-wrap gap-1.5">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => changeTab(item.id)}
              className={cx(
                'inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[11.5px] transition',
                tab === item.id
                  ? 'border border-accent/40 bg-gradient-to-b from-accent/[0.22] to-accent/[0.1] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]'
                  : 'border border-white/[0.06] bg-white/[0.035] text-slate-400 hover:bg-white/[0.065] hover:text-slate-200'
              )}
            >
              <Icon name={item.icon} size={13} />
              {TAB_LABEL[item.id]}
              <span className={cx('text-[9.5px] tabular-nums', tab === item.id ? 'text-white/70' : 'text-slate-600')}>
                {item.count}
              </span>
            </button>
          ))}
        </div>
      </header>

      {tab === 'playlists' ? (
        filteredPlaylists.length === 0 ? (
          <EmptyState
            icon="library"
            text={keyword.trim() ? '没有匹配的歌单' : '还没有歌单'}
            detail={keyword.trim() ? '换个关键词试试。' : '把不同情绪的音乐分别收进歌单，之后更容易找到。'}
            action={
              <Button size="sm" icon={<Icon name="plus" size={13} />} onClick={() => setCreateOpen(true)}>
                新建歌单
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-2 gap-x-3 gap-y-5 pb-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {filteredPlaylists.map((playlist) => (
              <PlaylistCard key={playlist.id} playlist={playlist} tracks={tracks} className="w-full" />
            ))}
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="flex aspect-square w-full flex-col items-center justify-center gap-2.5 rounded-[20px] border border-dashed border-white/[0.13] bg-white/[0.02] text-slate-500 transition hover:border-accent/35 hover:bg-accent/[0.05] hover:text-accent-soft"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.05] ring-1 ring-white/[0.09]">
                <Icon name="plus" size={18} />
              </span>
              <span className="text-[11.5px] font-medium">新建歌单</span>
            </button>
          </div>
        )
      ) : tab === 'favorites' ? (
        renderTrackList(filteredFavorites, '还没有收藏歌曲', '在歌曲右侧点一下心形，就能把喜欢的音乐收进这里。')
      ) : tab === 'recent' ? (
        renderTrackList(filteredRecent, '还没有播放记录', '播放任意一首歌后，这里会留下你的收听足迹。')
      ) : (
        renderTrackList(filteredSongs, '音乐库还是空的', '导入本地音乐，或添加一个网络音频直链开始收听。')
      )}

      <TrackMenu track={menuTrack} open={Boolean(menuTrack)} onClose={() => setMenuTrack(null)} />
      <AddTrackDialog open={addOpen} onClose={() => setAddOpen(false)} />
      <CreatePlaylistDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(playlist) => {
          changeTab('playlists')
          nav(`/music/playlist/${playlist.id}`)
        }}
      />
    </div>
  )
}
