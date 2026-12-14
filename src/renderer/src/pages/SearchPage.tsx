import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { AggregatedItem, SourceStat } from '@shared/types'
import type { SearchPageResponse } from '@shared/search'
import { requestSearchPage, type SearchRequest } from '../lib/searchRequest'
import PosterCard from '../components/ui/PosterCard'
import Sheet from '../components/ui/Sheet'
import Icon from '../components/ui/Icon'
import IconButton from '../components/ui/IconButton'
import EmptyState from '../components/EmptyState'
import { PosterSkeleton } from '../components/ui/Skeleton'
import { addSearchHistory, clearSearchHistory, getSearchHistory, removeSearchHistory } from '../lib/prefs'
import { useAppStore } from '../state/app'
import { isAndroid } from '../mobile/platform'
import { cx } from '../lib/utils'
import { getTvNavigationEnabled } from '../lib/tvMode'

const HOT_WORDS = ['哪吒之魔童闹海', '流浪地球2', '庆余年', '狂飙', '仙逆', '唐探1900', '碟中谍8', '封神第二部']
const DISCOVER_CATEGORIES = [
  { value: 'latest', label: '最新' },
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '剧集' },
  { value: 'variety', label: '综艺' },
  { value: 'anime', label: '动漫' },
  { value: 'doc', label: '纪录片' }
] as const

/** 进度快照节流窗口：窗口内只保留窗口末尾的最新快照，避免每个源回包都全量 setItems。 */
const SNAPSHOT_THROTTLE_MS = 150

type SortMode = 'relevance' | 'year'

