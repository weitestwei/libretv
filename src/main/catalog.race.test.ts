import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings, CmsClass, SourceConfig, VodItem, VodPage } from '@shared/types'
import { browseCatalog, clearCatalogCache, getCacheStats, getDetail, homeCatalog } from './catalog'
import { cmsBrowse, cmsClasses, cmsDetail, cmsSearch } from './cms'

vi.mock('./cms', () => ({
  cmsBrowse: vi.fn(), cmsClasses: vi.fn(), cmsDetail: vi.fn(), cmsSearch: vi.fn()
}))

const browseMock = vi.mocked(cmsBrowse)
const classesMock = vi.mocked(cmsClasses)
const detailMock = vi.mocked(cmsDetail)
const searchMock = vi.mocked(cmsSearch)

const settings: AppSettings = {
  requestTimeoutMs: 1000, autoNext: true, rememberProgress: true, adFilter: false,
  videoCacheContinuous: true, videoCacheMaxMb: 4096,
  defaultUserAgent: 'default-old', searchConcurrency: 4,
  stealth: {
    enabled: false, hotkey: 'Control+Alt+M', panicHotkey: 'Control+Alt+Shift+M',
    template: 'excel', hideFromTaskbar: true, contentProtection: true,
    muteOnBlur: false, resumeOnExit: true, trayFallback: true
  }
}
const source: SourceConfig = {
  id: 'same-id', name: 'Old source', api: 'https://old.example.test/api',
  enabled: true, allowLocalNetwork: false, createdAt: 1,
  headers: { referer: 'https://old.example.test/', userAgent: 'source-old' }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: Error) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function vod(name: string): VodItem {
  return { vod_id: name, vod_name: name, vod_pic: 'https://images.example.test/poster.jpg' }
}
function page(name: string): VodPage {
  return { items: [vod(name)], page: 1, pageCount: 1, total: 1, classes: [] }
}
function classes(prefix: string): CmsClass[] {
  return [{ id: `${prefix}-movie`, name: '电影' }, { id: `${prefix}-tv`, name: '电视剧' }]
}

const changes: Array<{
  name: string
  source?: Partial<SourceConfig>
  settings?: Partial<AppSettings>
}> = [
  { name: 'id', source: { id: 'new-id' } },
  { name: 'name', source: { name: 'New source' } },
  { name: 'API', source: { api: 'https://new.example.test/api' } },
  { name: 'enabled', source: { enabled: false } },
  { name: 'LAN consent', source: { allowLocalNetwork: true } },
  { name: 'Referer', source: { headers: { ...source.headers, referer: 'https://new.example.test/' } } },
  { name: 'source UA', source: { headers: { ...source.headers, userAgent: 'source-new' } } },
  { name: 'default UA', settings: { defaultUserAgent: 'default-new' } }
]

beforeEach(() => {
  vi.resetAllMocks()
  clearCatalogCache()
  classesMock.mockResolvedValue(classes('old'))
  browseMock.mockResolvedValue(page('old'))
  detailMock.mockResolvedValue([vod('old')])
  searchMock.mockResolvedValue([vod('fallback')])
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network is forbidden in cache regressions') }))
})
afterEach(() => vi.unstubAllGlobals())

