import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppSettings, SourceConfig, VodPage } from '@shared/types'
import { clearCatalogCache, getCacheStats, homeCatalog } from './catalog'
import { catalogSourceKey } from './catalogSourceKey'
import { cmsBrowse, cmsClasses } from './cms'
import { clearHomeSnapshot, getHome, warmHome } from './homeCache'

const state = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.directory } }))
vi.mock('./cms', () => ({
  cmsBrowse: vi.fn(), cmsClasses: vi.fn(), cmsDetail: vi.fn(),
  cmsSearch: vi.fn(() => { throw new Error('Unexpected fallback') })
}))
const browseMock = vi.mocked(cmsBrowse)
const classesMock = vi.mocked(cmsClasses)

const settings: AppSettings = {
  requestTimeoutMs: 1000, autoNext: true, rememberProgress: true, adFilter: false,
  videoCacheContinuous: true, videoCacheMaxMb: 4096,
  defaultUserAgent: 'test-default', searchConcurrency: 4,
  stealth: {
    enabled: false, hotkey: 'Control+Alt+M', panicHotkey: 'Control+Alt+Shift+M',
    template: 'excel', hideFromTaskbar: true, contentProtection: true,
    muteOnBlur: false, resumeOnExit: true, trayFallback: true
  }
}
const source: SourceConfig = {
  id: 'same-id', name: 'Source', api: 'https://old.example.test/api',
  enabled: true, createdAt: 1, headers: { referer: 'https://old.example.test/' }
}
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}
function page(name: string): VodPage {
  return { items: [{ vod_id: name, vod_name: name }], page: 1, pageCount: 1, total: 1, classes: [] }
}
function path(): string {
  return join(state.directory, 'home-cache.json')
}

beforeEach(() => {
  state.directory = mkdtempSync(join(tmpdir(), 'libretv-home-catalog-'))
  clearCatalogCache()
  clearHomeSnapshot()
  vi.resetAllMocks()
  classesMock.mockResolvedValue([{ id: 'movie', name: '电影' }, { id: 'tv', name: '电视剧' }])
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network is forbidden in cache regressions') }))
})
afterEach(() => {
  clearCatalogCache()
  clearHomeSnapshot()
  rmSync(state.directory, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

describe('real homeCache/catalog race integration with mocked CMS transport', () => {
  it.each([
    { name: 'API', patch: { api: 'https://new.example.test/api' } },
    { name: 'headers', patch: { headers: { referer: 'https://new.example.test/', userAgent: 'new-agent' } } }
  ])('new $name force result reaches memory and disk before old home completes', async ({ patch }) => {
    const oldPage = deferred<VodPage>()
    const newPage = deferred<VodPage>()
    const oldStarted = deferred<void>()
    const newStarted = deferred<void>()
    let oldCalls = 0
    let newCalls = 0
    const nextSource = { ...source, ...patch }
    browseMock.mockImplementation((current) => {
      const old = current.api === source.api && current.headers?.referer === source.headers?.referer
      if (old) {
        if (++oldCalls === 3) oldStarted.resolve()
        return oldPage.promise
      }
      if (++newCalls === 3) newStarted.resolve()
      return newPage.promise
    })
    const oldRequest = getHome(settings, [source], true)
    await oldStarted.promise
    const newRequest = getHome(settings, [nextSource], true)
    await newStarted.promise
    newPage.resolve(page('new'))
    expect((await newRequest).rows[0].items[0].name).toBe('new')
    const committed = readFileSync(path(), 'utf-8')
    oldPage.resolve(page('old'))
    expect((await oldRequest).rows[0].items[0].name).toBe('old')

    expect(readFileSync(path(), 'utf-8')).toBe(committed)
    expect(JSON.parse(committed).key).toBe(catalogSourceKey([nextSource], settings.defaultUserAgent))
    expect((await homeCatalog(settings, [nextSource])).rows[0].items[0].name).toBe('new')
    expect((await getHome(settings, [nextSource])).rows[0].items[0].name).toBe('new')
    expect(browseMock).toHaveBeenCalledTimes(6)
    expect(readdirSync(state.directory)).toEqual(['home-cache.json'])
  })

  it.each(['getHome', 'warmHome'] as const)('clear retires %s through the complete catalog-to-disk path', async (reader) => {
    const pending = deferred<VodPage>()
    const started = deferred<void>()
    let calls = 0
    browseMock.mockImplementation(() => {
      if (++calls === 3) started.resolve()
      return pending.promise
    })
    const request = reader === 'getHome' ? getHome(settings, [source], true) : warmHome(settings, [source])
    const oldHome = homeCatalog(settings, [source])
    await started.promise
    clearCatalogCache()
    clearHomeSnapshot()
    pending.resolve(page('old'))
    await oldHome
    await request
    expect(getCacheStats().entries).toBe(0)
    expect(existsSync(path())).toBe(false)
    expect(readdirSync(state.directory)).toEqual([])
  })

  it('clear followed by a same-source force refresh preserves the replacement cache and snapshot', async () => {
    const oldPage = deferred<VodPage>()
    const newPage = deferred<VodPage>()
    const oldStarted = deferred<void>()
    let calls = 0
    browseMock.mockImplementation(() => {
      if (++calls === 3) oldStarted.resolve()
      return oldPage.promise
    })
    const oldRequest = getHome(settings, [source], true)
    await oldStarted.promise
    clearCatalogCache()
    clearHomeSnapshot()
    browseMock.mockReturnValue(newPage.promise)
    const newRequest = getHome(settings, [source], true)
    newPage.resolve(page('new'))
    await newRequest
    const committed = readFileSync(path(), 'utf-8')
    oldPage.resolve(page('old'))
    await oldRequest
    expect(readFileSync(path(), 'utf-8')).toBe(committed)
    expect((await homeCatalog(settings, [source])).rows[0].items[0].name).toBe('new')
    expect(browseMock).toHaveBeenCalledTimes(6)
  })
})
