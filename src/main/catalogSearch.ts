import type { AppSettings, SourceConfig, SourceSearchResult, VodPage } from '@shared/types'
import type { SearchPageResponse, SearchSnapshot } from '@shared/search'
import { aggregateResults } from './aggregator'
import { catalogSourceKey } from './catalogSourceKey'
import { cmsSearchPage } from './cms'
import { dyxiaSearch } from './dyxiaApi'
import { isDyxiaSource } from '@shared/dyxia'

const SEARCH_BUDGET_MS = 6000
const SEARCH_TTL_MS = 30_000
const MAX_CACHE_ENTRIES = 40
const MAX_CACHE_BYTES = 8 * 1024 * 1024

export interface SearchCatalogOptions {
  signal?: AbortSignal
  onProgress?: (snapshot: SearchSnapshot) => void
}

interface SourcePage extends SourceSearchResult {
  page: number
  pageCount: number
  total: number
  hasMore: boolean
}
interface SearchEntry {
  baseKey: string
  page: number
  expires: number
  bytes: number
  response: SearchPageResponse
  results: SourcePage[]
}
interface SearchTask {
  controller: AbortController
  listeners: Set<(snapshot: SearchSnapshot) => void>
  consumers: number
  latest?: SearchSnapshot
  promise: Promise<SearchPageResponse>
}

function cancelled(): Error {
  return Object.assign(new Error('搜索已取消'), { name: 'AbortError' })
}

/** 搜索单独限容，避免连续更换关键词挤掉首页和详情缓存。 */
export class CatalogSearch {
  private cache = new Map<string, SearchEntry>()
  private inflight = new Map<string, SearchTask>()
  private generation = 0
  private hits = 0
  private misses = 0

  constructor(
    private budget: (source: SourceConfig, settings: AppSettings) => number,
    private health: (source: SourceConfig, ok: boolean) => void
  ) {}

  clear(): void {
    this.generation++
    for (const task of this.inflight.values()) task.controller.abort(cancelled())
    this.inflight.clear()
    this.cache.clear()
    this.hits = this.misses = 0
  }

  stats(): { entries: number; bytes: number; hits: number; misses: number } {
    this.prune()
    return {
      entries: this.cache.size,
      bytes: [...this.cache.values()].reduce((sum, entry) => sum + entry.bytes, 0),
      hits: this.hits,
      misses: this.misses
    }
  }

  search(
    settings: AppSettings,
    sources: SourceConfig[],
    keyword: string,
    page = 1,
    options: SearchCatalogOptions = {}
  ): Promise<SearchPageResponse> {
    if (options.signal?.aborted) return Promise.reject(cancelled())
    keyword = keyword.trim()
    page = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1
    const baseKey = JSON.stringify([
      keyword, catalogSourceKey(sources, settings.defaultUserAgent),
      settings.requestTimeoutMs, settings.searchConcurrency
    ])
    const key = `${baseKey}:${page}`
    this.prune()
    const cached = this.cache.get(key)
    if (cached) {
      this.hits++
      this.cache.delete(key)
      this.cache.set(key, cached)
      const response = structuredClone({ ...cached.response, cached: true })
      this.notify(options.onProgress, { response, completedSources: sources.length, totalSources: sources.length, done: true })
      return Promise.resolve(response)
    }
    this.misses++
    let task = this.inflight.get(key)
    if (!task) {
      const generation = this.generation
      task = { controller: new AbortController(), consumers: 0, listeners: new Set(), promise: undefined! }
      const current = task
      // 先注册订阅者，再启动同步命中或空源任务，确保不丢首个进度。
      current.promise = Promise.resolve().then(() => this.run(settings, sources, keyword, page, baseKey, current))
        .then(({ response, results }) => {
          if (!current.controller.signal.aborted && generation === this.generation &&
              (sources.length === 0 || results.some((result) => !result.error))) {
            const bytes = JSON.stringify({ response, results }).length * 2
            if (bytes <= MAX_CACHE_BYTES) {
              this.cache.set(key, { baseKey, page, response, results, bytes, expires: Date.now() + SEARCH_TTL_MS })
              this.prune()
            }
          }
          return response
        }).finally(() => {
          if (this.inflight.get(key) === current) this.inflight.delete(key)
        })
      this.inflight.set(key, current)
    }
    return this.subscribe(key, task, options)
  }

