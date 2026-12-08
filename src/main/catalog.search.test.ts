import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings, SourceConfig, VodPage } from '@shared/types'
import type { SearchSnapshot } from '@shared/search'
import { clearCatalogCache, getCacheStats, searchCatalog } from './catalog'
import { cmsSearchPage } from './cms'
import { dyxiaSearch } from './dyxiaApi'

vi.mock('./cms', () => ({
  cmsBrowse: vi.fn(), cmsClasses: vi.fn(), cmsDetail: vi.fn(), cmsSearch: vi.fn(), cmsSearchPage: vi.fn()
}))
vi.mock('./dyxiaApi', () => ({
  dyxiaBrowsePage: vi.fn(), dyxiaDetail: vi.fn(), dyxiaHome: vi.fn(), dyxiaSearch: vi.fn()
}))

const cms = vi.mocked(cmsSearchPage)
const dyxia = vi.mocked(dyxiaSearch)
const settings = { requestTimeoutMs: 10_000, defaultUserAgent: 'test-ua', searchConcurrency: 2 } as AppSettings
function source(id: string, patch: Partial<SourceConfig> = {}): SourceConfig {
  return { id, name: id, api: `https://${id}.example.test/api`, enabled: true, createdAt: 1, ...patch }
}
function page(name = '影片', pg = 1, pageCount = 1): VodPage {
  return { items: [{ vod_id: name, vod_name: name }], page: pg, pageCount, total: pageCount, classes: [] }
}
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  clearCatalogCache()
  cms.mockResolvedValue(page())
  dyxia.mockResolvedValue(page())
})
afterEach(() => { clearCatalogCache(); vi.useRealTimers() })

