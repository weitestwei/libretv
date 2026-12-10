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

  useEffect(() => () => {
    ++seq.current
    activeRequest.current?.cancel()
    activeRequest.current = null
    lastSearched.current = ''
  }, [])

  const doSearch = useCallback(
    async (q: string): Promise<void> => {
      const kw = q.trim()
      if (!kw) return
      const id = ++seq.current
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
          apply(snapshot.response)
        })
        activeRequest.current = request
        const res = await request.promise
        if (id !== seq.current) return
        activeRequest.current = null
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
    [toast]
  )

  useEffect(() => {
    if (!isAndroid && !getTvNavigationEnabled()) inputRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!keyword.trim()) {
      ++seq.current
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
        if (id === seq.current) apply(snapshot.response)
      })
      activeRequest.current = request
      const res = await request.promise
      if (id !== seq.current) return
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

  const okSources = stats.filter((s) => s.ok).length

  return (
    <div className="stream-page">
      <header className="mb-4">
        <p className="stream-kicker mb-1">SEARCH</p>
        <h1 className="stream-page-heading">全源搜索</h1>
      </header>
      <div className="sticky top-0 z-20 -mx-[var(--page-gutter)] border-b border-white/[0.08] bg-[#0c0d0e] px-[var(--page-gutter)] pb-3 pt-1">
        <div className="flex items-center gap-2">
          <div className="flex h-11 min-w-0 flex-1 items-center gap-2.5 border border-white/[0.12] bg-[#141516] px-3.5 transition focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20 sm:px-4">
            <Icon name="search" size={16} className="text-accent-soft" />
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
              placeholder="输入片名、剧集、演员跨源聚合搜索（回车）"
              enterKeyHint="search"
              className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            {input && <IconButton icon="close" label="清空" size={13} variant="ghost" onClick={() => setInput('')} />}
          </div>
          <button
            onClick={() => submit()}
            className="stream-control h-11 shrink-0 border border-accent/60 bg-accent px-5 text-sm font-semibold text-white transition hover:bg-accent-deep active:scale-[0.98]"
          >
            搜索
          </button>
        </div>
      </div>

      {!searched && (
        <div className="mt-5 space-y-6">
          {history.length > 0 && (
            <section className="stream-shelf">
              <div className="mb-3 flex items-center justify-between border-b border-white/[0.08] pb-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Icon name="clock" size={14} className="text-accent-soft" />
                  搜索历史
                </h2>
                <button
                  className="text-xs text-slate-400 transition hover:text-accent-soft"
                  onClick={() => {
                    clearSearchHistory()
                    setHistory([])
                  }}
                >
                  清空
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {history.map((h) => (
                  <span
                    key={h}
                    className="group inline-flex min-h-9 items-center gap-1 border-b border-white/[0.12] py-1.5 pr-1.5 text-[12.5px] text-slate-300 transition hover:border-accent/50"
                  >
                    <button onClick={() => submit(h)} className="max-w-[200px] truncate hover:text-accent-soft">
                      {h}
                    </button>
                    <button
                      aria-label={`删除 ${h}`}
                      className="flex h-5 w-5 items-center justify-center rounded-full text-slate-500 hover:bg-white/10 hover:text-slate-200"
                      onClick={() => {
                        removeSearchHistory(h)
                        setHistory(getSearchHistory())
                      }}
                    >
                      <Icon name="close" size={11} />
                    </button>
                  </span>
                ))}
              </div>
            </section>
          )}

          <section className="stream-shelf">
            <h2 className="mb-3 flex items-center gap-2 border-b border-white/[0.08] pb-2 text-sm font-semibold text-white">
              <Icon name="flame" size={14} className="text-accent-soft" />
              大家都在搜
            </h2>
            <div className="flex flex-wrap gap-2">
              {HOT_WORDS.map((k, idx) => (
                <button
                  key={k}
                  onClick={() => submit(k)}
                  className="inline-flex min-h-9 items-center gap-1.5 border-b border-white/[0.1] px-1.5 py-1.5 text-[12.5px] text-slate-300 transition hover:border-accent/55 hover:text-white"
                >
                  <span className="font-mono text-[10px] font-bold text-accent-soft/80">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  {k}
                </button>
              ))}
            </div>
          </section>

          <section className="flex flex-col justify-between gap-3 border-l-2 border-accent/70 bg-white/[0.025] px-4 py-3 sm:flex-row sm:items-center">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[13.5px] font-semibold text-white">浏览片库</p>
              </div>
              <button
                onClick={() => nav('/discover')}
                className="stream-control flex shrink-0 items-center gap-1.5 border border-accent/50 bg-accent/10 px-3.5 text-xs font-medium text-accent-soft transition hover:bg-accent/20 hover:text-white"
              >
                <Icon name="compass" size={14} />
                去发现
              </button>
            </div>
          </section>
        </div>
      )}

      {loading && items.length === 0 && <PosterSkeleton count={12} className="mt-6" />}

      {!loading && searched && error && (
        <EmptyState text="搜索失败" detail={error} onRetry={() => submit(keyword)} icon="wifi" />
      )}

      {!loading && searched && !error && items.length === 0 && (
        <EmptyState
          text="没有找到相关影片"
          detail="试试更短或更通用的关键词（如“流浪地球”），或检查「源管理」中是否有源被禁用。"
          icon="search"
          action={
            <button
              className="stream-control border border-white/10 bg-white/[0.04] px-4 text-xs text-slate-200"
              onClick={() => nav('/discover')}
            >
              按分类浏览
            </button>
          }
        />
      )}

      {items.length > 0 && (
        <div className="mt-5">
          <div className="stream-panel mb-5 p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex min-w-0 items-center gap-2 text-xs text-slate-400">
                <span className="h-2 w-2 shrink-0 rounded-full bg-accent" />
                <span>
                  聚合到 <strong className="font-semibold text-white">{items.length}</strong> 部影片 ·{' '}
                  {okSources}/{totalSources || stats.length} 个源响应
                  {loading && <span role="status" className="text-accent-soft"> · 继续搜索其他源…</span>}
                  {tookMs > 0 && <span className="text-slate-500"> · 最慢 {tookMs}ms</span>}
                </span>
              </p>
              <div className="flex border border-white/[0.12] bg-[#141516] p-0.5">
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
                      'min-h-8 px-2.5 text-[11px] transition',
                      sort === item.value ? 'bg-accent/20 font-medium text-white' : 'text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {sourceOptions.length > 1 && (
              <div className="no-scrollbar mt-3 flex gap-1 overflow-x-auto border-t border-white/[0.08] pt-3">
                {sourceOptions.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={sourceFilter === option.value}
                    onClick={() => setSourceFilter(option.value)}
                    className={cx(
                      'min-h-9 shrink-0 border-b-2 px-3 text-[11px] transition',
                      sourceFilter === option.value
                        ? 'border-accent font-medium text-white'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {option.label}
                    <span className={cx('ml-1.5 tabular-nums', sourceFilter === option.value ? 'text-accent-soft' : 'text-slate-500')}>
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
                onClick={() => openItem(item)}
              />
            ))}
          </div>

          {visible.length === 0 && (
            <p className="py-10 text-center text-xs text-slate-500">该来源没有更多结果，切换其他来源试试</p>
          )}

          <div className="flex h-20 items-center justify-center">
            {hasMore || loading || loadingMore ? (
              <button
                onClick={() => void loadMore()}
                disabled={loading || loadingMore}
                className={cx(
                  'stream-control border border-white/10 bg-white/[0.04] px-4 text-xs text-slate-200 transition hover:border-accent/40 hover:text-white',
                  (loading || loadingMore) && 'opacity-60'
                )}
              >
                {loading ? '搜索中…' : loadingMore ? '加载中…' : '加载更多'}
              </button>
            ) : (
              <span className="text-[11px] text-slate-600">没有更多了</span>
            )}
          </div>
        </div>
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
              className="flex min-h-12 items-center justify-between border-b border-white/[0.08] px-1 py-3 text-left transition hover:text-white last:border-0"
            >
              <span className="truncate text-[13px] font-medium text-slate-100">{s.sourceName}</span>
                <span className="ml-3 shrink-0 px-2 py-0.5 text-[11px] text-slate-400">
                {String(s.vod.vod_remarks ?? '高清')}
              </span>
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
  const map = new Map(prev.map((it) => [it.key, { ...it, sources: [...it.sources] }]))
  for (const item of next) {
    const existing = map.get(item.key)
    if (!existing) {
      map.set(item.key, { ...item, sources: [...item.sources] })
      continue
    }
    for (const source of item.sources) {
      if (!existing.sources.some((s) => s.sourceId === source.sourceId)) {
        existing.sources.push(source)
      }
    }
    if (!existing.pic) existing.pic = item.pic
    if (!existing.remarks) existing.remarks = item.remarks
  }
  return [...map.values()]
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
