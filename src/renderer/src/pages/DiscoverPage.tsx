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
          setError('')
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
          <h1 className="stream-page-heading">影视发现</h1>
          <p className="mt-2 text-body text-text-tertiary" role="status" aria-live="polite">
            {initialLoading ? '正在加载片库…' : `已加载 ${items.length} 部作品`}
            {pageCount > 0 ? ` · 共约 ${pageCount} 页` : ''}
          </p>
          {fallbackSources.length > 0 && !initialLoading && (
            <p className="mt-2 max-w-3xl rounded-control border border-warning/25 bg-warning/10 px-3 py-2 text-caption leading-relaxed text-text-secondary" role="status">
              以下来源暂不支持此分类，当前展示其热门内容：{fallbackSources.slice(0, 3).join('、')}
              {fallbackSources.length > 3 ? ` 等 ${fallbackSources.length} 个` : ''}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <IconButton
            icon="refresh"
            label="刷新"
            variant="plain"
            className="h-11 w-11 rounded-control border border-border-subtle bg-surface text-text-tertiary hover:bg-surface-raised hover:text-text-primary"
            onClick={() => void load(1, true)}
            disabled={loading}
          />
          <IconButton
            icon="search"
            label="搜索"
            variant="plain"
            className="h-11 w-11 rounded-control border border-border-subtle bg-surface text-text-tertiary hover:bg-surface-raised hover:text-text-primary"
            onClick={() => nav('/search')}
          />
        </div>
      </header>

      <section className="discover-filters stream-panel mb-5 p-3 sm:p-4" aria-label="发现筛选">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-body font-semibold text-text-primary">内容分类</h2>
          <span className="text-caption text-text-tertiary">当前：{CATEGORIES.find((item) => item.value === category)?.label}</span>
        </div>
        <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-border-subtle" role="group" aria-label="内容分类">
          {CATEGORIES.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={category === item.value}
              onClick={() => setCategory(item.value)}
              className={cx(
                'min-h-11 shrink-0 border-b-2 px-4 text-body transition',
                category === item.value
                  ? 'border-accent font-semibold text-text-primary'
                  : 'border-transparent text-text-tertiary hover:text-text-primary'
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="mt-3 grid gap-4 border-t border-border-subtle pt-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.4fr)_minmax(0,0.9fr)_auto] lg:items-start">
          <div className="min-w-0">
            <p className="mb-2 text-caption font-semibold text-text-secondary">年份</p>
            <div className="no-scrollbar flex gap-1 overflow-x-auto" role="group" aria-label="年份">
              {YEARS.map((item) => (
                <button
                  key={item || 'all-years'}
                  type="button"
                  aria-pressed={year === item}
                  onClick={() => setYear(item)}
                  className={cx(
                    'min-h-11 shrink-0 rounded-control px-3 text-caption transition',
                    year === item
                      ? 'bg-accent/15 font-medium text-accent-soft'
                      : 'text-text-tertiary hover:bg-surface-raised hover:text-text-primary'
                  )}
                >
                  {item || '全部年份'}
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-0">
            <p className="mb-2 text-caption font-semibold text-text-secondary">地区</p>
            <div className="no-scrollbar flex gap-1 overflow-x-auto" role="group" aria-label="地区">
              {AREAS.map((item) => (
                <button
                  key={item || 'all-areas'}
                  type="button"
                  aria-pressed={area === item}
                  onClick={() => setArea(item)}
                  className={cx(
                    'min-h-11 shrink-0 rounded-control px-3 text-caption transition',
                    area === item
                      ? 'bg-accent/15 font-medium text-accent-soft'
                      : 'text-text-tertiary hover:bg-surface-raised hover:text-text-primary'
                  )}
                >
                  {item || '全部地区'}
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-0">
            <p className="mb-2 text-caption font-semibold text-text-secondary">语言</p>
            <div className="no-scrollbar flex gap-1 overflow-x-auto" role="group" aria-label="语言">
              {LANGS.map((item) => (
                <button
                  key={item || 'all-langs'}
                  type="button"
                  aria-pressed={lang === item}
                  onClick={() => setLang(item)}
                  className={cx(
                    'min-h-11 shrink-0 rounded-control px-3 text-caption transition',
                    lang === item
                      ? 'bg-accent/15 font-medium text-accent-soft'
                      : 'text-text-tertiary hover:bg-surface-raised hover:text-text-primary'
                  )}
                >
                  {item || '全部语言'}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
            <span className="text-caption font-semibold text-text-secondary">排序</span>
            <div className="flex rounded-control border border-border-default bg-surface p-1" role="group" aria-label="结果排序">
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
                    'min-h-11 min-w-[58px] rounded-control px-2.5 text-caption transition',
                    sort === item.value ? 'bg-accent/15 font-medium text-accent-soft' : 'text-text-tertiary hover:text-text-primary'
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <div>
        {initialLoading ? (
          <PosterSkeleton count={12} />
        ) : error ? (
          <EmptyState
            text="内容源暂时无法响应"
            detail={error}
            onRetry={() => void load(1, true)}
            icon="wifi"
          />
        ) : items.length === 0 ? (
          <EmptyState
            text="当前条件下暂无内容"
            detail="调整分类或筛选条件后再试，也可以重试当前片库。"
            onRetry={() => void load(1, true)}
            icon="compass"
            action={
              <button
                type="button"
                className="stream-control min-h-11 border border-border-default bg-surface px-4 text-caption text-text-primary transition hover:border-accent/40"
                onClick={() => nav('/search')}
              >
                搜索片名
              </button>
            }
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
            <div ref={sentinel} className="flex min-h-20 items-center justify-center">
              {loading ? (
                <span className="flex items-center gap-2 text-caption text-text-tertiary" role="status">
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-border-strong border-t-accent" />
                  正在加载更多…
                </span>
              ) : hasMore ? (
                <button
                  type="button"
                  className="stream-control min-h-11 border border-border-default bg-surface px-5 text-body text-text-secondary transition hover:border-accent/40 hover:bg-surface-raised hover:text-text-primary"
                  onClick={() => void load(page + 1, false)}
                >
                  加载更多
                </button>
              ) : (
                <span className={cx('text-caption text-text-disabled', items.length < 12 && 'hidden')}>已经到底了</span>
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