export default function SearchPage(): JSX.Element {
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const keyword = params.get('q') ?? ''
  const [input, setInput] = useState(keyword)
  const toast = useAppStore((s) => s.toastShow)

  const [items, setItems] = useState<AggregatedItem[]>([])
  const [stats, setStats] = useState<SourceStat[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [searched, setSearched] = useState(false)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [sourceFilter, setSourceFilter] = useState('all')
  const [sort, setSort] = useState<SortMode>('relevance')
  const [pick, setPick] = useState<AggregatedItem | null>(null)
  const [tookMs, setTookMs] = useState(0)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<string[]>(() => getSearchHistory())
  const inputRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)
  const lastSearched = useRef('')
  const activeRequest = useRef<SearchRequest | null>(null)
  const [totalSources, setTotalSources] = useState(0)
  // 进度快照节流：待刷新快照与窗口定时器，窗口内只保留最新快照后在窗口末尾 apply 一次。
  const pendingSnapshot = useRef<{ id: number; apply: (res: SearchPageResponse) => void; res: SearchPageResponse } | null>(null)
  const snapshotTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // item 级 onClick 缓存：按 key 复用闭包，使 PosterCard 的 memo 浅比较能命中。
  // 闭包按 key 从 itemByKeyRef 取最新 item 再打开，不捕获渲染当次的旧对象快照。
  const itemClickCache = useRef(new Map<string, () => void>())
  const itemByKeyRef = useRef(new Map<string, AggregatedItem>())
  const openItemRef = useRef<(item: AggregatedItem) => void>(() => undefined)

  const cancelPendingSnapshot = useCallback((): void => {
    if (snapshotTimer.current !== null) {
      clearTimeout(snapshotTimer.current)
      snapshotTimer.current = null
    }
    pendingSnapshot.current = null
  }, [])

  const flushPendingSnapshot = useCallback((): void => {
    if (snapshotTimer.current !== null) {
      clearTimeout(snapshotTimer.current)
      snapshotTimer.current = null
    }
    const pending = pendingSnapshot.current
    pendingSnapshot.current = null
    if (pending && pending.id === seq.current) pending.apply(pending.res)
  }, [])

  /** 进度快照合并入口：窗口内只覆盖待刷新快照，窗口末尾统一 apply；已有待处理时不重复起定时器。 */
  const scheduleSnapshot = useCallback(
    (id: number, apply: (res: SearchPageResponse) => void, res: SearchPageResponse): void => {
      pendingSnapshot.current = { id, apply, res }
      if (snapshotTimer.current !== null) return
      snapshotTimer.current = setTimeout(() => {
        snapshotTimer.current = null
        flushPendingSnapshot()
      }, SNAPSHOT_THROTTLE_MS)
    },
    [flushPendingSnapshot]
  )

  useEffect(() => () => {
    ++seq.current
    activeRequest.current?.cancel()
    activeRequest.current = null
    lastSearched.current = ''
    cancelPendingSnapshot()
  }, [cancelPendingSnapshot])

  const doSearch = useCallback(
    async (q: string): Promise<void> => {
      const kw = q.trim()
      if (!kw) return
      const id = ++seq.current
      cancelPendingSnapshot()
      activeRequest.current?.cancel()
      setLoading(true)
      setLoadingMore(false)
      setSearched(true)
      setError('')
      setItems([])
      setStats([])
      setTookMs(0)
      setTotalSources(0)
      setPage(1)
      setHasMore(false)
      setSourceFilter('all')
      setPick(null)
      addSearchHistory(kw)
      setHistory(getSearchHistory())
      const apply = (res: SearchPageResponse): void => {
        if (id !== seq.current) return
        setItems(res.items)
        setStats(res.stats)
        setTookMs(Math.max(0, ...res.stats.map((s) => s.tookMs)))
        setHasMore(res.hasMore)
      }
      try {
        const request = requestSearchPage(window.libretv.vod, kw, 1, (snapshot) => {
          if (id !== seq.current) return
          setTotalSources(snapshot.totalSources)
          scheduleSnapshot(id, apply, snapshot.response)
        })
        activeRequest.current = request
        const res = await request.promise
        if (id !== seq.current) return
        activeRequest.current = null
        // 终局结果立即刷新：清掉待刷新快照，不等节流窗口。
        cancelPendingSnapshot()
        apply(res)
        setTotalSources(res.stats.length)
        if (res.items.length === 0) {
          const dead = res.stats.filter((s) => !s.ok).length
          if (dead > 0 && dead === res.stats.length) toast('所有源都请求失败，请到「源管理」检查源状态', 'error')
          else toast('没有找到相关影片，换个关键词试试')
        }
      } catch (err) {
        if (id !== seq.current) return
        setError(err instanceof Error ? err.message : String(err))
        toast(`搜索失败：${err instanceof Error ? err.message : String(err)}`, 'error')
      } finally {
        if (id === seq.current) {
          activeRequest.current = null
          setLoading(false)
        }
      }
    },
    [toast, cancelPendingSnapshot, flushPendingSnapshot, scheduleSnapshot]
  )

  useEffect(() => {
    if (!isAndroid && !getTvNavigationEnabled()) inputRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!keyword.trim()) {
      ++seq.current
      cancelPendingSnapshot()
      activeRequest.current?.cancel()
      activeRequest.current = null
      lastSearched.current = ''
      setInput('')
      setItems([])
      setStats([])
      setLoading(false)
      setLoadingMore(false)
      setSearched(false)
      setHasMore(false)
    } else if (lastSearched.current !== keyword) {
      lastSearched.current = keyword
      setInput(keyword)
      void doSearch(keyword)
    }
  }, [keyword, doSearch])

  const submit = (q?: string): void => {
    const value = (q ?? input).trim()
    if (!value) return
    lastSearched.current = value
    setInput(value)
    setParams({ q: value })
    void doSearch(value)
  }

  const loadMore = async (): Promise<void> => {
    if (loading || loadingMore || activeRequest.current || !hasMore || !keyword) return
    cancelPendingSnapshot()
    const id = seq.current
    const nextPage = page + 1
    const baseItems = items
    const baseStats = stats
    const apply = (res: SearchPageResponse): void => {
      if (id !== seq.current) return
      // 每次都是当前页累计快照，始终与翻页前的基线合并，避免重复增加统计。
      const merged = mergeSearchPage(baseItems, baseStats, res)
      setItems(merged.items)
      setStats(merged.stats)
      setHasMore(merged.hasMore)
    }
    setLoadingMore(true)
    try {
      const request = requestSearchPage(window.libretv.vod, keyword.trim(), nextPage, (snapshot) => {
        if (id === seq.current) scheduleSnapshot(id, apply, snapshot.response)
      })
      activeRequest.current = request
      const res = await request.promise
      if (id !== seq.current) return
      cancelPendingSnapshot()
      apply(res)
      setPage(nextPage)
    } catch (err) {
      if (id !== seq.current) return
      toast(`加载更多失败：${err instanceof Error ? err.message : String(err)}`, 'error')
      setHasMore(false)
    } finally {
      if (id === seq.current) {
        activeRequest.current = null
        setLoadingMore(false)
      }
    }
  }

  const visible = useMemo(() => {
    let list = items
    if (sourceFilter !== 'all') {
      list = items.filter((item) => item.sources.some((s) => s.sourceId === sourceFilter))
    }
    if (sort === 'year') {
      list = [...list].sort((a, b) => Number(b.year ?? 0) - Number(a.year ?? 0))
    }
    return list
  }, [items, sourceFilter, sort])

  const sourceOptions = useMemo(
    () => [
      { value: 'all', label: '全部', count: items.length },
      ...stats
        .filter((s) => s.count > 0)
        .map((s) => ({ value: s.sourceId, label: s.sourceName, count: s.count }))
    ],
    [items.length, stats]
  )

  const openItem = (item: AggregatedItem): void => {
    if (item.sources.length > 1) setPick(item)
    else {
      const s = item.sources[0]
      if (s) nav(`/detail/${s.sourceId}/${s.vod.vod_id}`)
    }
  }
  openItemRef.current = openItem

  // 按 item.key 缓存的点击回调：引用跨渲染稳定，PosterCard memo 浅比较得以命中。
  // 闭包只捕获 key，点击时从 itemByKeyRef 取最新 item 后再打开 — 与改造前每次渲染捕获当次 item 语义等价，
  // 且新快照补入源后不会打开到旧对象快照。
  const clickForItem = (item: AggregatedItem): (() => void) => {
    const cache = itemClickCache.current
    let fn = cache.get(item.key)
    if (!fn) {
      const key = item.key
      fn = () => {
        const current = itemByKeyRef.current.get(key)
        if (current) openItemRef.current(current)
      }
      cache.set(key, fn)
    }
    return fn
  }

  // 同步最新 item 索引并清理已离开结果集的回调缓存，避免跨关键词累积。
  useEffect(() => {
    const byKey = new Map(items.map((it) => [it.key, it]))
    itemByKeyRef.current = byKey
    for (const key of itemClickCache.current.keys()) {
      if (!byKey.has(key)) itemClickCache.current.delete(key)
    }
  }, [items])

  const okSources = stats.filter((s) => s.ok).length
  const failedSources = stats.length - okSources
  const allSourcesFailed = stats.length > 0 && okSources === 0
  const noAvailableSources = stats.length === 0 && totalSources === 0

  return (
    <div className="stream-page">
      <header className="mb-5">
        <h1 className="stream-page-heading">影视搜索</h1>
        <p className="mt-2 text-body text-text-tertiary">搜索已启用的内容源，结果按作品聚合显示。</p>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
        className="sticky top-0 z-20 -mx-[var(--page-gutter)] border-b border-border-subtle bg-canvas/95 px-[var(--page-gutter)] pb-3 pt-1"
      >
        <div className="flex items-center gap-2">
          <div className="stream-control flex h-12 min-w-0 flex-1 items-center gap-2.5 border border-border-default bg-surface px-3.5 shadow-elevation-1 transition-all duration-control ease-cinema focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20 focus-within:shadow-elevation-2 sm:px-4">
            <Icon name="search" size={17} className="shrink-0 text-accent-soft" />
            <input
              ref={inputRef}
              data-app-search="video"
              type="text"
              aria-label="搜索影视内容"
              autoComplete="off"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="搜索片名、剧集或演员"
              enterKeyHint="search"
              className="!bg-transparent min-w-0 flex-1 border-0 p-0 text-body text-text-primary placeholder:text-text-disabled focus:outline-none"
            />
            {input && (
              <IconButton
                icon="close"
                label="清空搜索词"
                size={14}
                variant="ghost"
                type="button"
                className="h-11 w-11 min-h-11 min-w-11 rounded-control"
                onClick={() => setInput('')}
              />
            )}
          </div>
          <button
            type="submit"
            className="stream-control min-h-12 shrink-0 border border-accent bg-accent px-5 text-sm font-semibold text-ink-1000 transition hover:bg-accent-deep active:scale-[0.98]"
          >
            搜索
          </button>
        </div>
      </form>

      {!searched && (
        <div className="mt-5 space-y-4">
          {history.length > 0 && (
            <section className="stream-panel p-4 sm:p-5" aria-labelledby="search-history-heading">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 id="search-history-heading" className="flex items-center gap-2 text-title font-semibold text-text-primary">
                  <Icon name="clock" size={16} className="text-accent-soft" />
                  搜索历史
                </h2>
                <button
                  type="button"
                  className="stream-control min-h-11 shrink-0 px-3 text-caption text-text-tertiary transition hover:text-text-primary"
                  onClick={() => {
                    clearSearchHistory()
                    setHistory([])
                  }}
                >
                  清空历史
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {history.map((h) => (
                  <span key={h} className="inline-flex min-h-11 items-center gap-1 rounded-control border border-border-subtle bg-surface pl-3 transition hover:border-accent/40">
                    <button
                      type="button"
                      onClick={() => submit(h)}
                      className="min-h-11 max-w-[200px] truncate py-2 text-body text-text-secondary hover:text-text-primary"
                    >
                      {h}
                    </button>
                    <button
                      type="button"
                      aria-label={`删除 ${h}`}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control text-text-tertiary transition hover:bg-surface-raised hover:text-text-primary"
                      onClick={() => {
                        removeSearchHistory(h)
                        setHistory(getSearchHistory())
                      }}
                    >
                      <Icon name="close" size={13} />
                    </button>
                  </span>
                ))}
              </div>
            </section>
          )}

          <section className="stream-panel p-4 sm:p-5" aria-labelledby="popular-searches-heading">
            <h2 id="popular-searches-heading" className="mb-3 flex items-center gap-2 text-title font-semibold text-text-primary">
              <Icon name="flame" size={16} className="text-accent-soft" />
              大家都在搜
            </h2>
            <div className="flex flex-wrap gap-2">
              {HOT_WORDS.map((k, idx) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => submit(k)}
                  className="inline-flex min-h-11 items-center gap-2 rounded-control border border-border-subtle bg-surface px-3 text-body text-text-secondary transition hover:border-accent/40 hover:text-text-primary"
                >
                  <span className="font-mono text-[11px] font-semibold text-accent-soft/80">{String(idx + 1).padStart(2, '0')}</span>
                  {k}
                </button>
              ))}
            </div>
          </section>

          <section className="stream-panel p-4 sm:p-5" aria-labelledby="discover-categories-heading">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="discover-categories-heading" className="text-title font-semibold text-text-primary">按分类浏览</h2>
                <p className="mt-1 text-caption text-text-tertiary">从片库分类、年份、地区和语言中继续发现</p>
              </div>
              <button
                type="button"
                onClick={() => nav('/discover')}
                className="stream-control min-h-11 shrink-0 border border-accent/40 bg-accent/10 px-3.5 text-caption font-medium text-accent-soft transition hover:bg-accent/20"
              >
                全部筛选
                <Icon name="chevron-right" size={14} className="ml-1 inline" />
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {DISCOVER_CATEGORIES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => nav(`/discover?cat=${item.value}`)}
                  className="stream-control min-h-11 border border-border-subtle bg-surface px-4 text-body text-text-secondary transition hover:border-accent/40 hover:text-text-primary"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {loading && items.length === 0 && <PosterSkeleton count={12} className="mt-6" />}

      {!loading && searched && error && items.length > 0 && (
        <div className="stream-panel mt-5 flex flex-wrap items-center justify-between gap-3 border border-warning/30 bg-warning/10 p-4 text-body text-text-secondary" role="status">
          <p className="min-w-0 flex-1">搜索未能完整完成，已保留目前收到的结果。{error}</p>
          <button
            type="button"
            className="stream-control min-h-11 shrink-0 border border-border-default bg-surface px-4 text-caption text-text-primary transition hover:border-accent/40"
            onClick={() => submit(keyword)}
          >
            重试搜索
          </button>
        </div>
      )}

      {!loading && searched && items.length === 0 && (error || allSourcesFailed || noAvailableSources) && (
        <EmptyState
          text={noAvailableSources && !error ? '没有可用的内容源' : '内容源暂时无法响应'}
          detail={
            error ||
            (allSourcesFailed
              ? '当前启用的内容源均未能响应，请到「源管理」检查来源状态后重试。'
              : '当前没有可用的内容源，请到「源管理」启用来源后重试。')
          }
          onRetry={() => submit(keyword)}
          icon="wifi"
          action={
            <button
              type="button"
              className="stream-control min-h-11 border border-border-default bg-surface px-4 text-caption text-text-primary transition hover:border-accent/40"
              onClick={() => nav('/discover')}
            >
              按分类浏览
            </button>
          }
        />
      )}

      {!loading && searched && !error && !allSourcesFailed && !noAvailableSources && items.length === 0 && (
        <EmptyState
          text="没有找到相关影片"
          detail={
            failedSources > 0
              ? `已收到 ${okSources} 个内容源的响应，另有 ${failedSources} 个未响应。换个关键词或检查「源管理」。`
              : '试试更短或更通用的关键词（如“流浪地球”），也可以按分类浏览。'
          }
          icon="search"
          action={
            <button
              type="button"
              className="stream-control min-h-11 border border-border-default bg-surface px-4 text-caption text-text-primary transition hover:border-accent/40"
              onClick={() => nav('/discover')}
            >
              按分类浏览
            </button>
          }
        />
      )}

      {items.length > 0 && (
        <section className="mt-5" aria-label="搜索结果">
          <div className="stream-panel mb-4 p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-title font-semibold text-text-primary">搜索结果</h2>
                <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-caption text-text-tertiary" role="status" aria-live="polite">
                  <span>已聚合 <strong className="font-semibold text-text-primary">{items.length}</strong> 部影片</span>
                  <span aria-hidden="true">·</span>
                  <span>{okSources}/{totalSources || stats.length} 个源响应</span>
                  {loading && <span className="text-accent-soft">· 正在汇总其他内容源</span>}
                  {tookMs > 0 && <span>· 最慢 {tookMs} ms</span>}
                </p>
              </div>
              <div className="flex rounded-control border border-border-default bg-surface p-1" role="group" aria-label="结果排序">
                {[
                  { value: 'relevance', label: '相关度' },
                  { value: 'year', label: '年份' }
                ].map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={sort === item.value}
                    onClick={() => setSort(item.value as SortMode)}
                    className={cx(
                      'min-h-11 min-w-[76px] rounded-control px-3 text-caption transition',
                      sort === item.value ? 'bg-accent/15 font-medium text-accent-soft' : 'text-text-tertiary hover:text-text-primary'
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {sourceOptions.length > 1 && (
              <div className="no-scrollbar mt-3 flex gap-1 overflow-x-auto border-t border-border-subtle pt-3" role="group" aria-label="按内容源筛选">
                {sourceOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={sourceFilter === option.value}
                    onClick={() => setSourceFilter(option.value)}
                    className={cx(
                      'min-h-11 shrink-0 border-b-2 px-3 text-caption transition',
                      sourceFilter === option.value
                        ? 'border-accent font-medium text-text-primary'
                        : 'border-transparent text-text-tertiary hover:text-text-primary'
                    )}
                  >
                    {option.label}
                    <span className={cx('ml-1.5 tabular-nums', sourceFilter === option.value ? 'text-accent-soft' : 'text-text-disabled')}>
                      {option.count}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="poster-grid mobile-grid">
            {visible.map((item) => (
              <PosterCard
                key={item.key}
                title={item.name}
                pic={item.pic}
                meta={[item.year, item.typeName].filter(Boolean).join(' · ')}
                remarks={item.remarks}
                badge={item.sources.length > 1 ? `${item.sources.length} 源` : undefined}
                onClick={clickForItem(item)}
              />
            ))}
          </div>

          {visible.length === 0 && (
            <div className="stream-panel mt-4 flex flex-wrap items-center justify-center gap-3 p-4 text-center">
              <p className="text-body text-text-tertiary">当前内容源没有匹配结果</p>
              <button
                type="button"
                className="stream-control min-h-11 border border-border-default bg-surface px-4 text-caption text-text-primary transition hover:border-accent/40"
                onClick={() => setSourceFilter('all')}
              >
                显示全部来源
              </button>
            </div>
          )}

          <div className="flex min-h-20 items-center justify-center">
            {hasMore || loading || loadingMore ? (
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loading || loadingMore}
                className={cx(
                  'stream-control min-h-11 border border-border-default bg-surface px-5 text-body text-text-secondary transition hover:border-accent/40 hover:text-text-primary',
                  (loading || loadingMore) && 'opacity-60'
                )}
              >
                {loading ? '搜索中…' : loadingMore ? '加载中…' : '加载更多'}
              </button>
            ) : (
              <span className="text-caption text-text-disabled">没有更多结果</span>
            )}
          </div>
        </section>
      )}

      <Sheet
        open={Boolean(pick)}
        onClose={() => setPick(null)}
        title={pick?.name}
        subtitle={pick ? [pick.year, pick.typeName].filter(Boolean).join(' · ') : undefined}
        side="bottom"
      >
        <p className="mb-2 text-[11px] text-slate-500">选择播放来源</p>
        <div className="flex flex-col pb-2">
          {pick?.sources.map((s) => (
            <button
              key={s.sourceId}
              onClick={() => {
                setPick(null)
                nav(`/detail/${s.sourceId}/${s.vod.vod_id}`)
              }}
              className="flex min-h-12 items-center justify-between gap-3 border-b border-border-subtle px-2 py-3 text-left transition hover:bg-surface-raised last:border-0"
            >
              <span className="truncate text-body font-medium text-text-primary">{s.sourceName}</span>
              {s.vod.vod_remarks != null && String(s.vod.vod_remarks).trim() !== '' && (
                <span className="shrink-0 text-caption text-text-tertiary">{String(s.vod.vod_remarks).trim()}</span>
              )}
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  )
}

export function mergeSearchPage(
  prevItems: AggregatedItem[], prevStats: SourceStat[], response: SearchPageResponse
): { items: AggregatedItem[]; stats: SourceStat[]; hasMore: boolean } {
  const items = mergeItems(prevItems, response.items)
  const previous = new Map(prevItems.map((item) => [item.key, item.sources.length]))
  // 元数据缺失且后端分页历史已过期时，页面仍能识别重复页，停止无效翻页。
  const added = items.some((item) => item.sources.length > (previous.get(item.key) ?? 0))
  return { items, stats: mergeStats(prevStats, response.stats), hasMore: response.hasMore && added }
}

export function mergeItems(prev: AggregatedItem[], next: AggregatedItem[]): AggregatedItem[] {
  // 引用稳定：内容未变的项直接复用 prev 对象（下游 PosterCard/list memo 浅比较）；仅当真正补入新源
  // 或补齐 pic/remarks 时才新建对象。已合并集合用 key Map 查找（同时缓存各 key 的 sourceId Set 避免 O(n²)）。
  const merged = new Map<string, AggregatedItem>()
  const sourceIdsByKey = new Map<string, Set<string>>()
  for (const it of prev) {
    merged.set(it.key, it)
    sourceIdsByKey.set(it.key, new Set(it.sources.map((s) => s.sourceId)))
  }
  for (const item of next) {
    const existing = merged.get(item.key)
    if (!existing) {
      merged.set(item.key, item)
      sourceIdsByKey.set(item.key, new Set(item.sources.map((s) => s.sourceId)))
      continue
    }
    const seen = sourceIdsByKey.get(item.key)!
    const addedSources = item.sources.filter((s) => !seen.has(s.sourceId))
    if (addedSources.length === 0 && (existing.pic || !item.pic) && (existing.remarks || !item.remarks)) {
      // 无任何变化：保持 prev 引用。
      continue
    }
    for (const s of addedSources) seen.add(s.sourceId)
    merged.set(item.key, {
      ...existing,
      sources: addedSources.length > 0 ? [...existing.sources, ...addedSources] : existing.sources,
      pic: existing.pic || item.pic,
      remarks: existing.remarks || item.remarks
    })
  }
  const out = [...merged.values()]
  // 内容完全无变化时返回原数组引用，避免上层 setItems 触发无谓渲染（翻页尾部重复快照等场景常见）。
  if (out.length === prev.length && out.every((it, i) => it === prev[i])) return prev
  return out
}

export function mergeStats(prev: SourceStat[], next: SourceStat[]): SourceStat[] {
  const map = new Map(prev.map((s) => [s.sourceId, { ...s }]))
  for (const stat of next) {
    const existing = map.get(stat.sourceId)
    if (existing) {
      existing.count += stat.count
      existing.tookMs = Math.max(existing.tookMs, stat.tookMs)
      existing.ok = existing.ok || stat.ok
      existing.error = existing.error ?? stat.error
    } else {
      map.set(stat.sourceId, { ...stat })
    }
  }
  return [...map.values()]
}
