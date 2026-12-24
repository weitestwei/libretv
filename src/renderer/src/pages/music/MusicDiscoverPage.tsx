import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { MusicTrack, OnlineProvider } from '../../music/types'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import { NETEASE_BOARDS } from '../../music/online'
import { useFullTracks, useNeteasePlaylist } from '../../music/useOnline'
import { useProviderSearch } from '../../music/useProviderSearch'
import { DEFAULT_MUSIC_SOURCE_KEYS, MUSIC_SOURCE_REGISTRY } from '../../music/providers'
import { cx } from '../../lib/utils'
import { isAndroid } from '../../mobile/platform'
import ModeSwitch from '../../components/music/ModeSwitch'
import MusicNav from '../../components/music/MusicNav'
import MusicSearchHero from '../../components/music/MusicSearchHero'
import MusicSourcePicker, { type SourceRuntimeStatus } from '../../components/music/MusicSourcePicker'
import CustomMusicSourcesDialog from '../../components/music/CustomMusicSourcesDialog'
import TrackRow from '../../components/music/TrackRow'
import TrackMenu from '../../components/music/TrackMenu'
import Icon, { type IconName } from '../../components/ui/Icon'
import { filterMusicResults, sortMusicResults, summarizeSourceOutcomes, type ResultFilter, type ResultSort } from '../../music/resultFilter'

type ViewMode = 'aggregate' | 'open' | 'netease'

const OPEN_SOURCE_KEYS: OnlineProvider[] = ['audius', 'ccmixter', 'fma', 'jamendo', 'wikimedia']
const SEARCH_SUGGESTIONS = ['林俊杰', '陈奕迅', '薛之谦', 'lofi', 'ambient', '钢琴曲', 'ost', '周杰伦'] as const

const FILTERS: Array<{ id: ResultFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'open', label: '开放整曲' },
  { id: 'lossless', label: 'FLAC 标签' },
  { id: 'downloadable', label: '可下载 CC' },
  { id: 'commercial', label: '商业试听' }
]

function isRegistryKey(value: string | null): value is OnlineProvider {
  return Boolean(value && Object.prototype.hasOwnProperty.call(MUSIC_SOURCE_REGISTRY, value))
}

function parseInitialState(searchParams: URLSearchParams): { view: ViewMode; selected: OnlineProvider[]; openSelected: OnlineProvider[] } {
  const source = searchParams.get('source')
  const tab = searchParams.get('tab')
  if (isRegistryKey(source)) {
    return { view: source === 'netease' ? 'netease' : 'aggregate', selected: [source], openSelected: OPEN_SOURCE_KEYS }
  }
  if (tab === 'netease') return { view: 'netease', selected: DEFAULT_MUSIC_SOURCE_KEYS, openSelected: OPEN_SOURCE_KEYS }
  if (tab === 'flac') return { view: 'open', selected: DEFAULT_MUSIC_SOURCE_KEYS, openSelected: OPEN_SOURCE_KEYS }
  return { view: 'aggregate', selected: DEFAULT_MUSIC_SOURCE_KEYS, openSelected: OPEN_SOURCE_KEYS }
}

