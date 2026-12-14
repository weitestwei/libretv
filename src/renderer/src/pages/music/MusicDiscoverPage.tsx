import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { MusicTrack } from '../../music/types'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import {
  NETEASE_BOARDS,
  NETEASE_SUGGESTIONS,
  FLAC_SUGGESTIONS
} from '../../music/online'
import { useNeteasePlaylist, useNeteaseSearch, useFlacSearch } from '../../music/useOnline'
import { usePreviewProbe } from '../../music/usePreviewProbe'
import { isAndroid } from '../../mobile/platform'
import { cx } from '../../lib/utils'
import ModeSwitch from '../../components/music/ModeSwitch'
import FilterChip from '../../components/music/FilterChip'
import { TrackCard } from '../../components/music/MusicCards'
import TrackMenu from '../../components/music/TrackMenu'
import Button from '../../components/ui/Button'
import Icon from '../../components/ui/Icon'
import IconButton from '../../components/ui/IconButton'

export type DiscoverTab = 'flac' | 'netease'

export default function MusicDiscoverPage(): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams()
  const init = useMusicStore((state) => state.init)
  const favorites = useMusicStore((state) => state.favorites)
  const playOnlineQueue = useMusicStore((state) => state.playOnlineQueue)
  const toggleOnlineFavorite = useMusicStore((state) => state.toggleOnlineFavorite)
  const addOnlineTracks = useMusicStore((state) => state.addOnlineTracks)
  const toast = useAppStore((state) => state.toastShow)

  const currentTab = ((searchParams.get('tab') as DiscoverTab) || 'flac')
  const queryParam = searchParams.get('q')
  const focusParam = searchParams.get('focus')
  const [board, setBoard] = useState(NETEASE_BOARDS[0].id)
  const [query, setQuery] = useState('')
  const [menuTrack, setMenuTrack] = useState<MusicTrack | null>(null)
  const [hidePreview, setHidePreview] = useState(true)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const searching = query.trim().length > 0

  // 网易云
  const neteasePlaylist = useNeteasePlaylist(board, { enabled: currentTab === 'netease' && !searching })
  const neteaseSearch = useNeteaseSearch(query, { enabled: currentTab === 'netease' && searching })
  const neteaseSource = searching ? neteaseSearch : neteasePlaylist
  const probe = usePreviewProbe(neteaseSource.tracks, currentTab === 'netease')
  const neteaseDecorated = neteaseSource.tracks.map((track) => {
    const duration = probe.durations[track.id]
    const preview = probe.previewIds.has(track.id)
    if (!duration && !preview) return track
    return { ...track, duration: duration || track.duration, preview: track.preview || preview }
  })
  const neteaseFull = neteaseDecorated.filter((track) => !track.preview)
  const neteaseVisible = hidePreview && neteaseFull.length > 0 ? neteaseFull : neteaseDecorated
  const neteasePreviewCount = neteaseDecorated.length - neteaseFull.length

  // 无损音乐 (FLAC)
  const flacSearch = useFlacSearch(query, { enabled: currentTab === 'flac' && searching })
  const flacVisible = flacSearch.tracks

  // 当前激活的数据源
  const currentTracks = currentTab === 'flac' ? flacVisible : neteaseVisible
  const currentLoading = currentTab === 'flac' ? flacSearch.loading : neteaseSource.loading
  const currentError = currentTab === 'flac' ? flacSearch.error : neteaseSource.error

  useEffect(() => {
    init()
  }, [init])

  useEffect(() => {
    if (queryParam === null) return
    setQuery(queryParam)
  }, [queryParam])

  useEffect(() => {
    if (focusParam === null) return
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [focusParam])

  const switchTab = (tab: DiscoverTab): void => {
    const params = new URLSearchParams(searchParams)
    params.set('tab', tab)
    setSearchParams(params, { replace: true })
  }

  const playAll = (items: MusicTrack[], shuffle = false): void => {
    if (items.length === 0) return
    const start = shuffle ? items[Math.floor(Math.random() * items.length)] : items[0]
    playOnlineQueue(items, start.id)
  }

  const favoriteTrack = (track: MusicTrack): void => {
    const added = toggleOnlineFavorite(track)
    toast(added ? '已收藏到我的音乐' : '已取消收藏', added ? 'success' : 'info')
  }

  const openMenu = (track: MusicTrack): void => {
    addOnlineTracks([track])
    setMenuTrack(track)
  }

  const reload = (): void => {
    if (currentTab === 'flac') {
      flacSearch.reload()
    } else {
      if (searching) neteaseSearch.reload()
      else neteasePlaylist.reload()
    }
  }

  return (
    <div className="music-page stream-page" data-online-tab={currentTab} data-accent="rose">
      <header className="mb-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-accent-soft">
              <span className="live-dot h-1.5 w-1.5" />
              在线音乐
            </div>
            <h1 className="mt-1 text-[24px] font-semibold tracking-tight text-white sm:text-[28px]">
              在线发现
            </h1>
            <p className="mt-1 text-[13px] leading-relaxed text-slate-400">
              当前来源：{currentTab === 'flac' ? '无损音乐接口' : '网易云'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isAndroid && <ModeSwitch iconsOnly />}
            <IconButton icon="refresh" label="刷新内容" variant="soft" onClick={reload} disabled={currentLoading} />
          </div>
        </div>

        <div className="mt-3 flex gap-2" role="group" aria-label="选择在线音乐来源">
          <button
            type="button"
            onClick={() => switchTab('flac')}
            aria-pressed={currentTab === 'flac'}
            className={cx(
              'flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md border px-3 text-[13px] font-medium transition',
              currentTab === 'flac'
                ? 'border-accent/40 bg-accent/[0.12] text-accent-soft'
                : 'border-border-subtle bg-surface text-text-secondary hover:bg-surface-raised hover:text-text-primary'
            )}
          >
            <Icon name="sparkles" size={14} />
            无损音乐
          </button>
          <button
            type="button"
            onClick={() => switchTab('netease')}
            aria-pressed={currentTab === 'netease'}
            className={cx(
              'flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md border px-3 text-[13px] font-medium transition',
              currentTab === 'netease'
                ? 'border-accent/40 bg-accent/[0.12] text-accent-soft'
                : 'border-border-subtle bg-surface text-text-secondary hover:bg-surface-raised hover:text-text-primary'
            )}
          >
            <Icon name="music" size={14} />
            网易云
          </button>
        </div>

        <div className="relative mt-3">
          <Icon name="search" size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            ref={searchInputRef}
            data-app-search="music"
            type="text"
            aria-label={`搜索${currentTab === 'flac' ? '无损音乐' : '网易云音乐'}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={currentTab === 'flac' ? '搜索歌名或歌手' : '搜索网易云歌曲或歌手'}
            className="music-input h-11 w-full pl-10 pr-12 text-[13px]"
            inputMode="search"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition hover:bg-surface-raised hover:text-text-primary"
              aria-label="清空搜索"
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
      </header>

      {/* 常用搜索与榜单 */}
      {currentTab === 'flac' ? (
        <section className="mb-4 border-b border-border-subtle pb-3" aria-label="常用搜索">
          <ChipRow label="常用搜索">
            {FLAC_SUGGESTIONS.map((item) => (
              <FilterChip key={item} active={query === item} onClick={() => setQuery(item)} className="min-h-11 shrink-0 px-3.5 text-[12px]">
                {item}
              </FilterChip>
            ))}
          </ChipRow>
        </section>
      ) : (
        !searching && (
          <section className="mb-4 border-b border-border-subtle pb-3" aria-label="网易云榜单与歌手">
            <div className="flex flex-col gap-2">
              <ChipRow label="榜单">
                {NETEASE_BOARDS.map((item) => (
                  <FilterChip key={item.id} active={board === item.id} onClick={() => setBoard(item.id)} className="min-h-11 shrink-0 px-3.5 text-[12px]">
                    {item.name}
                  </FilterChip>
                ))}
              </ChipRow>
              <ChipRow label="歌手">
                {NETEASE_SUGGESTIONS.map((item) => (
                  <FilterChip key={item} active={query === item} onClick={() => setQuery(item)} className="min-h-11 shrink-0 px-3.5 text-[12px]">
                    {item}
                  </FilterChip>
                ))}
              </ChipRow>
            </div>
          </section>
        )
      )}

      {currentTab === 'netease' && probe.unreachable && (
        <div className="mb-4 rounded-2xl border border-amber-500/25 bg-amber-500/[0.07] p-3.5">
          <div className="flex items-center gap-2 text-[12px] font-medium text-amber-200">
            <Icon name="alert" size={14} />
            当前网络无法访问网易云音频 CDN
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-slate-400">
            搜索和榜单仍可用；曲目播放地址由来源与当前网络状态决定。
          </p>
        </div>
      )}

      {/* 结果栏操作 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
        <div>
          <p className="text-[13px] text-slate-500">
            <span className="font-semibold text-slate-200">
              {currentTab === 'flac'
                ? searching
                  ? `「${query.trim()}」无损搜索结果`
                  : '无损音乐精选'
                : searching
                  ? `「${query.trim()}」搜索结果`
                  : NETEASE_BOARDS.find((item) => item.id === board)?.name ?? '榜单精选'}
            </span>
            {currentLoading ? ' · 正在加载…' : ` · ${currentTracks.length} 首`}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {currentTab === 'netease' && (
            <FilterChip active={hidePreview} onClick={() => setHidePreview((value) => !value)} className="min-h-11 !text-[12px]">
              {probe.probing ? '检测试听中…' : `隐藏试听${neteasePreviewCount > 0 ? ` (${neteasePreviewCount})` : ''}`}
            </FilterChip>
          )}
          <Button
            size="sm"
            icon={<Icon name="play" size={12} />}
            onClick={() => playAll(currentTracks)}
            disabled={currentLoading || currentTracks.length === 0}
          >
            播放全部
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="shuffle" size={12} />}
            onClick={() => playAll(currentTracks, true)}
            disabled={currentLoading || currentTracks.length === 0}
          >
            随机
          </Button>
        </div>
      </div>

      <OnlineResults
        loading={currentLoading}
        error={currentError}
        tracks={currentTracks}
        favorites={favorites}
        emptyText={
          currentTab === 'flac' && !searching
            ? '输入歌名或歌手，开始搜索无损高保真音乐'
            : currentTab === 'netease' && neteaseDecorated.length > 0 && neteaseVisible.length === 0
              ? '这一页都是试听片段'
              : searching
                ? '没有找到相关歌曲'
                : '暂无数据'
        }
        emptyDetail={
          currentTab === 'flac' && !searching
            ? '点击推荐词，或输入歌曲名、歌手名进行搜索。'
            : currentTab === 'netease' && neteaseDecorated.length > 0 && neteaseVisible.length === 0
              ? '关闭「隐藏试听」可以查看这些片段。'
              : searching
                ? '换个歌手或歌名试试。'
                : '请检查网络连接，或点右上角刷新重试。'
        }
        onRetry={reload}
        onPlay={(track) => playOnlineQueue([track], track.id)}
        onFavorite={favoriteTrack}
        onMore={openMenu}
      />

          <p className="pb-3 pt-6 text-center text-[12px] leading-relaxed text-slate-500">
            在线结果由当前来源提供，曲目试听与播放可用性受来源和网络状态影响。
          </p>

      <TrackMenu track={menuTrack} open={Boolean(menuTrack)} onClose={() => setMenuTrack(null)} />
    </div>
  )
}

function ChipRow({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-[12px] font-medium text-slate-400">{label}</span>
      <div className="no-scrollbar flex min-w-0 gap-1.5 overflow-x-auto pb-0.5">{children}</div>
    </div>
  )
}

function OnlineResults({
  loading,
  error,
  tracks,
  favorites,
  emptyText,
  emptyDetail,
  onRetry,
  onPlay,
  onFavorite,
  onMore
}: {
  loading: boolean
  error: string
  tracks: MusicTrack[]
  favorites: string[]
  emptyText: string
  emptyDetail: string
  onRetry: () => void
  onPlay: (track: MusicTrack) => void
  onFavorite: (track: MusicTrack) => void
  onMore: (track: MusicTrack) => void
}): JSX.Element {
  if (loading && tracks.length === 0) {
    return (
      <div className="grid grid-cols-2 gap-x-3 gap-y-5 pb-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-online-state="loading">
        {Array.from({ length: 10 }, (_, index) => (
          <div key={index} className="animate-pulse">
            <div className="aspect-square w-full rounded-[18px] bg-white/[0.05]" />
            <div className="mt-2 h-3 w-4/5 rounded bg-white/[0.05]" />
            <div className="mt-1.5 h-2.5 w-2/5 rounded bg-white/[0.04]" />
          </div>
        ))}
      </div>
    )
  }

  if (error && tracks.length === 0) {
    return (
      <div className="rounded-2xl border border-rose-500/20 bg-rose-500/[0.05] p-4" data-online-state="error">
        <div className="flex items-center gap-2 text-[12px] font-medium text-rose-200">
          <Icon name="alert" size={14} />
          内容加载失败
        </div>
        <p className="mt-1.5 text-[12px] leading-relaxed text-slate-400">{error}</p>
        <Button size="sm" variant="secondary" className="mt-3" onClick={onRetry}>重试</Button>
      </div>
    )
  }

  if (tracks.length === 0) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-10 text-center" data-online-state="ready">
        <Icon name="music" size={22} className="mx-auto text-slate-600" />
        <p className="mt-2 text-[13px] text-slate-300">{emptyText}</p>
        <p className="mt-1 text-[12px] text-slate-500">{emptyDetail}</p>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-5 pb-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-online-state="ready">
      {tracks.map((track) => (
        <TrackCard key={track.id} track={track} className="w-full" onPlay={onPlay} onFavorite={onFavorite} onMore={onMore} favorite={favorites.includes(track.id)} />
      ))}
    </div>
  )
}