describe('progressive catalog search', () => {
  it('publishes the fast source before a slow source settles and sends cumulative snapshots', async () => {
    const slow = deferred<VodPage>()
    cms.mockImplementation((current) => current.api.includes('slow') ? slow.promise : Promise.resolve(page('快源')))
    const updates: SearchSnapshot[] = []
    let done = false
    const request = searchCatalog(settings, [source('slow'), source('fast')], '电影', 1, {
      onProgress: (value) => updates.push(value)
    }).then((response) => { done = true; return response })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    expect(updates[0]).toMatchObject({ completedSources: 1, totalSources: 2, done: false })
    expect(updates[0].response.items.map((item) => item.name)).toEqual(['快源'])
    slow.resolve(page('慢源'))
    expect((await request).items).toHaveLength(2)
    expect(updates.at(-1)).toMatchObject({ completedSources: 2, done: true })
  })

  it('shows a 20ms source at 20ms even when the final result uses the entire 6000ms budget', async () => {
    const started = Date.now()
    const arrivals: number[] = []
    cms.mockImplementation((current) => current.api.includes('fast')
      ? new Promise((resolve) => setTimeout(() => resolve(page('fast')), 20))
      : new Promise(() => undefined))
    const request = searchCatalog(settings, [source('fast'), source('slow')], 'latency', 1, {
      onProgress: (snapshot) => { if (snapshot.response.items.length > 0) arrivals.push(Date.now() - started) }
    })
    await vi.advanceTimersByTimeAsync(20)
    expect(arrivals).toEqual([20])
    await vi.advanceTimersByTimeAsync(5980)
    expect((await request).items[0].name).toBe('fast')
    expect(arrivals.at(-1)).toBe(6000)
  })

  it('enforces one 6s budget across workers, cancels active sources and never starts queued tails', async () => {
    const signals: AbortSignal[] = []
    cms.mockImplementation((_source, _keyword, _page, options) => {
      signals.push(options!.signal!)
      return new Promise(() => undefined) // 即使上游忽略 signal，聚合仍须到点结束。
    })
    const request = searchCatalog({ ...settings, searchConcurrency: 1 }, [source('a'), source('b'), source('c')], '慢')
    await vi.advanceTimersByTimeAsync(6000)
    const result = await request
    expect(cms).toHaveBeenCalledTimes(1)
    expect(signals[0].aborted).toBe(true)
    expect(result.stats).toHaveLength(3)
    expect(result.stats.every((stat) => !stat.ok)).toBe(true)
    expect(result.hasMore).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(cms).toHaveBeenCalledTimes(1)
  })

  it('counts queue time in the overall deadline while allowing a recovered worker to start another source', async () => {
    cms.mockImplementation((_source, _keyword, pg) => new Promise((resolve) => {
      setTimeout(() => resolve(page(`page-${cms.mock.calls.length}`, pg)), 4000)
    }))
    const request = searchCatalog({ ...settings, searchConcurrency: 1 }, [source('a'), source('b'), source('c')], '队列')
    await vi.advanceTimersByTimeAsync(6000)
    const response = await request
    expect(cms).toHaveBeenCalledTimes(2)
    expect(response.items).toHaveLength(1)
    expect(cms.mock.calls[1][3]!.deadline).toBe(cms.mock.calls[0][3]!.deadline)
    await vi.advanceTimersByTimeAsync(4000)
    expect(cms).toHaveBeenCalledTimes(2)
  })

  it('uses the cooldown budget for dyxia as well as CMS', async () => {
    const current = source('dyxia', { provider: 'dyxia', routeLogic: 'https://route.example.test', api: '' })
    dyxia.mockRejectedValueOnce(new Error('offline'))
    await searchCatalog(settings, [current], '第一次')
    dyxia.mockResolvedValueOnce(page('恢复'))
    await searchCatalog(settings, [current], '第二次')
    expect(dyxia.mock.calls[1][3]!.timeoutMs).toBe(1500)
    await searchCatalog(settings, [current], '第三次')
    expect(dyxia.mock.calls[2][3]!.timeoutMs).toBe(6000)
  })

  it('isolates an aborted subscriber and cancels shared work only when the last subscriber leaves', async () => {
    const pending = deferred<VodPage>()
    cms.mockReturnValueOnce(pending.promise)
    const a = new AbortController()
    const b = new AbortController()
    const first = searchCatalog(settings, [source('a')], 'same', 1, { signal: a.signal }).catch((error: Error) => error)
    const updates = vi.fn()
    const second = searchCatalog(settings, [source('a')], ' same ', 1, { signal: b.signal, onProgress: updates })
      .catch((error: Error) => error)
    await vi.advanceTimersByTimeAsync(0)
    const signal = cms.mock.calls[0][3]!.signal!
    a.abort()
    expect((await first as Error).name).toBe('AbortError')
    expect(signal.aborted).toBe(false)
    b.abort()
    expect((await second as Error).name).toBe('AbortError')
    expect(signal.aborted).toBe(true)
    expect(cms).toHaveBeenCalledTimes(1)
    const replacement = searchCatalog(settings, [source('a')], 'same')
    pending.resolve(page('旧结果'))
    expect((await replacement).items[0].name).toBe('影片')
    expect((await searchCatalog(settings, [source('a')], 'same')).items[0].name).toBe('影片')
    expect(updates).not.toHaveBeenCalled()
    expect(cms).toHaveBeenCalledTimes(2)
  })

  it('replays partial progress to an inflight joiner and ignores a throwing listener', async () => {
    const slow = deferred<VodPage>()
    cms.mockImplementation((current) => current.api.includes('slow') ? slow.promise : Promise.resolve(page('fast')))
    const sources = [source('fast'), source('slow')]
    const first = searchCatalog(settings, sources, 'join', 1, { onProgress: () => { throw new Error('consumer') } })
    await vi.advanceTimersByTimeAsync(0)
    const updates = vi.fn()
    const second = searchCatalog(settings, sources, 'join', 1, { onProgress: updates })
    expect(updates.mock.calls[0][0].response.items[0].name).toBe('fast')
    slow.resolve(page('slow'))
    await Promise.all([first, second])
    expect(cms).toHaveBeenCalledTimes(2)
  })
})

