/**
 * 内容目录：分类浏览 / 首页榜单 / 分页搜索。
 *
 * 苹果CMS 只是「事实上的通用协议」，不同源对分类参数的支持差异很大：
 * - 支持 t=分类ID 的源走真实分类浏览；
 * - 不支持或分类匹配失败的源，退化为该分类的热词搜索（保证首页/发现页不空）。
 * 结果统一做 10 分钟 TTL 缓存，避免首页每次进入都打一轮源站。
 */
import type {
  AggregatedItem,
  AppSettings,
  BrowseResponse,
  CacheStats,
  CmsClass,
  HomeResponse,
  SourceConfig,
  SourceSearchResult,
  SourceStat,
  VodItem,
  VodPage
} from '@shared/types'
import { aggregateResults } from './aggregator'
import { cmsBrowse, cmsClasses, cmsDetail, cmsSearch } from './cms'
import { catalogSourceKey } from './catalogSourceKey'
import { dyxiaBrowsePage, dyxiaDetail, dyxiaHome } from './dyxiaApi'
import { isDyxiaSource } from '@shared/dyxia'
import type { SearchPageResponse } from '@shared/search'
import { CatalogSearch, type SearchCatalogOptions } from './catalogSearch'
export type { SearchCatalogOptions } from './catalogSearch'

export type CatalogCategory = 'latest' | 'movie' | 'tv' | 'variety' | 'anime' | 'doc'
export type SortMode = 'new' | 'hot' | 'score'

export interface CategoryMeta {
  id: CatalogCategory
  label: string
  keyword: string
  hints: string[]
}

/** 最新分类回退热词：按当前年份生成，避免硬编码年份随时间失效 */
function latestKeyword(): string {
  return String(new Date().getFullYear())
}

export const CATEGORIES: CategoryMeta[] = [
  { id: 'latest', label: '最新更新', keyword: latestKeyword(), hints: [] },
  { id: 'movie', label: '电影', keyword: '电影', hints: ['电影'] },
  {
    id: 'tv',
    label: '电视剧',
    keyword: '电视剧',
    hints: ['电视剧', '连续剧', '国产剧', '港剧', '台剧', '日剧', '韩剧', '美剧', '海外剧', '欧美剧', '短剧']
  },
  { id: 'variety', label: '综艺', keyword: '综艺', hints: ['综艺', '真人秀', '选秀', '脱口秀'] },
  { id: 'anime', label: '动漫', keyword: '动漫', hints: ['动漫', '动画', '番剧'] },
  { id: 'doc', label: '纪录片', keyword: '纪录片', hints: ['纪录片', '记录片', '纪实'] }
]

const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.id, c]))

const BROWSE_TTL = 10 * 60 * 1000
const HOME_TTL = 10 * 60 * 1000
const CLASS_TTL = 30 * 60 * 1000
const EMPTY_CLASS_TTL = 5 * 60 * 1000

/** 单个源在一次聚合里的总预算（含分类探测与回退搜索），避免一个死源拖住整页 */
const SOURCE_BUDGET_MS = 6000
/** 失败的源进入冷却，后续聚合只给很短的试探窗口；成功一次立即恢复 */
const SOURCE_COOLDOWN_MS = 5 * 60 * 1000
const SOURCE_COOLDOWN_BUDGET_MS = 1500

interface SourceHealth {
  cooldownUntil: number
}

const sourceHealth = new Map<string, SourceHealth>()

/** 冷却中的源只给 1.5s 试探窗口：能快速恢复就恢复，卡住也不再拖慢整页 */
function sourceBudget(sourceId: string, settings: AppSettings, force = false): number {
  const base = Math.min(settings.requestTimeoutMs, SOURCE_BUDGET_MS)
  if (force) return base
  const health = sourceHealth.get(sourceId)
  if (health && health.cooldownUntil > Date.now()) return Math.min(base, SOURCE_COOLDOWN_BUDGET_MS)
  return base
}

function markSourceDown(id: string): void {
  const existing = sourceHealth.get(id)
  // 冷却期内的试探失败不延长冷却：否则 1.5s 的短窗口会让「只是有点慢」的源永远出不来
  if (existing && existing.cooldownUntil > Date.now()) return
  sourceHealth.set(id, { cooldownUntil: Date.now() + SOURCE_COOLDOWN_MS })
}

