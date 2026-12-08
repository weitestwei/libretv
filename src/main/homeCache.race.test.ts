import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppSettings, HomeResponse, SourceConfig } from '@shared/types'
import { homeCatalog } from './catalog'
import { catalogSourceKey } from './catalogSourceKey'
import { clearHomeSnapshot, getHome, loadHomeSnapshot, warmHome } from './homeCache'

const state = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.directory } }))
vi.mock('./catalog', () => ({ homeCatalog: vi.fn() }))
const homeMock = vi.mocked(homeCatalog)

const settings: AppSettings = {
  requestTimeoutMs: 1000, autoNext: true, rememberProgress: true, adFilter: false,
  videoCacheContinuous: true, videoCacheMaxMb: 4096,
  defaultUserAgent: 'private-default-old', searchConcurrency: 4,
  stealth: {
    enabled: false, hotkey: 'Control+Alt+M', panicHotkey: 'Control+Alt+Shift+M',
    template: 'excel', hideFromTaskbar: true, contentProtection: true,
    muteOnBlur: false, resumeOnExit: true, trayFallback: true
  }
}
const source: SourceConfig = {
  id: 'same-id', name: 'Old source', api: 'https://old.example.test/api',
  enabled: true, allowLocalNetwork: false, createdAt: 1,
  headers: { referer: 'https://private.example.test/old', userAgent: 'private-source-old' }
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
function home(name: string): HomeResponse {
  return {
    rows: [{ key: 'latest', title: 'Latest', items: [{ key: name, name, sources: [] }] }],
    updatedAt: 1, cached: false
  }
}
function snapshotPath(): string {
  return join(state.directory, 'home-cache.json')
}
function payload(): { key: string; savedAt: number; data: HomeResponse } {
  return JSON.parse(readFileSync(snapshotPath(), 'utf-8'))
}
function writeSnapshot(key: string, data: HomeResponse, savedAt = Date.now()): void {
  writeFileSync(snapshotPath(), JSON.stringify({ key, data, savedAt }), 'utf-8')
}

const changes: Array<{
  name: string
  source?: Partial<SourceConfig>
  settings?: Partial<AppSettings>
}> = [
  { name: 'API', source: { api: 'https://new.example.test/api' } },
  { name: 'name', source: { name: 'New source' } },
  { name: 'enabled', source: { enabled: false } },
  { name: 'LAN consent', source: { allowLocalNetwork: true } },
  { name: 'Referer', source: { headers: { ...source.headers, referer: 'https://private.example.test/new' } } },
  { name: 'source UA', source: { headers: { ...source.headers, userAgent: 'private-source-new' } } },
  { name: 'default UA', settings: { defaultUserAgent: 'private-default-new' } }
]

beforeEach(() => {
  state.directory = mkdtempSync(join(tmpdir(), 'libretv-home-cache-race-'))
  clearHomeSnapshot()
  homeMock.mockReset().mockResolvedValue(home('default'))
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network is forbidden in snapshot regressions') }))
})
afterEach(() => {
  clearHomeSnapshot()
  rmSync(state.directory, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

describe('home snapshot identity and persistence', () => {
  it.each(changes)('uses the catalog fingerprint after changing $name', async (change) => {
    homeMock.mockResolvedValueOnce(home('old')).mockResolvedValueOnce(home('new'))
    await getHome(settings, [source], true)
    expect(payload().key).toBe(catalogSourceKey([source], settings.defaultUserAgent))
    const nextSource = { ...source, ...change.source }
    const nextSettings = { ...settings, ...change.settings }
    expect(loadHomeSnapshot([nextSource], nextSettings)).toBeNull()
    expect((await getHome(nextSettings, [nextSource])).rows[0].items[0].name).toBe('new')
    expect(payload().key).toBe(catalogSourceKey([nextSource], nextSettings.defaultUserAgent))
    expect(loadHomeSnapshot([source], settings)).toBeNull()
    expect(loadHomeSnapshot([nextSource], nextSettings)?.cached).toBe(true)
    expect(homeMock).toHaveBeenCalledTimes(2)
    expect(payload().key).not.toContain('private')
    expect(readdirSync(state.directory)).toEqual(['home-cache.json'])
  })

  it('does not accept an old id-only snapshot and preserves fresh/stale/expired behavior', async () => {
    writeSnapshot(source.id, home('legacy'))
    expect(loadHomeSnapshot([source], settings)).toBeNull()
    homeMock.mockResolvedValueOnce(home('new'))
    await getHome(settings, [source])
    expect((await getHome(settings, [source])).cached).toBe(true)
    expect(homeMock).toHaveBeenCalledTimes(1)
    const key = catalogSourceKey([source], settings.defaultUserAgent)
    writeSnapshot(key, home('stale'), Date.now() - 11 * 60 * 1000)
    expect(loadHomeSnapshot([source], settings)?.stale).toBe(true)
    writeSnapshot(key, home('expired'), Date.now() - 25 * 60 * 60 * 1000)
    expect(loadHomeSnapshot([source], settings)).toBeNull()
    writeSnapshot(key, { rows: [], updatedAt: 1, cached: false })
    expect(loadHomeSnapshot([source], settings)).toBeNull()
    writeFileSync(snapshotPath(), 'invalid JSON', 'utf-8')
    expect(loadHomeSnapshot([source], settings)).toBeNull()
  })

  it.each(['getHome', 'warmHome'] as const)('clear retires an old %s callback before it can recreate the file', async (reader) => {
    writeSnapshot(catalogSourceKey([source], settings.defaultUserAgent), home('saved'), Date.now() - 11 * 60 * 1000)
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise)
    const request = reader === 'getHome' ? getHome(settings, [source], true) : warmHome(settings, [source])
    expect(existsSync(snapshotPath())).toBe(true)
    clearHomeSnapshot()
    expect(existsSync(snapshotPath())).toBe(false)
    pending.resolve(home('old'))
    await pending.promise
    await request
    expect(existsSync(snapshotPath())).toBe(false)
    expect(readdirSync(state.directory)).toEqual([])
  })

  it.each(['getHome', 'warmHome'] as const)('late %s after clear cannot overwrite a replacement with the same key', async (reader) => {
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(home('new'))
    const request = reader === 'getHome' ? getHome(settings, [source], true) : warmHome(settings, [source])
    clearHomeSnapshot()
    await getHome(settings, [source], true)
    const committed = readFileSync(snapshotPath(), 'utf-8')
    pending.resolve(home('old'))
    await pending.promise
    await request
    expect(readFileSync(snapshotPath(), 'utf-8')).toBe(committed)
    expect(payload().data.rows[0].items[0].name).toBe('new')
  })

  it.each(changes)('an older source request cannot overwrite a new $name snapshot', async (change) => {
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(home('new'))
    const oldRequest = getHome(settings, [source], true)
    const nextSource = { ...source, ...change.source }
    const nextSettings = { ...settings, ...change.settings }
    await getHome(nextSettings, [nextSource], true)
    const committed = readFileSync(snapshotPath(), 'utf-8')
    pending.resolve(home('old'))
    await oldRequest
    expect(readFileSync(snapshotPath(), 'utf-8')).toBe(committed)
    expect(loadHomeSnapshot([nextSource], nextSettings)?.rows[0].items[0].name).toBe('new')
  })

  it('a new warmup retires an older warmup without an explicit clear', async () => {
    const oldPending = deferred<HomeResponse>()
    const newPending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(oldPending.promise).mockReturnValueOnce(newPending.promise)
    const nextSource = { ...source, api: 'https://new.example.test/api' }
    warmHome(settings, [source])
    warmHome(settings, [nextSource])
    newPending.resolve(home('new'))
    await newPending.promise
    const committed = readFileSync(snapshotPath(), 'utf-8')
    oldPending.resolve(home('old'))
    await oldPending.promise
    expect(readFileSync(snapshotPath(), 'utf-8')).toBe(committed)
    expect(payload().key).toBe(catalogSourceKey([nextSource], settings.defaultUserAgent))
  })

  it('a snapshot cache hit retires pending writers for another source', async () => {
    const nextSource = { ...source, api: 'https://new.example.test/api' }
    writeSnapshot(catalogSourceKey([nextSource], settings.defaultUserAgent), home('saved-new'))
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise)
    const oldRequest = getHome(settings, [source], true)
    expect((await getHome(settings, [nextSource])).rows[0].items[0].name).toBe('saved-new')
    pending.resolve(home('old'))
    await oldRequest
    expect(payload().data.rows[0].items[0].name).toBe('saved-new')
    expect(homeMock).toHaveBeenCalledTimes(1)
  })

  it('a fresh warmup cache hit also retires pending writers for another source', async () => {
    const nextSource = { ...source, api: 'https://new.example.test/api' }
    writeSnapshot(catalogSourceKey([nextSource], settings.defaultUserAgent), home('saved-new'))
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise)
    warmHome(settings, [source])
    warmHome(settings, [nextSource])
    pending.resolve(home('old'))
    await pending.promise
    expect(payload().data.rows[0].items[0].name).toBe('saved-new')
    expect(homeMock).toHaveBeenCalledTimes(1)
  })

  it('an empty-source warmup retires pending writes without fetching', async () => {
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise)
    warmHome(settings, [source])
    warmHome(settings, [])
    pending.resolve(home('old'))
    await pending.promise
    expect(existsSync(snapshotPath())).toBe(false)
    expect(homeMock).toHaveBeenCalledTimes(1)
  })

  it('does not revive an earlier writer when source identity switches A to B to A', async () => {
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(home('B')).mockResolvedValueOnce(home('new A'))
    const oldRequest = getHome(settings, [source], true)
    await getHome(settings, [{ ...source, api: 'https://b.example.test/api' }], true)
    await getHome(settings, [source], true)
    pending.resolve(home('old A'))
    await oldRequest
    expect(payload().data.rows[0].items[0].name).toBe('new A')
  })

  it('captures the key before await instead of relabeling old data with mutated inputs', async () => {
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise)
    const mutableSource = { ...source, headers: { ...source.headers } }
    const mutableSettings = { ...settings }
    const request = getHome(mutableSettings, [mutableSource], true)
    mutableSource.api = 'https://mutated.example.test/api'
    mutableSource.headers.userAgent = 'mutated-agent'
    mutableSettings.defaultUserAgent = 'mutated-default'
    pending.resolve(home('old'))
    await request
    expect(payload().key).toBe(catalogSourceKey([source], settings.defaultUserAgent))
    expect(loadHomeSnapshot([mutableSource], mutableSettings)).toBeNull()
  })

  it('warmup skips a fresh matching snapshot, refreshes a stale one and consumes rejection', async () => {
    const key = catalogSourceKey([source], settings.defaultUserAgent)
    writeSnapshot(key, home('fresh'))
    warmHome(settings, [source])
    expect(homeMock).not.toHaveBeenCalled()
    writeSnapshot(key, home('stale'), Date.now() - 11 * 60 * 1000)
    const pending = deferred<HomeResponse>()
    homeMock.mockReturnValueOnce(pending.promise)
    warmHome(settings, [source])
    expect(homeMock).toHaveBeenCalledWith(settings, [source], true)
    pending.reject(new Error('offline'))
    await pending.promise.catch(() => undefined)
    expect(payload().data.rows[0].items[0].name).toBe('stale')
  })
})