describe('catalog source identity', () => {
  it.each(changes)('partitions class, browse, detail and home caches by $name', async (change) => {
    await browseCatalog(settings, [source], { category: 'movie' })
    await getDetail(source, 1, settings)
    await homeCatalog(settings, [source])

    const nextSource = { ...source, ...change.source }
    const nextSettings = { ...settings, ...change.settings }
    classesMock.mockResolvedValue(classes('new'))
    browseMock.mockResolvedValue(page('new'))
    detailMock.mockResolvedValue([vod('new')])

    const browse = await browseCatalog(nextSettings, [nextSource], { category: 'movie' })
    expect(browse.cached).toBe(false)
    expect(browse.items[0].name).toBe('new')
    expect(browse.stats[0].sourceName).toBe(nextSource.name)
    expect(browseMock.mock.calls.at(-1)?.[1]?.typeId).toBe('new-movie')
    expect((await getDetail(nextSource, 1, nextSettings)).vod_name).toBe('new')
    const home = await homeCatalog(nextSettings, [nextSource])
    expect(home.cached).toBe(false)
    expect(home.rows.map((row) => row.items[0].name)).toEqual(['new', 'new', 'new'])
    expect(classesMock).toHaveBeenCalledTimes(2)
    expect(detailMock).toHaveBeenCalledTimes(2)
    expect(browseMock).toHaveBeenCalledTimes(8)

    expect((await browseCatalog(nextSettings, [nextSource], { category: 'movie' })).cached).toBe(true)
    expect((await homeCatalog(nextSettings, [nextSource])).cached).toBe(true)
    expect((await getDetail(nextSource, 1, nextSettings)).vod_name).toBe('new')
    expect(browseMock).toHaveBeenCalledTimes(8)
    expect(detailMock).toHaveBeenCalledTimes(2)
  })

  it.each(changes.filter((change) => ['API', 'LAN consent', 'Referer', 'source UA', 'default UA'].includes(change.name)))(
    'does not join old home/detail inflight after changing $name', async (change) => {
      const oldPage = deferred<VodPage>()
      const oldDetail = deferred<VodItem[]>()
      const started = deferred<void>()
      let calls = 0
      browseMock.mockImplementation(() => {
        if (++calls === 3) started.resolve()
        return oldPage.promise
      })
      detailMock.mockReturnValueOnce(oldDetail.promise)
      const oldHome = homeCatalog(settings, [source])
      const oldDetailRequest = getDetail(source, 1, settings)
      await started.promise

      const nextSource = { ...source, ...change.source }
      const nextSettings = { ...settings, ...change.settings }
      browseMock.mockResolvedValue(page('new'))
      detailMock.mockResolvedValue([vod('new')])
      const nextHome = homeCatalog(nextSettings, [nextSource], true)
      const nextDetail = getDetail(nextSource, 1, nextSettings)
      oldPage.resolve(page('old'))
      oldDetail.resolve([vod('old')])
      const [freshHome, freshDetail] = await Promise.all([nextHome, nextDetail])
      await Promise.all([oldHome, oldDetailRequest])

      expect(freshHome.rows[0].items[0].name).toBe('new')
      expect(freshDetail.vod_name).toBe('new')
      expect(browseMock).toHaveBeenCalledTimes(6)
      expect(detailMock).toHaveBeenCalledTimes(2)
      expect((await homeCatalog(nextSettings, [nextSource])).rows[0].items[0].name).toBe('new')
    }
  )
})

describe('detail fresh refresh', () => {
  it('bypasses cached detail and lets normal callers reuse the refreshed value', async () => {
    detailMock.mockResolvedValueOnce([vod('cached')]).mockResolvedValueOnce([vod('fresh')])
    expect((await getDetail(source, 1, settings)).vod_name).toBe('cached')
    expect((await getDetail(source, 1, settings, { fresh: true })).vod_name).toBe('fresh')
    expect((await getDetail(source, 1, settings)).vod_name).toBe('fresh')
    expect(detailMock).toHaveBeenCalledTimes(2)
  })

  it('bypasses ordinary inflight and late ordinary detail cannot overwrite the fresh cache', async () => {
    const old = deferred<VodItem[]>()
    const fresh = deferred<VodItem[]>()
    detailMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    const ordinary = getDetail(source, 1, settings)
    const refresh = getDetail(source, 1, settings, { fresh: true })
    const joined = getDetail(source, 1, settings)
    fresh.resolve([vod('fresh')])
    expect((await refresh).vod_name).toBe('fresh')
    expect((await joined).vod_name).toBe('fresh')
    old.resolve([vod('old')])
    expect((await ordinary).vod_name).toBe('old')
    expect((await getDetail(source, 1, settings)).vod_name).toBe('fresh')
    expect(detailMock).toHaveBeenCalledTimes(2)
  })
})

