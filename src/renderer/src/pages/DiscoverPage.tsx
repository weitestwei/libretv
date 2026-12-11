import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { AggregatedItem, BrowseResponse } from '@shared/types'
import PosterCard from '../components/ui/PosterCard'
import Sheet from '../components/ui/Sheet'
import IconButton from '../components/ui/IconButton'
import EmptyState from '../components/EmptyState'
import { PosterSkeleton } from '../components/ui/Skeleton'
import { cx } from '../lib/utils'
import { useAppStore } from '../state/app'

type Category = 'latest' | 'movie' | 'tv' | 'variety' | 'anime' | 'doc'
type Sort = 'new' | 'hot' | 'score'

const CATEGORIES: Array<{ value: Category; label: string }> = [
  { value: 'latest', label: '最新' },
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '剧集' },
  { value: 'variety', label: '综艺' },
  { value: 'anime', label: '动漫' },
  { value: 'doc', label: '纪录片' }
]

const YEARS = ['', '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018']

const AREAS = ['', '中国大陆', '中国香港', '中国台湾', '美国', '日本', '韩国', '英国', '法国', '泰国', '印度']
const LANGS = ['', '国语', '粤语', '英语', '日语', '韩语']

const MAX_PAGES = 30

export default function DiscoverPage(): JSX.Element {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const toast = useAppStore((s) => s.toastShow)
  const [category, setCategory] = useState<Category>(() => {
    const cat = params.get('cat')
    return CATEGORIES.some((c) => c.value === cat) ? (cat as Category) : 'movie'
  })
  const [year, setYear] = useState('')
  const [area, setArea] = useState('')
  const [lang, setLang] = useState('')
  const [sort, setSort] = useState<Sort>('hot')
  const [fallbackSources, setFallbackSources] = useState<string[]>([])

  const [items, setItems] = useState<AggregatedItem[]>([])
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [initialLoading, setInitialLoading] = useState(true)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(true)
  const [pick, setPick] = useState<AggregatedItem | null>(null)

  const seq = useRef(0)
  const sentinel = useRef<HTMLDivElement>(null)
  const loadingRef = useRef(false)

  const load = useCallback(
    async (nextPage: number, replace: boolean): Promise<void> => {
      if (loadingRef.current && !replace) return
      const id = replace ? ++seq.current : seq.current
      loadingRef.current = true
      setLoading(true)
      if (replace) {
        setInitialLoading(true)
        setError('')
      }
      try {
        const res = (await window.libretv.vod.browse({
          category,
          page: nextPage,
          year: year || undefined,
          area: area || undefined,
          lang: lang || undefined,
          sort
        })) as BrowseResponse
        if (id !== seq.current) return

        setPageCount(res.pageCount)
        if (replace) setFallbackSources(res.fallbackSources ?? [])
        setItems((prev) => {
          if (replace) return res.items
          const seen = new Set(prev.map((it) => it.key))
          return [...prev, ...res.items.filter((it) => !seen.has(it.key))]
        })
        const more = res.pageCount > 0 ? nextPage < res.pageCount : res.items.length > 0
        setHasMore(more && nextPage < MAX_PAGES)
        setPage(nextPage)
        if (replace && res.items.length === 0) {
          setError('这一分类暂时没有加载到内容，换个分类或稍后重试')
        }
      } catch (err) {
        if (id !== seq.current) return
        const message = err instanceof Error ? err.message : String(err)
        if (replace) setError(message)
        else toast(`加载更多失败：${message}`, 'error')
        setHasMore(false)
      } finally {
        if (id === seq.current) {
          setLoading(false)
          setInitialLoading(false)
          loadingRef.current = false
        }
      }
    },
    [category, year, area, lang, sort, toast]
  )

  useEffect(() => {
    setItems([])
    setPage(1)
    setPageCount(0)
    setFallbackSources([])
    setHasMore(true)
    loadingRef.current = false
    void load(1, true)
  }, [category, year, area, lang, sort, load])

  // 从首页/搜索页带 ?cat= 跳转时同步分类
  useEffect(() => {
    const cat = params.get('cat')
    if (cat && CATEGORIES.some((c) => c.value === cat) && cat !== category) {
      setCategory(cat as Category)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params])

  // 触底自动加载
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasMore && !loadingRef.current && !initialLoading) {
          void load(page + 1, false)
        }
      },
      { rootMargin: '400px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, loading, page, initialLoading, load])

  const openItem = useCallback(
    (item: AggregatedItem): void => {
      if (item.sources.length > 1) setPick(item)
      else {
        const s = item.sources[0]
        if (s) nav(`/detail/${s.sourceId}/${s.vod.vod_id}`)
      }
    },
    [nav]
  )

  // 按 key 缓存的稳定点击回调：使已 memo 化的 PosterCard 跨重渲染命中浅比较。
  // 翻页追加是本页主要重渲染源（触底加载时旧卡不应集体重渲染）；闭包只捕获 key，
  // 点击经 itemByKeyRef 取最新 item，与旧内联语义一致。换页 replace 时清缓存索引防跨页串扰。
  const itemClickCache = useRef(new Map<string, () => void>())
  const itemByKeyRef = useRef(new Map<string, AggregatedItem>())
  const openItemRef = useRef(openItem)
  openItemRef.current = openItem
  useEffect(() => {
    const byKey = new Map(items.map((it) => [it.key, it]))
    itemByKeyRef.current = byKey
    for (const key of itemClickCache.current.keys()) {
      if (!byKey.has(key)) itemClickCache.current.delete(key)
    }
  }, [items])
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

  return (
    <div className="stream-page">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="stream-kicker mb-1">LIBRARY</p>
          <h1 className="stream-page-heading">发现片库</h1>
          <p className="mt-2 text-xs text-slate-400">
            {initialLoading ? '正在连接各源片库…' : `已加载 ${items.length} 部作品`}
            {pageCount > 0 ? ` · 共约 ${pageCount} 页` : ''}
          </p>
          {fallbackSources.length > 0 && !initialLoading && (
            <p className="mt-1.5 text-[11px] text-amber-300/90" role="status">
              以下来源暂不支持该分类，已按热门内容兜底展示：{fallbackSources.slice(0, 3).join('、')}
              {fallbackSources.length > 3 ? ` 等 ${fallbackSources.length} 个` : ''}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <IconButton icon="refresh" label="刷新" variant="plain" onClick={() => void load(1, true)} disabled={loading} />
          <IconButton icon="search" label="搜索" variant="plain" onClick={() => nav('/search')} />
        </div>
      </header>

      <div className="discover-filters stream-panel mb-6 p-3 sm:p-4">
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="text-[11px] font-semibold text-slate-300">分类</span>
          <span className="text-[10px] text-slate-500">{CATEGORIES.find((item) => item.value === category)?.label}</span>
        </div>
        <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-white/[0.09]">
          {CATEGORIES.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={category === item.value}
              onClick={() => setCategory(item.value)}
              className={cx(
                'min-h-10 shrink-0 border-b-2 px-3 text-xs transition',
                category === item.value
                  ? 'border-accent font-semibold text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="mt-3 grid gap-3 border-t border-white/[0.08] pt-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.4fr)_minmax(0,0.9fr)_auto] lg:items-start">
          <div className="min-w-0">
            <p className="mb-2 text-[11px] font-semibold text-slate-300">年份</p>
            <div className="no-scrollbar flex gap-1 overflow-x-auto">
              {YEARS.map((item) => (
                <button
                  key={item || 'all-years'}
                  type="button"
                  aria-pressed={year === item}
                  onClick={() => setYear(item)}
                  className={cx(
                    'min-h-9 shrink-0 px-2.5 text-[11px] transition',
                    year === item
                      ? 'bg-white/[0.1] font-medium text-white'
                      : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                  )}
                >
                  {item || '全部年份'}
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-0">
            <p className="mb-2 text-[11px] font-semibold text-slate-300">地区</p>
            <div className="no-scrollbar flex gap-1 overflow-x-auto">
              {AREAS.map((item) => (
                <button
                  key={item || 'all-areas'}
                  type="button"
                  aria-pressed={area === item}
                  onClick={() => setArea(item)}
                  className={cx(
                    'min-h-9 shrink-0 px-2.5 text-[11px] transition',
                    area === item
                      ? 'bg-white/[0.1] font-medium text-white'
                      : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                  )}
                >
                  {item || '全部地区'}
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-0">
            <p className="mb-2 text-[11px] font-semibold text-slate-300">语言</p>
            <div className="no-scrollbar flex gap-1 overflow-x-auto">
              {LANGS.map((item) => (
                <button
                  key={item || 'all-langs'}
                  type="button"
                  aria-pressed={lang === item}
                  onClick={() => setLang(item)}
                  className={cx(
                    'min-h-9 shrink-0 px-2.5 text-[11px] transition',
                    lang === item
                      ? 'bg-white/[0.1] font-medium text-white'
                      : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                  )}
                >
                  {item || '全部语言'}
                </button>
              ))}
            </div>
          </div>
          <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
            <span className="text-[11px] font-semibold text-slate-300">排序</span>
            <div className="flex border border-white/[0.12] bg-[#141516] p-0.5">
              {[
                { value: 'hot', label: '最热' },
                { value: 'new', label: '最新' },
                { value: 'score', label: '评分' }
              ].map((item) => (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={sort === item.value}
                  onClick={() => setSort(item.value as Sort)}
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
        </div>
      </div>

      <div>
        {initialLoading ? (
          <PosterSkeleton count={12} />
        ) : items.length === 0 ? (
          <EmptyState
            text="没有加载到内容"
            detail={error || '该分类在当前启用的源里暂时没有结果，可换个分类或到「源管理」检查源状态。'}
            onRetry={() => void load(1, true)}
            icon="compass"
          />
        ) : (
          <>
            <div className="poster-grid mobile-grid">
              {items.map((item) => (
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
            <div ref={sentinel} className="flex h-20 items-center justify-center">
              {loading ? (
                <span className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-600 border-t-accent" />
                  正在加载更多…
                </span>
              ) : hasMore ? (
                <button
                  className="stream-control border border-white/10 bg-white/[0.04] px-4 text-xs text-slate-200 transition hover:border-accent/40 hover:bg-white/[0.08] hover:text-white"
                  onClick={() => void load(page + 1, false)}
                >
                  加载更多
                </button>
              ) : (
                <span className={cx('text-xs text-slate-600', items.length < 12 && 'hidden')}>已经到底了</span>
              )}
            </div>
          </>
        )}
      </div>

      <Sheet
        open={Boolean(pick)}
        onClose={() => setPick(null)}
        title={pick?.name}
        subtitle={pick ? [pick.year, pick.typeName].filter(Boolean).join(' · ') : undefined}
        side="bottom"
      >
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