export default function MusicDiscoverPage(): JSX.Element {
  const nav = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const init = useMusicStore((state) => state.init)
  const favorites = useMusicStore((state) => state.favorites)
  const playOnlineQueue = useMusicStore((state) => state.playOnlineQueue)
  const toggleOnlineFavorite = useMusicStore((state) => state.toggleOnlineFavorite)
  const addOnlineTracks = useMusicStore((state) => state.addOnlineTracks)
  const toast = useAppStore((state) => state.toastShow)

  const initial = useMemo(() => parseInitialState(searchParams), [])
  const [view, setView] = useState<ViewMode>(initial.view)
  const [selected, setSelected] = useState<OnlineProvider[]>(initial.selected)
  const [openSelected, setOpenSelected] = useState<OnlineProvider[]>(initial.openSelected)
  const [query, setQuery] = useState(searchParams.get('q') ?? '')
  const [menuTrack, setMenuTrack] = useState<MusicTrack | null>(null)
  const [customOpen, setCustomOpen] = useState(false)
  const [boardId, setBoardId] = useState(NETEASE_BOARDS[0].id)
  const [filter, setFilter] = useState<ResultFilter>('all')
  const [sort, setSort] = useState<ResultSort>('relevance')
  const searchInputRef = useRef<HTMLInputElement>(null)

  const qParam = searchParams.get('q') ?? ''
  const tabParam = searchParams.get('tab') ?? ''
  const sourceParam = searchParams.get('source') ?? ''
  const urlSig = `${tabParam}|${sourceParam}|${qParam}`
  const lastUrlSig = useRef(urlSig)

  useEffect(() => {
    init()
  }, [init])

  // 外部跳转（hash / 顶栏 Ctrl+K / 歌单内错误链接）改变了 URL 参数时同步到页面状态
  useEffect(() => {
    if (lastUrlSig.current === urlSig) return
    lastUrlSig.current = urlSig
    const next = parseInitialState(searchParams)
    setView(next.view)
    if (isRegistryKey(sourceParam)) {
      setSelected(next.selected)
    } else if (!tabParam) {
      setSelected(next.selected)
    }
    setQuery(qParam)
  }, [urlSig, qParam, sourceParam, tabParam, searchParams])

  // Ctrl/Cmd+K 或 TitleBar 搜索带来 focus 参数时聚焦输入框
  const focusParam = searchParams.get('focus')
  useEffect(() => {
    if (focusParam === null) return
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [focusParam])

  const keyword = query.trim()
  const hasKeyword = keyword.length > 0
  const effectiveSourceKeys = useMemo<OnlineProvider[]>(() => {
    if (view === 'netease') return ['netease']
    if (view === 'open') return openSelected
    return selected
  }, [view, openSelected, selected])

  const searchState = useProviderSearch(keyword, {
    sourceKeys: effectiveSourceKeys,
    enabled: hasKeyword
  })
  const recommendations = useFullTracks('', view !== 'netease' && !hasKeyword)
  const board = useNeteasePlaylist(boardId, { enabled: view === 'netease' && !hasKeyword })

  const sourceStatuses = useMemo(() => {
    const out: Record<string, SourceRuntimeStatus> = {}
    if (hasKeyword) {
      for (const [key, state] of Object.entries(searchState.sources)) {
        out[key] = {
          loading: state.loading,
          done: state.done,
          count: state.tracks.length,
          error: state.error,
          ms: state.ms
        }
      }
    }
    return out
  }, [hasKeyword, searchState.sources])

  const visibleTracks = useMemo(() => {
    if (hasKeyword) return sortMusicResults(filterMusicResults(searchState.tracks, filter), sort)
    if (view === 'netease') return board.tracks
    return recommendations.tracks
  }, [hasKeyword, searchState.tracks, filter, sort, view, board.tracks, recommendations.tracks])

  const outcomeSummary = useMemo(
    () => summarizeSourceOutcomes(searchState.sources, effectiveSourceKeys),
    [searchState.sources, effectiveSourceKeys]
  )

  const onlineTabAttr = view === 'netease' ? 'netease' : view === 'open' ? 'flac' : 'all'
  const onlineStateAttr = useMemo(() => {
    if (hasKeyword) {
      if (searchState.loading && visibleTracks.length === 0) return 'loading'
      if (visibleTracks.length === 0 && outcomeSummary.failedSources > 0 && outcomeSummary.succeededSources === 0 && outcomeSummary.loadingSources === 0) {
        return 'error'
      }
      return 'ready'
    }
    if (view === 'netease') return board.loading ? 'loading' : 'ready'
    if (recommendations.loading && recommendations.tracks.length === 0) return 'loading'
    return recommendations.error && recommendations.tracks.length === 0 ? 'error' : 'ready'
  }, [hasKeyword, searchState.loading, visibleTracks.length, outcomeSummary, view, board.loading, recommendations.loading, recommendations.error, recommendations.tracks.length])

  const syncUrl = (nextView: ViewMode, nextQuery: string, nextSelected?: OnlineProvider[]): void => {
    const params = new URLSearchParams()
    if (nextQuery.trim()) params.set('q', nextQuery.trim())
    if (nextView === 'netease') params.set('tab', 'netease')
    else if (nextView === 'open') params.set('tab', 'flac')
    if (nextSelected && nextSelected.length === 1) {
      params.set('source', nextSelected[0])
    }
    const nextSig = `${params.get('tab') ?? ''}|${params.get('source') ?? ''}|${params.get('q') ?? ''}`
    lastUrlSig.current = nextSig
    setSearchParams(params, { replace: true })
  }

  const switchView = (next: ViewMode): void => {
    setView(next)
    if (next === 'netease' && !selected.includes('netease')) {
      // 网易云单源独立处理，不污染聚合源选择
    }
    syncUrl(next, query)
  }

  const handleSearchSubmit = (): void => {
    if (view === 'netease') syncUrl('netease', query)
    else syncUrl(view, query, view === 'aggregate' ? selected : undefined)
    if (!query.trim()) {
      searchInputRef.current?.focus()
    }
  }

  const playTrackItem = (item: MusicTrack): void => {
    playOnlineQueue(visibleTracks, item.id)
  }

  const favoriteTrackItem = (item: MusicTrack): void => {
    const added = toggleOnlineFavorite(item)
    toast(added ? '已收藏到我的音乐' : '已取消收藏', added ? 'success' : 'info')
  }

  const viewTabs: Array<{ id: ViewMode; label: string; icon: IconName }> = [
    { id: 'aggregate', label: '多源聚合', icon: 'layers' },
    { id: 'open', label: '开放整曲', icon: 'sparkles' },
    { id: 'netease', label: '网易云流行', icon: 'music' }
  ]

  return (
    <div className="music-page stream-page music-studio" data-online-tab={onlineTabAttr} data-accent="rose">
      <MusicNav active="discover" showSearch={false} />

      {/* 顶部多源搜索控制台 */}
      <section className="studio-hero mb-5 p-4 sm:p-6">
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(135deg, rgba(14,30,52,0.96) 0%, rgba(18,17,38,0.96) 100%)'
          }}
        />
        <div className="relative z-10">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="studio-kicker">
                <Icon name="waveform" size={13} />
                MULTI-SOURCE · 音源聚合引擎
              </p>
              <h1 className="mt-1 text-[22px] font-bold tracking-tight text-white sm:text-[28px]">多源聚合搜索</h1>
            </div>
            {isAndroid && <ModeSwitch iconsOnly />}
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            {viewTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                data-tab-id={item.id}
                className={cx('studio-chip', view === item.id && 'studio-chip-active')}
                aria-pressed={view === item.id}
                onClick={() => switchView(item.id)}
              >
                <Icon name={item.icon} size={13} />
                {item.label}
              </button>
            ))}
            <button
              type="button"
              className="studio-chip sm:ml-auto"
              onClick={() => setCustomOpen(true)}
            >
              <Icon name="plus-circle" size={13} />
              自定义音源
            </button>
            {view === 'aggregate' && hasKeyword && selected.length !== DEFAULT_MUSIC_SOURCE_KEYS.length && (
              <button
                type="button"
                className="studio-chip"
                onClick={() => {
                  setSelected(DEFAULT_MUSIC_SOURCE_KEYS)
                  syncUrl('aggregate', query)
                }}
              >
                恢复默认音源
              </button>
            )}
          </div>

          <MusicSearchHero
            value={query}
            onChange={setQuery}
            onSubmit={handleSearchSubmit}
            inputRef={searchInputRef}
            suggestions={SEARCH_SUGGESTIONS}
            onPickSuggestion={(word) => {
              setQuery(word)
              lastUrlSig.current = ''
              syncUrl(view, word, view === 'aggregate' ? selected : undefined)
            }}
            placeholder={
              view === 'netease'
                ? '搜索网易云音乐曲目（输入歌手或歌名）…'
                : view === 'open'
                  ? '搜索 CC / 开放许可曲库（lofi、ambient、jazz…）…'
                  : '输入歌名或歌手，同时搜全部已选音源…'
            }
          />

          <div className="mt-4 rounded-2xl border border-white/[0.07] bg-black/20 p-3.5">
            <MusicSourcePicker
              selected={effectiveSourceKeys}
              onChange={(keys) => {
                if (view === 'netease') {
                  switchView('aggregate')
                  setSelected(keys)
                  syncUrl('aggregate', query)
                } else if (view === 'open') {
                  setOpenSelected(keys)
                } else {
                  setSelected(keys)
                }
              }}
              statuses={hasKeyword ? sourceStatuses : undefined}
            />
            {view === 'netease' && (
              <p className="mt-2 text-[11px] text-slate-500">在「多源聚合」模式下可自由勾选/取消任意音源；网易云视图专注搜索网易云与展示榜单。</p>
            )}
          </div>

          <div className="studio-notice mt-3">
            <Icon name="info" size={14} className="mt-0.5 shrink-0" />
            <span>
              商业平台（网易云/酷我/QQ/酷狗/5sing）曲目仅供在线试听；开放曲库（ccMixter / FMA / Jamendo / Audius / 维基共享）支持按许可下载归档。网络环境不同会影响部分节点的连通性。
            </span>
          </div>
        </div>
      </section>

      {/* 结果工具栏 */}
      <section className="studio-panel mb-6 p-3.5 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="font-semibold text-white">
              {hasKeyword ? `搜索结果` : view === 'netease' ? '排行榜曲目' : '开放曲库精选'}
            </span>
            <span className="text-slate-400">
              {hasKeyword
                ? `${visibleTracks.length} 首${filter !== 'all' || sort !== 'relevance' ? `（全部 ${searchState.tracks.length} 首）` : ''}`
                : `${visibleTracks.length} 首`}
            </span>
            {hasKeyword && (
              <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] text-slate-300">
                {outcomeSummary.succeededSources} 个源成功
                {outcomeSummary.failedSources > 0 ? ` · ${outcomeSummary.failedSources} 个不可用` : ''}
                {outcomeSummary.loadingSources > 0 ? ` · ${outcomeSummary.loadingSources} 个搜索中` : ''}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!hasKeyword && view === 'netease' && (
              <div className="flex flex-wrap gap-1.5">
                {NETEASE_BOARDS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={cx('studio-chip', boardId === item.id && 'studio-chip-active')}
                    onClick={() => setBoardId(item.id)}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            )}
            {hasKeyword && (
              <>
                <div className="flex flex-wrap gap-1">
                  {FILTERS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setFilter(item.id)}
                      className={cx('studio-chip', filter === item.id && 'studio-chip-active')}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setSort((prev) => (prev === 'relevance' ? 'quality' : prev === 'quality' ? 'duration' : 'relevance'))
                  }
                  className="studio-chip"
                  title="切换排序方式"
                >
                  <Icon name="sort" size={12} />
                  {sort === 'relevance' ? '智能排序' : sort === 'quality' ? '音质优先' : '时长优先'}
                </button>
              </>
            )}
            {visibleTracks.length > 0 && (
              <button
                type="button"
                className="studio-chip studio-chip-active"
                onClick={() => playOnlineQueue(visibleTracks, visibleTracks[0].id)}
              >
                <Icon name="play" size={12} />
                播放全部
              </button>
            )}
          </div>
        </div>

        {/* 结果列表容器：data-online-state 与 clickFirstCard 兼容 */}
        <div data-online-state={onlineStateAttr}>
          {onlineStateAttr === 'loading' ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <Icon name="refresh" size={26} className="animate-spin text-sky-300" />
              <p className="text-[13px] text-slate-300">
                {hasKeyword ? `正在并行搜索 ${effectiveSourceKeys.length} 个音源，先返回的先显示…` : '正在拉取开放曲库…'}
              </p>
            </div>
          ) : onlineStateAttr === 'error' && visibleTracks.length === 0 ? (
            <div className="py-12 text-center">
              <Icon name="alert" size={26} className="mx-auto text-amber-300" />
              <p className="mt-3 text-[14px] font-semibold text-white">当前选择的音源均暂时不可用</p>
              <p className="mt-1 text-[12px] text-slate-400">可能是网络节点受限或服务波动，可换一批音源重试</p>
              <button type="button" onClick={searchState.reload} className="studio-chip studio-chip-active mt-4">
                <Icon name="refresh" size={13} />
                重新搜索
              </button>
            </div>
          ) : visibleTracks.length === 0 ? (
            <div className="py-14 text-center">
              <Icon name="music-2" size={28} className="mx-auto text-slate-500" />
              <p className="mt-3 text-[14px] font-semibold text-slate-200">
                {hasKeyword ? '没有找到匹配的曲目' : '暂时没拿到推荐曲目'}
              </p>
              <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-slate-500">
                {hasKeyword
                  ? hasKeyword && view === 'open'
                    ? '开放曲库多为英文/CC 作品，中文商业歌名可能搜不到；试试「多源聚合」或英文关键词。'
                    : '可以试试更短的歌手名、英文曲风（如 lofi / ambient），或勾选更多音源。'
                  : '网络恢复后可点击重试。'}
              </p>
              {hasKeyword && view !== 'aggregate' && (
                <button
                  type="button"
                  onClick={() => switchView('aggregate')}
                  className="studio-chip studio-chip-active mt-4"
                >
                  <Icon name="layers" size={13} />
                  切到多源聚合搜「{keyword}」
                </button>
              )}
            </div>
          ) : (
            <div className="studio-results-list">
              {visibleTracks.map((track, index) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  onPlay={playTrackItem}
                  onFavorite={favoriteTrackItem}
                  onMore={(item) => {
                    addOnlineTracks([item])
                    setMenuTrack(item)
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {hasKeyword && visibleTracks.length > 0 && searchState.loading && (
          <p className="mt-3 text-center text-[11.5px] text-sky-300/80">其余音源仍在返回中，结果会自动追加与重排…</p>
        )}
        {hasKeyword && outcomeSummary.failedSources > 0 && visibleTracks.length > 0 && (
          <p className="mt-3 text-center text-[11px] text-slate-500">
            部分音源在当前网络下暂时不可用（悬停顶部音源按钮可查看原因），其余源结果已正常展示。
          </p>
        )}
      </section>

      <TrackMenu track={menuTrack} open={Boolean(menuTrack)} onClose={() => setMenuTrack(null)} />
      <CustomMusicSourcesDialog open={customOpen} onClose={() => setCustomOpen(false)} />
    </div>
  )
}
