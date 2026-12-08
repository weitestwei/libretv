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
  const [board, setBoard] = useState(NETEASE_BOARDS[0].id)
  const [query, setQuery] = useState('')
  const [menuTrack, setMenuTrack] = useState<MusicTrack | null>(null)
  const [hidePreview, setHidePreview] = useState(true)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const focusedRef = useRef(false)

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
    const value = searchParams.get('q')
    if (!value) return
    setQuery(value)
  }, [searchParams])

  useEffect(() => {
    if (searchParams.get('focus') !== '1' || focusedRef.current) return
    focusedRef.current = true
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchParams])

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
            <div className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.26em] text-cyan-300/85">
              <span className="live-dot h-1 w-1 bg-cyan-400" />
              Music Discovery
            </div>
            <h1 className="mt-1 text-[25px] font-bold tracking-tight text-white sm:text-[30px]">
              {currentTab === 'flac' ? '无损音乐' : '网易云音乐'}
            </h1>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
              {currentTab === 'flac'
                ? '全网高品质音频聚合，支持 FLAC 无损在线试听、逐句滚动歌词与本地下载。'
                : '官方流行榜单、歌手搜索与试听，收藏后直接进入本地管理。'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isAndroid && <ModeSwitch iconsOnly />}
            <IconButton icon="refresh" label="刷新内容" variant="soft" onClick={reload} disabled={currentLoading} />
          </div>
        </div>

        {/* 顶部标签切换：无损音乐 / 网易云流行 */}
        <div className="mt-4 flex items-center gap-2 border-b border-white/[0.08] pb-3">
          <button
            type="button"
            onClick={() => switchTab('flac')}
            className={cx(
              'flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium transition',
              currentTab === 'flac'
                ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-200'
            )}
          >
            <Icon name="sparkles" size={13} className={currentTab === 'flac' ? 'text-cyan-300' : 'text-slate-500'} />
            无损音乐 (FLAC)
          </button>
          <button
            type="button"
            onClick={() => switchTab('netease')}
            className={cx(
              'flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium transition',
              currentTab === 'netease'
                ? 'bg-red-500/20 text-red-200 ring-1 ring-red-400/40'
                : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-200'
            )}
          >
            <Icon name="music" size={13} className={currentTab === 'netease' ? 'text-red-300' : 'text-slate-500'} />
            网易云流行
          </button>
        </div>

        {/* 搜索框 */}
        <div className="relative mt-3.5">
          <Icon name="search" size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            ref={searchInputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={currentTab === 'flac' ? '搜索无损歌曲、歌手，例如：起风了 / 陈奕迅…' : '搜索网易云歌曲、歌手…'}
            className="music-input h-11 w-full pl-9 pr-10"
            inputMode="search"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-slate-500 transition hover:bg-white/[0.07] hover:text-slate-200"
              aria-label="清空搜索"
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      </header>

      {/* 顶部横幅 Banner */}
      {currentTab === 'flac' ? (
        <section className="music-featured relative mb-5 overflow-hidden rounded-[26px] border border-cyan-400/25 bg-gradient-to-br from-cyan-600/20 via-sky-600/10 to-transparent p-5 shadow-cinema sm:p-7">
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute -right-16 -top-20 h-64 w-64 rounded-full bg-cyan-500/15 blur-[90px]" />
            <div className="absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-teal-500/15 blur-[100px]" />
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-400/30 to-transparent" />
            <Icon name="sparkles" size={240} strokeWidth={0.8} className="absolute -bottom-16 right-4 text-white/[0.04]" />
          </div>
          <div className="relative grid gap-5 lg:grid-cols-[1fr_auto] lg:items-end">
            <div className="min-w-0">
              <span className="inline-flex items-center gap-1 rounded-full border border-cyan-300/35 bg-black/30 px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.16em] text-cyan-100 backdrop-blur-md">
                <Icon name="sparkles" size={10} />
                Hi-Res · 无损音质
              </span>
              <h2 className="mt-2.5 max-w-2xl text-[24px] font-bold leading-tight tracking-tight text-white sm:text-[32px]">
                全网高品质音频，听见每一个细节
              </h2>
              <p className="mt-2 max-w-2xl text-[11.5px] leading-relaxed text-slate-300/80">
                支持 FLAC 母带级无损（最高 2000kbps）与高保真 MP3（320kbps）在线试听、逐句滚动歌词，并支持一键下载保存至本地音乐库。
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 lg:max-w-[260px] lg:justify-end">
              <span className="rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-1 text-[9.5px] text-cyan-200 backdrop-blur-md">FLAC 无损</span>
              <span className="rounded-full border border-white/15 bg-black/30 px-2.5 py-1 text-[9.5px] text-slate-200 backdrop-blur-md">逐句歌词</span>
              <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[9.5px] text-emerald-200 backdrop-blur-md">支持离线下载</span>
            </div>
          </div>
        </section>
      ) : (
        <section className="music-featured relative mb-5 overflow-hidden rounded-[26px] border border-red-400/25 bg-gradient-to-br from-red-600/25 via-rose-600/10 to-transparent p-5 shadow-cinema sm:p-7">
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute -right-16 -top-20 h-64 w-64 rounded-full bg-red-500/20 blur-[90px]" />
            <div className="absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-rose-500/20 blur-[100px]" />
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent" />
            <Icon name="music" size={240} strokeWidth={0.8} className="absolute -bottom-16 right-4 text-white/[0.05]" />
          </div>
          <div className="relative grid gap-5 lg:grid-cols-[1fr_auto] lg:items-end">
            <div className="min-w-0">
              <span className="inline-flex items-center gap-1 rounded-full border border-red-300/35 bg-black/30 px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.16em] text-red-100 backdrop-blur-md">
                <Icon name="music" size={10} />
                网易云 · 官方榜单
              </span>
              <h2 className="mt-2.5 max-w-2xl text-[24px] font-bold leading-tight tracking-tight text-white sm:text-[32px]">
                你的下一首喜欢，先从热歌开始
              </h2>
              <p className="mt-2 max-w-2xl text-[11.5px] leading-relaxed text-slate-300/80">
                留空浏览榜单，输入歌手或歌名开始搜索。公共接口对部分 VIP 曲目只返回试听片段，页面会自动识别并标注。
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 lg:max-w-[260px] lg:justify-end">
              <span className="rounded-full border border-white/15 bg-black/30 px-2.5 py-1 text-[9.5px] text-slate-200 backdrop-blur-md">官方榜单</span>
              <span className="rounded-full border border-white/15 bg-black/30 px-2.5 py-1 text-[9.5px] text-slate-200 backdrop-blur-md">逐句歌词</span>
              <span className="rounded-full border border-amber-300/25 bg-amber-400/10 px-2.5 py-1 text-[9.5px] text-amber-200 backdrop-blur-md">自动标试听</span>
            </div>
          </div>
        </section>
      )}

      {/* 推荐词与榜单选项 */}
      {currentTab === 'flac' ? (
        <section className="mb-5 rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
          <ChipRow label="大家都在搜">
            {FLAC_SUGGESTIONS.map((item) => (
              <FilterChip key={item} active={query === item} onClick={() => setQuery(item)} className="shrink-0">
                {item}
              </FilterChip>
            ))}
          </ChipRow>
        </section>
      ) : (
        !searching && (
          <section className="mb-5 rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
            <div className="flex flex-col gap-3">
              <ChipRow label="官方榜单">
                {NETEASE_BOARDS.map((item) => (
                  <FilterChip key={item.id} active={board === item.id} onClick={() => setBoard(item.id)} className="shrink-0">
                    {item.name}
                  </FilterChip>
                ))}
              </ChipRow>
              <ChipRow label="热门歌手">
                {NETEASE_SUGGESTIONS.map((item) => (
                  <FilterChip key={item} active={query === item} onClick={() => setQuery(item)} className="shrink-0">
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
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
            搜索和榜单仍可用，但播放地址可能被当前网络或代理拦截。请切换网络、关闭代理后重试；这不是曲目搜索本身的错误。
          </p>
        </div>
      )}

      {/* 结果栏操作 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
        <div>
          <p className="text-[11px] text-slate-500">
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
            <FilterChip active={hidePreview} onClick={() => setHidePreview((value) => !value)}>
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
            ? '点击上方推荐热词或直接在搜索框输入关键词，支持 FLAC 无损与 320K MP3 试听与下载。'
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

      <p className="pb-3 pt-6 text-center text-[10px] leading-relaxed text-slate-600">
        {currentTab === 'flac'
          ? '无损音频接口来自公开聚合节点，提供 FLAC 与 320K 试听与下载；曲目可用性受网络环境影响。'
          : '在线发现仅保留网易云公开搜索与榜单；曲目可用性、试听时长和播放地址由接口与当前网络环境决定。'}
      </p>

      <TrackMenu track={menuTrack} open={Boolean(menuTrack)} onClose={() => setMenuTrack(null)} />
    </div>
  )
}

function ChipRow({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-slate-500">{label}</span>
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
        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">{error}</p>
        <Button size="sm" variant="secondary" className="mt-3" onClick={onRetry}>重试</Button>
      </div>
    )
  }

  if (tracks.length === 0) {
    return (
      <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-10 text-center" data-online-state="ready">
        <Icon name="music" size={22} className="mx-auto text-slate-600" />
        <p className="mt-2 text-[13px] text-slate-300">{emptyText}</p>
        <p className="mt-1 text-[11px] text-slate-500">{emptyDetail}</p>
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