describe('catalog clear generations', () => {
  it.each(['success', 'empty', 'failure'] as const)('retires pending class %s and its parent browse', async (outcome) => {
    const pending = deferred<CmsClass[]>()
    classesMock.mockReturnValueOnce(pending.promise)
    const oldRequest = browseCatalog(settings, [source], { category: 'movie' })
    expect(classesMock).toHaveBeenCalledTimes(1)
    clearCatalogCache()
    if (outcome === 'failure') pending.reject(new Error('old class failed'))
    else pending.resolve(outcome === 'empty' ? [] : classes('old'))
    await oldRequest
    expect(getCacheStats().entries).toBe(0)

    classesMock.mockResolvedValue(classes('new'))
    await browseCatalog(settings, [source], { category: 'movie' })
    expect(classesMock).toHaveBeenCalledTimes(2)
    expect(browseMock.mock.calls.at(-1)?.[1]?.typeId).toBe('new-movie')
  })

  it('carries the original generation into workers queued until after clear', async () => {
    const pending = deferred<VodPage>()
    const started = deferred<void>()
    const secondSource = { ...source, id: 'second', api: 'https://second.example.test/api' }
    browseMock.mockImplementation((current) => {
      if (current.api === source.api) {
        started.resolve()
        return pending.promise
      }
      return Promise.resolve(page('old-second'))
    })
    const oldRequest = browseCatalog({ ...settings, searchConcurrency: 1 }, [source, secondSource], { category: 'movie' })
    await started.promise
    clearCatalogCache()
    pending.resolve(page('old-first'))
    await oldRequest
    expect(classesMock).toHaveBeenCalledTimes(2)
    expect(getCacheStats().entries).toBe(0)

    await browseCatalog(settings, [secondSource], { category: 'movie' })
    expect(classesMock).toHaveBeenCalledTimes(3)
  })

  it('does not let an old browse overwrite a newer cache entry', async () => {
    const oldPage = deferred<VodPage>()
    const newPage = deferred<VodPage>()
    browseMock.mockReturnValueOnce(oldPage.promise).mockReturnValueOnce(newPage.promise)
    const oldRequest = browseCatalog(settings, [source], { category: 'latest' })
    clearCatalogCache()
    const newRequest = browseCatalog(settings, [source], { category: 'latest' })
    newPage.resolve(page('new'))
    await newRequest
    oldPage.resolve(page('old'))
    await oldRequest

    const cached = await browseCatalog(settings, [source], { category: 'latest' })
    expect(cached.cached).toBe(true)
    expect(cached.items[0].name).toBe('new')
    expect(browseMock).toHaveBeenCalledTimes(2)
  })

  it.each(['resolve', 'reject'] as const)('old detail %s cannot refill or delete the replacement inflight', async (outcome) => {
    const oldDetail = deferred<VodItem[]>()
    const newDetail = deferred<VodItem[]>()
    detailMock.mockResolvedValue([vod('unexpected third request')])
      .mockReturnValueOnce(oldDetail.promise).mockReturnValueOnce(newDetail.promise)
    const oldRequest = getDetail(source, 1, settings).catch((error: Error) => error)
    clearCatalogCache()
    const newRequest = getDetail(source, 1, settings)
    if (outcome === 'reject') oldDetail.reject(new Error('old detail failed'))
    else oldDetail.resolve([vod('old')])
    await oldRequest
    expect(getCacheStats().entries).toBe(0)

    const joined = getDetail(source, 1, settings)
    newDetail.resolve([vod('new')])
    expect((await newRequest).vod_name).toBe('new')
    expect((await joined).vod_name).toBe('new')
    expect(detailMock).toHaveBeenCalledTimes(2)
    expect((await getDetail(source, 1, settings)).vod_name).toBe('new')
    expect(detailMock).toHaveBeenCalledTimes(2)
  })

  it('retires every pending home row and the home cache itself', async () => {
    const pending = deferred<VodPage>()
    const started = deferred<void>()
    let calls = 0
    browseMock.mockImplementation(() => {
      if (++calls === 3) started.resolve()
      return pending.promise
    })
    const oldHome = homeCatalog(settings, [source])
    await started.promise
    clearCatalogCache()
    pending.resolve(page('old'))
    await oldHome
    expect(getCacheStats().entries).toBe(0)
  })

  it('starts a new force home after clear and old finally cannot delete its inflight', async () => {
    const oldPage = deferred<VodPage>()
    const newPage = deferred<VodPage>()
    const started = deferred<void>()
    let calls = 0
    browseMock.mockImplementation(() => {
      if (++calls === 3) started.resolve()
      return oldPage.promise
    })
    const oldHome = homeCatalog(settings, [source])
    await started.promise
    clearCatalogCache()
    browseMock.mockReturnValue(newPage.promise)
    const newHome = homeCatalog(settings, [source], true)
    oldPage.resolve(page('old'))
    await oldHome

    const joined = homeCatalog(settings, [source], true)
    newPage.resolve(page('new'))
    expect((await newHome).rows[0].items[0].name).toBe('new')
    expect((await joined).rows[0].items[0].name).toBe('new')
    expect(browseMock).toHaveBeenCalledTimes(6)
    const cached = await homeCatalog(settings, [source])
    expect(cached.cached).toBe(true)
    expect(cached.rows[0].items[0].name).toBe('new')
  })
})