describe('search cache and pagination', () => {
  it('caches successful pages for 30s, reports cache hits and protects cached data from callers', async () => {
    const first = await searchCatalog(settings, [source('a')], ' cache ')
    first.items.length = 0
    const progress = vi.fn()
    const cached = await searchCatalog(settings, [source('a')], 'cache', 1, { onProgress: progress })
    expect(cached.cached).toBe(true)
    expect(cached.items).toHaveLength(1)
    expect(progress.mock.calls[0][0]).toMatchObject({ done: true, completedSources: 1 })
    expect(cms).toHaveBeenCalledTimes(1)
    expect(getCacheStats().hits).toBe(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await searchCatalog(settings, [source('a')], 'cache')).cached).toBe(false)
    expect(cms).toHaveBeenCalledTimes(2)
  })

  it('bounds the search LRU at 40 entries and never caches all-failure results', async () => {
    for (let i = 0; i < 41; i++) await searchCatalog(settings, [source('a')], `keyword-${i}`)
    expect(getCacheStats().entries).toBe(40)
    expect((await searchCatalog(settings, [source('a')], 'keyword-40')).cached).toBe(true)
    expect((await searchCatalog(settings, [source('a')], 'keyword-0')).cached).toBe(false)
    cms.mockRejectedValue(new Error('offline'))
    await searchCatalog(settings, [source('a')], 'failure')
    await searchCatalog(settings, [source('a')], 'failure')
    expect(cms).toHaveBeenCalledTimes(44)
  })

  it('skips a single cache entry larger than the 8MiB byte budget', async () => {
    cms.mockResolvedValue({ ...page(), items: [{ vod_id: 'large', vod_name: 'large', vod_content: 'x'.repeat(2 * 1024 * 1024) }] })
    await searchCatalog(settings, [source('a')], 'large')
    expect(getCacheStats().entries).toBe(0)
    await searchCatalog(settings, [source('a')], 'large')
    expect(cms).toHaveBeenCalledTimes(2)
  })

  it.each([
    { api: 'https://changed.example.test/api' }, { allowLocalNetwork: true },
    { headers: { referer: 'https://referer.example.test/' } }, { routeLogic: 'https://route.example.test' },
    { name: 'renamed' }, { enabled: false }
  ])('partitions cache and inflight by source configuration %j', async (patch) => {
    const old = deferred<VodPage>()
    cms.mockReturnValueOnce(old.promise)
    const first = searchCatalog(settings, [source('a')], 'same')
    const next = searchCatalog(settings, [source('a', patch)], 'same')
    await vi.advanceTimersByTimeAsync(0)
    old.resolve(page('old'))
    await first
    expect((await next).cached).toBe(false)
    expect(cms).toHaveBeenCalledTimes(2)
  })

  it('partitions by keyword, page, default UA and timeout settings', async () => {
    await searchCatalog(settings, [source('a')], 'same')
    await searchCatalog(settings, [source('a')], 'different')
    await searchCatalog(settings, [source('a')], 'same', 2)
    await searchCatalog({ ...settings, defaultUserAgent: 'new' }, [source('a')], 'same')
    await searchCatalog({ ...settings, requestTimeoutMs: 2000 }, [source('a')], 'same')
    expect(cms).toHaveBeenCalledTimes(4) // page 1 已为末页，page 2 不回源。
  })

  it('preserves CMS pagination and stops querying exhausted sources on subsequent pages', async () => {
    cms.mockImplementation((current, _keyword, pg) => Promise.resolve(page(`${current.api}-${pg}`, pg, current.api.includes('short') ? 1 : 2)))
    const sources = [source('short'), source('long')]
    const first = await searchCatalog(settings, sources, 'pages')
    expect(first).toMatchObject({ pageCount: 2, hasMore: true })
    const second = await searchCatalog(settings, sources, 'pages', 2)
    expect(second.items).toHaveLength(1)
    expect(second.hasMore).toBe(false)
    expect(cms).toHaveBeenCalledTimes(3)
    expect(cms.mock.calls.at(-1)![0].api).toContain('long')
  })

  it.each(['same-items', 'wrong-page', 'empty'] as const)('ends metadata-free pagination on %s', async (kind) => {
    cms.mockResolvedValueOnce(page('repeat', 1, 0))
    const first = await searchCatalog(settings, [source('a')], 'unknown')
    expect(first.hasMore).toBe(true)
    cms.mockResolvedValueOnce(kind === 'empty' ? { ...page('', 2, 0), items: [] } : page('repeat', kind === 'wrong-page' ? 1 : 2, 0))
    const second = await searchCatalog(settings, [source('a')], 'unknown', 2)
    expect(second.items).toHaveLength(0)
    expect(second.hasMore).toBe(false)
    await searchCatalog(settings, [source('a')], 'unknown', 3)
    expect(cms).toHaveBeenCalledTimes(2)
  })

  it('clear cancels inflight workers and old completions cannot refill cache or change cooldown', async () => {
    const pending = deferred<VodPage>()
    cms.mockReturnValueOnce(pending.promise)
    const old = searchCatalog(settings, [source('a')], 'clear').catch((error: Error) => error)
    await vi.advanceTimersByTimeAsync(0)
    clearCatalogCache()
    const fresh = searchCatalog(settings, [source('a')], 'clear')
    pending.resolve(page('old'))
    expect((await old as Error).name).toBe('AbortError')
    expect((await fresh).items[0].name).toBe('影片')
    expect(getCacheStats().entries).toBe(1)
    expect(cms.mock.calls[1][3]!.deadline! - Date.now()).toBe(6000)
    expect((await searchCatalog(settings, [source('a')], 'clear')).items[0].name).toBe('影片')
  })
})