/** 手动测活成功或修改源地址后恢复该源，不必等冷却结束 */
export function markSourceHealthy(id: string): void {
  sourceHealth.delete(id)
}

interface CacheEntry {
  expires: number
  value: unknown
}

const cache = new Map<string, CacheEntry>()
const classCache = new Map<string, CacheEntry>()
const homeInflight = new Map<string, Promise<HomeResponse>>()
/** 详情在途请求：同一 (源, vodId) 并发只回源一次 */
const detailInflight = new Map<string, Promise<VodItem>>()
/** clear 退休所有旧任务，包括尚未开始的排队 worker。 */
let cacheGeneration = 0
let hits = 0
let misses = 0
const search = new CatalogSearch(
  (source, settings) => sourceBudget(source.id, settings),
  (source, ok) => { if (ok) markSourceHealthy(source.id); else markSourceDown(source.id) }
)

export function getCacheStats(): CacheStats {
  let bytes = 0
  for (const entry of cache.values()) {
    try {
      bytes += JSON.stringify(entry.value).length
    } catch {
      /* ignore */
    }
  }
  const searchStats = search.stats()
  return {
    entries: cache.size + classCache.size + searchStats.entries,
    bytes: bytes + searchStats.bytes,
    hits: hits + searchStats.hits,
    misses: misses + searchStats.misses
  }
}

export function clearCatalogCache(): void {
  cacheGeneration++
  cache.clear()
  classCache.clear()
  sourceHealth.clear()
  homeInflight.clear()
  detailInflight.clear()
  search.clear()
  hits = 0
  misses = 0
}

function getCached<T>(key: string): T | null {
  const entry = cache.get(key)
  if (!entry) {
    misses++
    return null
  }
  if (entry.expires < Date.now()) {
    cache.delete(key)
    misses++
    return null
  }
  hits++
  return entry.value as T
}

function setCached<T>(key: string, value: T, generation: number, ttl = BROWSE_TTL): T {
  // 旧调用仍可向原调用者返回结果，但不能复活已经清空的缓存。
  if (generation !== cacheGeneration) return value
  cache.set(key, { expires: Date.now() + ttl, value })
  // 粗暴但有效的容量控制
  if (cache.size > 80) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return value
}

/** 把分类名匹配到源站 type_id；电影需排除动漫/纪录/综艺等干扰项 */
export function matchTypeId(classes: CmsClass[], category: CatalogCategory): string | null {
  const meta = CATEGORY_MAP.get(category)
  if (!meta) return null
  if (category === 'latest') return null

  const isMovie = (name: string): boolean =>
    name.includes('电影') ||
    (name.endsWith('片') &&
      !/(动漫|动画|纪录|记录|综艺|专题|预告|解说|剧|片花|短视频)/.test(name))

  for (const cls of classes) {
    const name = cls.name.trim()
    if (!name) continue
    if (category === 'movie' && isMovie(name)) return cls.id
    if (category !== 'movie' && meta.hints.some((hint) => name.includes(hint))) return cls.id
  }
  return null
}

function sortParam(sort: SortMode): string {
  if (sort === 'hot') return 'vod_hits'
  if (sort === 'score') return 'vod_score'
  return 'vod_time'
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  const queue = [...items]
  const size = Math.max(1, Math.min(limit, items.length))
  async function run(): Promise<void> {
    while (queue.length > 0) {
      const item = queue.shift()!
      results.push(await worker(item))
    }
  }
  await Promise.all(Array.from({ length: size }, run))
  return results
}

function cmsOpts(
  settings: AppSettings,
  deadline?: number
): { timeoutMs: number; defaultUa: string; deadline?: number } {
  return {
    timeoutMs: settings.requestTimeoutMs,
    defaultUa: settings.defaultUserAgent,
    ...(deadline !== undefined ? { deadline } : {})
  }
}

async function loadClasses(
  source: SourceConfig,
  settings: AppSettings,
  generation: number,
  deadline?: number,
  force = false
): Promise<CmsClass[]> {
  const key = `classes:${catalogSourceKey([source], settings.defaultUserAgent)}`
  const cached = generation === cacheGeneration ? classCache.get(key) : undefined
  if (!force && cached && cached.expires > Date.now()) {
    hits++
    return cached.value as CmsClass[]
  }
  let classes: CmsClass[]
  try {
    classes = await cmsClasses(source, cmsOpts(settings, deadline))
  } catch {
    classes = []
  }
  if (generation === cacheGeneration) {
    classCache.set(key, {
      expires: Date.now() + (classes.length > 0 ? CLASS_TTL : EMPTY_CLASS_TTL),
      value: classes
    })
  }
  return classes
}