  private subscribe(key: string, task: SearchTask, options: SearchCatalogOptions): Promise<SearchPageResponse> {
    task.consumers++
    const listener = options.onProgress
    if (listener) {
      task.listeners.add(listener)
      if (task.latest) this.notify(listener, task.latest)
    }
    return new Promise((resolve, reject) => {
      let settled = false
      const release = (): void => {
        if (listener) task.listeners.delete(listener)
        options.signal?.removeEventListener('abort', onAbort)
        if (--task.consumers === 0 && this.inflight.get(key) === task) {
          this.inflight.delete(key)
          task.controller.abort(cancelled())
        }
      }
      const onAbort = (): void => {
        if (settled) return
        settled = true
        release()
        reject(cancelled())
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      if (options.signal?.aborted) onAbort()
      void task.promise.then((response) => {
        if (settled) return
        settled = true
        release()
        resolve(structuredClone(response))
      }, (error: unknown) => {
        if (settled) return
        settled = true
        release()
        reject(error)
      })
    })
  }

  private async run(
    settings: AppSettings, sources: SourceConfig[], keyword: string, page: number,
    baseKey: string, task: SearchTask
  ): Promise<{ response: SearchPageResponse; results: SourcePage[] }> {
    const signal = task.controller.signal
    if (signal.aborted) throw cancelled()
    const results = new Map<string, SourcePage>()
    const previous = [...this.cache.values()].filter((entry) => entry.baseKey === baseKey && entry.page < page)
    const prior = (source: SourceConfig): SourcePage[] => previous.flatMap((entry) =>
      entry.results.filter((result) => result.sourceId === source.id && !result.error))
    const snapshot = (done: boolean): SearchSnapshot => {
      const ordered = sources.flatMap((source) => results.has(source.id) ? [results.get(source.id)!] : [])
      const response: SearchPageResponse = {
        keyword, page, items: aggregateResults(ordered),
        pageCount: ordered.some((result) => result.hasMore && result.pageCount === 0) ? 0 :
          Math.max(0, ...ordered.map((result) => result.pageCount)),
        total: ordered.reduce((sum, result) => sum + result.total, 0),
        stats: ordered.map((result) => ({
          sourceId: result.sourceId, sourceName: result.sourceName, count: result.items.length,
          tookMs: result.tookMs, ok: !result.error, ...(result.error ? { error: result.error } : {})
        })),
        cached: false, hasMore: ordered.some((result) => !result.error && result.hasMore)
      }
      return { response, completedSources: ordered.length, totalSources: sources.length, done }
    }
    const publish = (done: boolean): SearchSnapshot => {
      const value = snapshot(done)
      task.latest = value
      for (const listener of task.listeners) this.notify(listener, value)
      return value
    }
    const overallDeadline = Date.now() + Math.max(1, Math.min(settings.requestTimeoutMs, SEARCH_BUDGET_MS))
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      task.controller.abort(new Error('搜索总时限超时'))
    }, Math.max(1, overallDeadline - Date.now()))
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (!signal.aborted && Date.now() < overallDeadline && cursor < sources.length) {
        const source = sources[cursor++]
        const old = prior(source)
        if (old.some((result) => !result.hasMore)) {
          results.set(source.id, {
            sourceId: source.id, sourceName: source.name, api: source.api,
            items: [], tookMs: 0, page, pageCount: old.at(-1)!.pageCount,
            total: old.at(-1)!.total, hasMore: false
          })
          publish(false)
          continue
        }
        const started = Date.now()
        const deadline = Math.min(overallDeadline, started + this.budget(source, settings))
        const controller = new AbortController()
        const onAbort = (): void => controller.abort(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
        let sourceTimer: ReturnType<typeof setTimeout> | undefined
        let result: SourcePage
        try {
          const work = isDyxiaSource(source)
            ? dyxiaSearch(source, keyword, page, { timeoutMs: Math.max(1, deadline - started), signal: controller.signal })
            : cmsSearchPage(source, keyword, page, {
              timeoutMs: settings.requestTimeoutMs, defaultUa: settings.defaultUserAgent,
              deadline, signal: controller.signal
            })
          const data = await new Promise<VodPage>((resolve, reject) => {
            const abort = (): void => reject(controller.signal.reason ?? cancelled())
            controller.signal.addEventListener('abort', abort, { once: true })
            sourceTimer = setTimeout(() => controller.abort(new Error('搜索源请求超时')), Math.max(1, deadline - Date.now()))
            if (controller.signal.aborted) abort()
            void work.then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', abort))
          })
          if (signal.aborted) break
          const seen = new Set(old.flatMap((result) => result.items.map((item) => String(item.vod_id))))
          const items = data.page < page ? [] : data.items.filter((item) => !seen.has(String(item.vod_id)))
          result = {
            sourceId: source.id, sourceName: source.name, api: isDyxiaSource(source) ? source.routeLogic ?? '' : source.api,
            items, page: data.page, pageCount: data.pageCount, total: data.total || items.length,
            hasMore: items.length > 0 && (data.pageCount > 0 ? page < data.pageCount : true),
            tookMs: Date.now() - started
          }
          this.health(source, true)
        } catch (error) {
          if (signal.aborted) break
          result = this.failure(source, page, error instanceof Error ? error.message : String(error), Date.now() - started)
          this.health(source, false)
        } finally {
          if (sourceTimer !== undefined) clearTimeout(sourceTimer)
          signal.removeEventListener('abort', onAbort)
          controller.abort(cancelled())
        }
        if (signal.aborted) break
        results.set(source.id, result)
        publish(false)
      }
    }
    try {
      const limit = Math.max(1, Math.min(20, Math.trunc(settings.searchConcurrency) || 1, sources.length))
      await Promise.all(Array.from({ length: keyword ? limit : 0 }, worker))
      if (signal.aborted && !expired) throw cancelled()
      if (results.size < sources.length) {
        for (const source of sources) {
          if (!results.has(source.id)) results.set(source.id, this.failure(source, page, '搜索总时限超时', 0))
        }
      }
      const final = publish(true)
      return { response: final.response, results: [...results.values()] }
    } finally {
      clearTimeout(timer)
    }
  }

  private failure(source: SourceConfig, page: number, error: string, tookMs: number): SourcePage {
    return {
      sourceId: source.id, sourceName: source.name, api: isDyxiaSource(source) ? source.routeLogic ?? '' : source.api,
      items: [], page, pageCount: 0, total: 0, hasMore: false, error, tookMs
    }
  }

  private notify(listener: SearchCatalogOptions['onProgress'], snapshot: SearchSnapshot): void {
    try { listener?.(structuredClone(snapshot)) } catch { /* 消费方异常不能打断聚合或其他订阅者。 */ }
  }

  private prune(): void {
    for (const [key, entry] of this.cache) if (entry.expires <= Date.now()) this.cache.delete(key)
    let bytes = [...this.cache.values()].reduce((sum, entry) => sum + entry.bytes, 0)
    for (const [key, entry] of this.cache) {
      if (this.cache.size <= MAX_CACHE_ENTRIES && bytes <= MAX_CACHE_BYTES) break
      this.cache.delete(key)
      bytes -= entry.bytes
    }
  }
}