interface SourceBrowse {
  source: SourceConfig
  result: SourceSearchResult
  page: VodPage
  /** 本源本次是否走了热词兜底（分类浏览未命中） */
  fallback?: boolean
}

async function browseOneSource(
  source: SourceConfig,
  category: CatalogCategory,
  page: number,
  year: string,
  sort: SortMode,
  settings: AppSettings,
  budgetMs: number,
  generation: number,
  filters: { area?: string; lang?: string } = {}
): Promise<SourceBrowse> {
  const started = Date.now()
  const deadline = started + budgetMs
  const opts = cmsOpts(settings, deadline)
  const meta = CATEGORY_MAP.get(category)!
  const order = sortParam(sort)
  let vodPage: VodPage | null = null
  let error: string | undefined

  if (isDyxiaSource(source)) {
    try {
      if (category === 'latest') {
        const home = await dyxiaHome(source, { timeoutMs: budgetMs })
        vodPage = dyxiaBrowsePage(home, 'latest', page)
      } else {
        vodPage = { items: [], page, pageCount: 0, total: 0, classes: [] }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      vodPage = { items: [], page, pageCount: 0, total: 0, classes: [] }
    }
    const tookMs = Date.now() - started
    return {
      source,
      page: vodPage,
      result: { sourceId: source.id, sourceName: source.name, api: source.routeLogic ?? '', items: vodPage.items, error, tookMs }
    }
  }

  try {
    if (category !== 'latest') {
      const classes = await loadClasses(source, settings, generation, deadline)
      const typeId = matchTypeId(classes, category)
      if (typeId) {
        vodPage = await cmsBrowse(source, { typeId, page, year, area: filters.area, lang: filters.lang, order }, opts)
      }
    } else {
      vodPage = await cmsBrowse(source, { page, year, area: filters.area, lang: filters.lang, order }, opts)
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }

  // 分类不被支持 / 返回空：退回热词搜索，保证内容不空（预算耗尽时会立即失败）
  let usedFallback = false
  if (!vodPage || vodPage.items.length === 0) {
    try {
      const items = await cmsSearch(source, meta.keyword, page, opts)
      vodPage = { items, page, pageCount: 0, total: 0, classes: vodPage?.classes ?? [] }
      error = undefined
      usedFallback = items.length > 0
    } catch (err) {
      error = error ?? (err instanceof Error ? err.message : String(err))
      vodPage = vodPage ?? { items: [], page, pageCount: 0, total: 0, classes: [] }
    }
  }

  const tookMs = Date.now() - started
  return {
    source,
    page: vodPage,
    fallback: usedFallback,
    result: {
      sourceId: source.id,
      sourceName: source.name,
      api: source.api,
      items: vodPage.items,
      error,
      tookMs
    }
  }
}

/** 退回热词搜索前标注来源：分类浏览未命中时，界面应能告知用户这是兜底结果而非真实分类 */
export interface BrowseOptions {
  category: CatalogCategory
  page?: number
  year?: string
  area?: string
  lang?: string
  sort?: SortMode
}

export async function browseCatalog(
  settings: AppSettings,
  sources: SourceConfig[],
  options: BrowseOptions,
  force = false
): Promise<BrowseResponse> {
  const category = CATEGORY_MAP.has(options.category) ? options.category : 'latest'
  const page = Math.max(1, options.page ?? 1)
  const year = options.year ?? ''
  const area = options.area ?? ''
  const lang = options.lang ?? ''
  const sort = options.sort ?? 'new'
  const generation = cacheGeneration
  const fingerprint = catalogSourceKey(sources, settings.defaultUserAgent)

  if (sources.length === 0) {
    return { items: [], page, pageCount: 0, total: 0, stats: [], cached: false }
  }

  const key = `browse:${category}:${page}:${year}:${area}:${lang}:${sort}:${fingerprint}`
  if (!force) {
    const cached = getCached<BrowseResponse>(key)
    if (cached) return { ...cached, cached: true }
  }

  const results = await mapLimit(sources, settings.searchConcurrency, (source) =>
    browseOneSource(
      source,
      category,
      page,
      year,
      sort,
      settings,
      sourceBudget(source.id, settings, force),
      generation,
      { area: area || undefined, lang: lang || undefined }
    )
  )

  // 失败一次进入 5 分钟冷却，成功一次立即恢复；旧代际不改变 clear 后的健康状态。
  if (generation === cacheGeneration) {
    for (const r of results) {
      if (r.result.error) markSourceDown(r.source.id)
      else markSourceHealthy(r.source.id)
    }
  }

  const stats: SourceStat[] = results.map((r) => ({
    sourceId: r.source.id,
    sourceName: r.source.name,
    count: r.result.items.length,
    tookMs: r.result.tookMs,
    ok: !r.result.error,
    error: r.result.error
  }))

  const pageCounts = results.map((r) => r.page.pageCount).filter((n) => n > 0)
  const totals = results.map((r) => r.page.total).filter((n) => n > 0)
  const fallbackSources = results.filter((r) => r.fallback).map((r) => r.source.name)

  const response: BrowseResponse = {
    items: aggregateResults(results.map((r) => r.result)),
    page,
    pageCount: pageCounts.length > 0 ? Math.max(...pageCounts) : 0,
    total: totals.length > 0 ? Math.max(...totals) : 0,
    stats,
    cached: false,
    ...(fallbackSources.length > 0 ? { fallbackSources } : {})
  }
  // 首页第一页的空结果通常是网络抖动/源站临时失败，不缓存，方便下一次自动重试；
  // 翻页到底产生的空页仍然缓存，避免重复请求。
  return response.items.length > 0 || page > 1 ? setCached(key, response, generation) : response
}

/** 分页搜索：渐进快照、整体预算、短期缓存及按订阅者取消的在途合并。 */
export function searchCatalog(
  settings: AppSettings,
  sources: SourceConfig[],
  keyword: string,
  page = 1,
  options: SearchCatalogOptions = {}
): Promise<SearchPageResponse> {
  return search.search(settings, sources, keyword, page, options)
}

/** 首页卡片只需要展示字段；把每源的完整 vod 对象裁掉播放串，减少首屏 JSON 体积 */
const HOME_VOD_FIELDS = ['vod_id', 'vod_name', 'vod_pic', 'vod_remarks', 'vod_year', 'type_name'] as const

function compactHomeItem(item: AggregatedItem): AggregatedItem {
  return {
    ...item,
    sources: item.sources.map((source, index) => {
      const vod: Record<string, unknown> = {}
      for (const field of HOME_VOD_FIELDS) {
        const value = source.vod[field]
        if (value !== undefined && value !== null && value !== '') vod[field] = value
      }
      // Hero 需要一小段简介；只给首个源保留，且截断
      if (index === 0 && typeof source.vod.vod_content === 'string' && source.vod.vod_content.trim()) {
        vod.vod_content = source.vod.vod_content.trim().slice(0, 240)
      }
      return { ...source, vod: vod as unknown as typeof source.vod }
    })
  }
}

function dyxiaAggregated(source: SourceConfig, vod: VodItem): AggregatedItem {
  return {
    key: `${source.id}:${vod.vod_id}`,
    name: vod.vod_name,
    year: vod.vod_year,
    pic: vod.vod_pic,
    typeName: vod.type_name,
    remarks: vod.vod_remarks,
    sources: [{ sourceId: source.id, sourceName: source.name, api: source.routeLogic ?? '', vod }]
  }
}

async function dyxiaHomeRows(sources: SourceConfig[], settings: AppSettings): Promise<HomeResponse['rows']> {
  const rows: HomeResponse['rows'] = []
  await Promise.all(sources.map(async (source) => {
    try {
      const home = await dyxiaHome(source, { timeoutMs: Math.min(settings.requestTimeoutMs, SOURCE_BUDGET_MS) })
      for (const row of home.rows) {
        rows.push({
          key: row.key,
          title: `${source.name} · ${row.title}`,
          items: row.items.slice(0, 18).map((vod) => compactHomeItem(dyxiaAggregated(source, vod)))
        })
      }
    } catch {
      /* 单条发现源失败不影响其他来源 */
    }
  }))
  return rows.slice(0, 8)
}

/** 首页三行榜单：最新更新 / 热门电影 / 热播剧集 */
export async function homeCatalog(
  settings: AppSettings,
  sources: SourceConfig[],
  force = false
): Promise<HomeResponse> {
  const generation = cacheGeneration
  const key = `home:${catalogSourceKey(sources, settings.defaultUserAgent)}`
  if (!force) {
    const cached = getCached<HomeResponse>(key)
    if (cached) return { ...cached, cached: true }
  }

  // 预热请求和渲染层首次请求可能同时到达，合并成一次回源
  const inflight = homeInflight.get(key)
  if (inflight) return inflight

  const emptyBrowse: BrowseResponse = { items: [], page: 1, pageCount: 0, total: 0, stats: [], cached: false }
  const task = (async (): Promise<HomeResponse> => {
    const cmsSources = sources.filter((source) => !isDyxiaSource(source))
    const dyxiaSources = sources.filter((source) => isDyxiaSource(source))
    const [latest, movies, tv, dyxiaRows] = await Promise.all([
      cmsSources.length > 0 ? browseCatalog(settings, cmsSources, { category: 'latest', page: 1, sort: 'new' }, force) : emptyBrowse,
      cmsSources.length > 0 ? browseCatalog(settings, cmsSources, { category: 'movie', page: 1, sort: 'hot' }, force) : emptyBrowse,
      cmsSources.length > 0 ? browseCatalog(settings, cmsSources, { category: 'tv', page: 1, sort: 'hot' }, force) : emptyBrowse,
      dyxiaHomeRows(dyxiaSources, settings)
    ])

    const response: HomeResponse = {
      rows: [
        { key: 'latest', title: '最新更新', subtitle: '各源刚刚上架', items: latest.items.slice(0, 18).map(compactHomeItem) },
        { key: 'movie', title: '热门电影', subtitle: '按播放热度', items: movies.items.slice(0, 18).map(compactHomeItem) },
        { key: 'tv', title: '热播剧集', subtitle: '追剧不落队', items: tv.items.slice(0, 18).map(compactHomeItem) },
        ...dyxiaRows
      ],
      updatedAt: Date.now(),
      cached: false
    }
    // 全空通常是网络/源站临时问题，不写入内存缓存，下次启动或刷新会重新回源
    const hasItems = response.rows.some((row) => row.items.length > 0)
    return hasItems ? setCached(key, response, generation, HOME_TTL) : response
  })()

  homeInflight.set(key, task)
  try {
    return await task
  } finally {
    if (homeInflight.get(key) === task) homeInflight.delete(key)
  }
}

/** 首屏 Hero：取最新更新里信息最完整的一部 */
export async function heroCatalog(
  settings: AppSettings,
  sources: SourceConfig[]
): Promise<AggregatedItem | null> {
  const home = await homeCatalog(settings, sources)
  const pool = home.rows.flatMap((row) => row.items)
  return pool.find((item) => item.pic && item.sources.length > 0) ?? pool[0] ?? null
}

/** 详情 TTL：播放地址短期内稳定，缓存 10 分钟避免进详情/换线路反复回源 */
const DETAIL_TTL = 10 * 60 * 1000

/**
 * 获取详情：带内存缓存与在途合并。
 * 播放页进入、返回、切换线路往往在几秒内重复请求同一个 ids，
 * 单飞让这些并发共用一次回源，缓存让跨页面读取零等待。
 */
export async function getDetail(
  source: SourceConfig,
  vodId: string | number,
  settings: AppSettings,
  options: { fresh?: boolean } = {}
): Promise<VodItem> {
  const generation = cacheGeneration
  const key = `detail:${catalogSourceKey([source], settings.defaultUserAgent)}:${vodId}`
  if (!options.fresh) {
    const cached = getCached<VodItem>(key)
    if (cached) return cached
    const inflight = detailInflight.get(key)
    if (inflight) return inflight
  }

  let task!: Promise<VodItem>
  task = (async (): Promise<VodItem> => {
    const item = isDyxiaSource(source)
      ? await dyxiaDetail(source, vodId, { timeoutMs: settings.requestTimeoutMs })
      : (await cmsDetail(source, vodId, {
          timeoutMs: settings.requestTimeoutMs,
          defaultUa: settings.defaultUserAgent
        }))[0]
    if (!item) throw new Error('详情获取失败')
    // fresh 替换普通在途请求后，旧响应仍可返回原调用者，但不能覆盖新播放地址。
    return detailInflight.get(key) === task ? setCached(key, item, generation, DETAIL_TTL) : item
  })()

  detailInflight.set(key, task)
  try {
    return await task
  } finally {
    if (detailInflight.get(key) === task) detailInflight.delete(key)
  }
}
