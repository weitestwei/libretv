import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../shared/ipc'
import type { Db } from './store'
import { registerIpc } from './ipc'
import {
  buildProxyUrl, clearVideoCache, configureVideoCache, getVideoCacheStats,
  prewarmPlayback, revokeLocalNetworkOrigin, startPlaybackCache, startProxy,
  stopPlaybackCache, updatePlaybackCache
} from './proxy'
import { discoverDyxiaRoutes } from './dyxiaDiscovery'
import { getDetail, searchCatalog } from './catalog'
import { getUpdater } from './updater'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  db: {} as Db,
  persist: vi.fn(),
  sender: { id: 1, isDestroyed: vi.fn(() => false), on: vi.fn(), once: vi.fn(), send: vi.fn() }
}))

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => state.handlers.set(channel, handler) },
  shell: {}, BrowserWindow: {}, app: { getPath: vi.fn(() => 'C:/libretv-test-profile') }, dialog: {}
}))
vi.mock('./store', () => ({ getDb: () => state.db, persist: state.persist }))
vi.mock('./dyxiaDiscovery', () => ({ discoverDyxiaRoutes: vi.fn() }))
vi.mock('./updater', () => ({ getUpdater: vi.fn() }))
vi.mock('./proxy', () => ({
  buildProxyUrl: vi.fn(() => 'http://127.0.0.1/proxy'),
  revokeLocalNetworkOrigin: vi.fn(), startProxy: vi.fn(async () => ({})), warmSeek: vi.fn(),
  prewarmPlayback: vi.fn(),
  configureVideoCache: vi.fn(), clearVideoCache: vi.fn(), getVideoCacheStats: vi.fn(() => ({ bytes: 0 })),
  startPlaybackCache: vi.fn(), updatePlaybackCache: vi.fn(), stopPlaybackCache: vi.fn()
}))
vi.mock('./catalog', () => ({
  browseCatalog: vi.fn(), clearCatalogCache: vi.fn(), getCacheStats: vi.fn(),
  getDetail: vi.fn(), markSourceHealthy: vi.fn(), searchCatalog: vi.fn()
}))
vi.mock('./homeCache', () => ({ clearHomeSnapshot: vi.fn(), getHome: vi.fn() }))
vi.mock('./stealth', () => ({
  enterStealth: vi.fn(), exitStealth: vi.fn(), getStealthState: vi.fn(),
  refreshStealthShortcuts: vi.fn(), setStealthRecording: vi.fn()
}))

const source = (patch = {}) => ({
  id: 'vod-local', name: 'Local CMS', api: 'http://192.168.1.20:8080/api.php/provide/vod',
  enabled: true, createdAt: 1, ...patch
})
const liveSource = (patch = {}) => ({
  id: 'live-local', name: 'Local IPTV', url: 'http://192.168.1.20:8080/list.m3u',
  enabled: true, createdAt: 1, ...patch
})
function invoke(channel: string, payload: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`Missing handler: ${channel}`)
  return handler({ sender: state.sender }, payload)
}
function resolveOptions(): unknown {
  return vi.mocked(buildProxyUrl).mock.calls.at(-1)?.[1]
}

beforeEach(() => {
  vi.clearAllMocks()
  state.handlers.clear()
  state.db = {
    sources: [], liveSources: [], favorites: [], history: [], liveFavorites: [],
    inlineChannels: {}, liveCache: {},
    settings: {
      defaultUserAgent: 'test-agent', adFilter: false, requestTimeoutMs: 1000,
      autoNext: true, rememberProgress: true, searchConcurrency: 4,
      videoCacheContinuous: true, videoCacheMaxMb: 4096,
      stealth: {
        enabled: false, hotkey: 'Control+Alt+M', panicHotkey: 'Control+Alt+Shift+M',
        template: 'excel', hideFromTaskbar: true, contentProtection: true,
        muteOnBlur: false, resumeOnExit: true, trayFallback: true
      }
    }
  } as Db
  registerIpc(() => true)
})

describe('search ownership and update IPC', () => {
  it('passes fresh detail only as a cache refresh option', async () => {
    state.db.sources.push(source({ id: 'fresh-source', api: 'https://cms.example/api' }))
    await invoke(IPC.detail, { sourceId: 'fresh-source', vodId: '1', fresh: true })
    expect(getDetail).toHaveBeenLastCalledWith(state.db.sources[0], '1', state.db.settings, { fresh: true })
    await expect(invoke(IPC.detail, { sourceId: 'fresh-source', vodId: '1', fresh: 'yes' })).rejects.toThrow('详情参数')
  })

  it('keeps cancellation scoped to the calling sender and stops progress after cancellation', async () => {
    let finish!: (value: never) => void
    let signal!: AbortSignal
    let progress!: NonNullable<NonNullable<Parameters<typeof searchCatalog>[4]>['onProgress']>
    vi.mocked(searchCatalog).mockImplementationOnce((_settings, _sources, _keyword, _page, options) => {
      signal = options!.signal!
      progress = options!.onProgress!
      return new Promise((resolve) => { finish = resolve })
    })
    const pending = invoke(IPC.searchPage, { keyword: 'test', page: 1, requestId: 'owned-search' })
    const snapshot = { response: { keyword: 'test', page: 1, pageCount: 1, total: 0, cached: false, hasMore: false, items: [], stats: [] }, completedSources: 0, totalSources: 1, done: false }
    progress(snapshot)
    expect(state.sender.send).toHaveBeenLastCalledWith(IPC.searchProgress, { requestId: 'owned-search', ...snapshot })
    expect(state.handlers.get(IPC.searchCancel)!({ sender: { ...state.sender, id: 2 } }, 'owned-search')).toBe(false)
    expect(signal.aborted).toBe(false)
    expect(invoke(IPC.searchCancel, 'owned-search')).toBe(true)
    expect(signal.aborted).toBe(true)
    state.sender.send.mockClear()
    progress(snapshot)
    expect(state.sender.send).not.toHaveBeenCalled()
    finish(snapshot.response as never)
    await pending
  })

  it('cancels searches on document navigation', async () => {
    let signal!: AbortSignal
    let finish!: (value: never) => void
    vi.mocked(searchCatalog).mockImplementationOnce((_settings, _sources, _keyword, _page, options) => {
      signal = options!.signal!
      return new Promise((resolve) => { finish = resolve })
    })
    const pending = invoke(IPC.searchPage, { keyword: 'test', requestId: 'navigation-search' })
    const navigate = state.sender.on.mock.calls.find(([name]) => name === 'did-start-navigation')![1]
    navigate({}, 'file:///new-document', false, true)
    expect(signal.aborted).toBe(true)
    finish({} as never)
    await pending
  })

  it('retires searches registered by the old document after navigation started', async () => {
    vi.mocked(searchCatalog).mockResolvedValueOnce({} as never)
    await invoke(IPC.searchPage, { keyword: 'first', requestId: 'before-navigation' })
    const navigate = state.sender.on.mock.calls.find(([name]) => name === 'did-start-navigation')![1]
    navigate({}, 'file:///new-document', false, true)

    let signal!: AbortSignal
    let finish!: (value: never) => void
    let progress!: NonNullable<NonNullable<Parameters<typeof searchCatalog>[4]>['onProgress']>
    vi.mocked(searchCatalog).mockImplementationOnce((_settings, _sources, _keyword, _page, options) => {
      signal = options!.signal!
      progress = options!.onProgress!
      return new Promise((resolve) => { finish = resolve })
    })
    const pending = invoke(IPC.searchPage, { keyword: 'test', requestId: 'old-document-search' })
    expect(signal.aborted).toBe(false)
    const commit = state.sender.on.mock.calls.find(([name]) => name === 'did-frame-navigate')![1]
    commit({}, 'file:///subframe', 200, 'OK', false)
    expect(signal.aborted).toBe(false)
    commit({}, 'file:///new-document', 200, 'OK', true)
    expect(signal.aborted).toBe(true)
    expect(invoke(IPC.searchCancel, 'old-document-search')).toBe(false)
    state.sender.send.mockClear()
    progress({ response: {} as never, completedSources: 1, totalSources: 1, done: true })
    expect(state.sender.send).not.toHaveBeenCalled()
    expect(state.sender.on.mock.calls.filter(([name]) => name === 'did-frame-navigate')).toHaveLength(1)
    finish({} as never)
    await pending
  })

  it.each([{ keyword: 'x', requestId: '../x' }, { keyword: 'x', page: 0 }, { keyword: 'x', page: 1.5 }])('rejects malformed search payload %j', async (payload) => {
    await expect(invoke(IPC.searchPage, payload)).rejects.toThrow('搜索参数')
    expect(searchCatalog).not.toHaveBeenCalled()
  })

  it('does not pass forged update URLs or paths to the native updater', () => {
    const updater = { status: vi.fn(), check: vi.fn(), download: vi.fn(), cancel: vi.fn(), install: vi.fn() }
    vi.mocked(getUpdater).mockReturnValue(updater as unknown as ReturnType<typeof getUpdater>)
    for (const [channel, name] of [[IPC.updateStatus, 'status'], [IPC.updateCheck, 'check'], [IPC.updateDownload, 'download'], [IPC.updateCancel, 'cancel'], [IPC.updateInstall, 'install']] as const) {
      invoke(channel, { url: 'http://127.0.0.1/evil.exe', path: 'C:/evil.exe', allowLocalNetwork: true })
      expect(updater[name]).toHaveBeenCalledExactlyOnceWith()
    }
    registerIpc(() => false)
    expect(() => invoke(IPC.updateInstall, {})).toThrow('Untrusted')
    expect(updater.install).toHaveBeenCalledOnce()
  })
})

describe('playback cache IPC lifetime', () => {
  const issue = async (): Promise<string> => {
    state.db.sources.push(source({ id: 'cache-source', api: 'https://cms.example.com/api' }))
    return await invoke(IPC.resolvePlay, { sourceId: 'cache-source', url: 'https://cdn.example.com/vod.m3u8' }) as string
  }

  it('only binds a URL issued to this sender and validates every update', async () => {
    expect(await invoke(IPC.playbackCacheStart, { url: 'https://cdn.example.com/forged.m3u8', position: 0 })).toBeNull()
    expect(startPlaybackCache).not.toHaveBeenCalled()
    const url = await issue()
    vi.mocked(startPlaybackCache).mockResolvedValueOnce('cache-id')
    expect(await invoke(IPC.playbackCacheStart, { url, position: 10 })).toBe('cache-id')
    expect(configureVideoCache).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, maxBytes: 4 * 1024 ** 3 }))
    expect(invoke(IPC.playbackCacheUpdate, { sessionId: 'forged', position: 20 })).toBeNull()
    expect(invoke(IPC.playbackCacheUpdate, { sessionId: 'cache-id', position: Number.NaN })).toBeNull()
    expect(updatePlaybackCache).not.toHaveBeenCalled()
    invoke(IPC.playbackCacheUpdate, { sessionId: 'cache-id', position: 20 })
    expect(updatePlaybackCache).toHaveBeenCalledExactlyOnceWith('cache-id', 20, undefined)
    invoke(IPC.playbackCacheUpdate, { sessionId: 'cache-id', position: 21, paused: true })
    expect(updatePlaybackCache).toHaveBeenLastCalledWith('cache-id', 21, true)
    expect(invoke(IPC.playbackCacheUpdate, { sessionId: 'cache-id', position: 21, paused: 'yes' })).toBeNull()
    expect(updatePlaybackCache).toHaveBeenCalledTimes(2)
    const handler = state.handlers.get(IPC.playbackCacheStop)!
    expect(handler({ sender: { ...state.sender, id: 2 } }, { sessionId: 'cache-id' })).toBe(false)
    expect(invoke(IPC.playbackCacheStop, { sessionId: 'cache-id' })).toBe(true)
    expect(stopPlaybackCache).toHaveBeenCalledExactlyOnceWith('cache-id')
  })

  it('retires a pending binding if the source is removed', async () => {
    const url = await issue()
    let finish!: (value: string) => void
    vi.mocked(startPlaybackCache).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const pending = invoke(IPC.playbackCacheStart, { url, position: 0 })
    invoke(IPC.sourcesRemove, 'cache-source')
    finish('late-cache')
    expect(await pending).toBeNull()
    expect(stopPlaybackCache).toHaveBeenCalledWith('late-cache')
  })

  it('releases active work on document navigation and includes video cache in clear', async () => {
    const url = await issue()
    vi.mocked(startPlaybackCache).mockResolvedValueOnce('active-cache')
    await invoke(IPC.playbackCacheStart, { url, position: 0 })
    const navigate = state.sender.on.mock.calls.find(([name]) => name === 'did-start-navigation')?.[1]
    navigate({}, 'file:///new-document', false, true)
    expect(stopPlaybackCache).toHaveBeenCalledWith('active-cache')
    expect(invoke(IPC.cacheStats, undefined)).toMatchObject({ videoBytes: 0 })
    expect(getVideoCacheStats).toHaveBeenCalled()
    expect(await invoke(IPC.cacheClear, undefined)).toBe(true)
    expect(clearVideoCache).toHaveBeenCalledOnce()
  })
})

describe('explicit route discovery IPC', () => {
  const fixture = () => ({
    routes: [{ id: '1', name: '测试线路', logic: 'https://logic.example.com', cache: 'https://cache.example.com' }],
    fetchedAt: Date.now(), errors: []
  })
  const addDiscovery = () => invoke(IPC.sourcesAdd, { name: '线路发现', api: '', provider: 'dyxia' }) as typeof state.db.sources[number]

  it('adds an opt-in source without network calls or inherited CMS permissions', async () => {
    const item = addDiscovery()
    expect(item).toMatchObject({ provider: 'dyxia', api: '', allowLocalNetwork: false })
    expect(discoverDyxiaRoutes).not.toHaveBeenCalled()
    await expect(invoke(IPC.sourcesTest, item.id)).resolves.toMatchObject({ ok: false, error: expect.stringContaining('刷新线路') })
    for (const extra of [{ api: 'https://api.example.com' }, { allowLocalNetwork: true }, { preferredRouteId: '1' }]) {
      expect(() => invoke(IPC.sourcesAdd, { name: 'bad', api: '', provider: 'dyxia', ...extra })).toThrow()
    }
  })

  it('only selects a native-discovered route and persists its ID', async () => {
    const item = addDiscovery()
    expect(() => invoke(IPC.sourcesSelectRoute, { id: item.id, routeId: '1' })).toThrow(/刷新/)
    vi.mocked(discoverDyxiaRoutes).mockResolvedValueOnce(fixture())
    await invoke(IPC.sourcesDiscover, item.id)
    const saved = invoke(IPC.sourcesSelectRoute, { id: item.id, routeId: '1' })
    expect(saved).toMatchObject({ api: '', preferredRouteId: '1' })
    expect(() => invoke(IPC.sourcesSelectRoute, { id: item.id, routeId: 'injected' })).toThrow(/刷新/)
    expect(() => invoke(IPC.sourcesUpdate, { id: item.id, preferredRouteId: 'injected' })).toThrow(/未知字段/)
    expect(() => invoke(IPC.sourcesUpdate, { id: item.id, provider: 'cms' })).toThrow(/源类型/)
  })

  it('refuses playback until a discovered route is selected, then allows it', async () => {
    const item = addDiscovery()
    await expect(invoke(IPC.resolvePlay, {
      sourceId: item.id, url: 'https://cdn.example.com/movie.m3u8'
    }) as Promise<unknown>).rejects.toThrow('请先刷新线路并选择一条线路')
    expect(buildProxyUrl).not.toHaveBeenCalled()
    vi.mocked(discoverDyxiaRoutes).mockResolvedValueOnce(fixture())
    await invoke(IPC.sourcesDiscover, item.id)
    const saved = invoke(IPC.sourcesSelectRoute, { id: item.id, routeId: '1' }) as { routeLogic?: string }
    expect(saved.routeLogic).toBe('https://logic.example.com')
    await invoke(IPC.resolvePlay, { sourceId: item.id, url: 'https://cdn.example.com/movie.m3u8' })
    expect(buildProxyUrl).toHaveBeenCalledOnce()
  })

  it('retires an in-flight result when its source is disabled or removed', async () => {
    for (const action of ['disable', 'remove']) {
      const item = addDiscovery()
      let finish!: (value: ReturnType<typeof fixture>) => void
      vi.mocked(discoverDyxiaRoutes).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      const work = invoke(IPC.sourcesDiscover, item.id) as Promise<unknown>
      if (action === 'disable') invoke(IPC.sourcesUpdate, { id: item.id, enabled: false })
      else invoke(IPC.sourcesRemove, item.id)
      finish(fixture())
      await expect(work).rejects.toThrow(/已变更/)
      expect(() => invoke(IPC.sourcesSelectRoute, { id: item.id, routeId: '1' })).toThrow(/刷新/)
    }
  })

  it('deduplicates simultaneous refreshes and rejects CMS or disabled sources', async () => {
    const item = addDiscovery()
    let finish!: (value: ReturnType<typeof fixture>) => void
    vi.mocked(discoverDyxiaRoutes).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const first = invoke(IPC.sourcesDiscover, item.id)
    const second = invoke(IPC.sourcesDiscover, item.id)
    expect(discoverDyxiaRoutes).toHaveBeenCalledOnce()
    finish(fixture())
    await Promise.all([first, second])
    invoke(IPC.sourcesUpdate, { id: item.id, enabled: false })
    expect(() => invoke(IPC.sourcesDiscover, item.id)).toThrow(/启用/)
    state.db.sources.push(source())
    expect(() => invoke(IPC.sourcesDiscover, 'vod-local')).toThrow(/启用/)
  })
})

describe('source-scoped LAN IPC permissions', () => {  it('rejects malformed settings without mutating or persisting; accepts bounded valid settings', () => {
    const settings = state.db.settings
    for (const patch of [
      { searchConcurrency: Number.NaN },
      { searchConcurrency: Number.POSITIVE_INFINITY },
      { searchConcurrency: 0 },
      { requestTimeoutMs: 2_000 },
      { autoNext: 'true' },
      { videoCacheContinuous: 'true' },
      { videoCacheMaxMb: 255 },
      { videoCacheMaxMb: 16385 },
      { videoCacheMaxMb: 1024.5 },
      { videoCacheMaxMb: Number.NaN },
      { defaultUserAgent: 'agent\r\nInjected: true' },
      { unexpected: true }
    ]) {
      expect(() => invoke(IPC.settingsUpdate, patch)).toThrow()
      expect(state.db.settings).toBe(settings)
    }
    expect(state.persist).not.toHaveBeenCalled()
    invoke(IPC.settingsUpdate, { searchConcurrency: 20, requestTimeoutMs: 60_000, adFilter: true })
    expect(state.db.settings.searchConcurrency).toBe(20)
    expect(state.db.settings.requestTimeoutMs).toBe(60_000)
    expect(state.persist).toHaveBeenCalledOnce()
  })

  it('deduplicates source order and rejects malformed order before mutation', () => {
    state.db.sources.push(source({ id: 'one' }), source({ id: 'two' }))
    const initial = [...state.db.sources]
    expect(() => invoke(IPC.sourcesReorder, ['one', null])).toThrow(/排序/)
    expect(state.db.sources).toEqual(initial)
    expect(state.persist).not.toHaveBeenCalled()
    const reordered = invoke(IPC.sourcesReorder, ['two', 'two', 'one']) as typeof state.db.sources
    expect(reordered.map((item) => item.id)).toEqual(['two', 'one'])
    expect(state.persist).toHaveBeenCalledOnce()
  })

  it('accepts ordinary header characters and rejects control characters', () => {
    const created = invoke(IPC.sourcesAdd, {
      name: 'Web & media', api: 'https://example.test/api',
      referer: 'https://example.test/watch?id=1&name=movie', userAgent: 'Mozilla/5.0 (Windows NT 10.0)'
    }) as { headers?: { referer?: string } }
    expect(created.headers?.referer).toContain('&')
    expect(() => invoke(IPC.sourcesAdd, {
      name: 'bad', api: 'https://example.test/api', userAgent: 'Mozilla\r\nInjected: true'
    })).toThrow(/User-Agent/)
  })

  it('revocation during proxy startup cannot reissue a saved-source LAN grant', async () => {
    let resolveStart!: (value: Awaited<ReturnType<typeof startProxy>>) => void
    vi.mocked(startProxy).mockImplementationOnce(() => new Promise((resolve) => { resolveStart = resolve }))
    state.db.sources.push(source({ allowLocalNetwork: true }))
    const pending = invoke(IPC.resolvePlay, {
      sourceId: 'vod-local', url: 'http://192.168.1.20:8080/video.m3u8'
    })
    invoke(IPC.sourcesRemove, 'vod-local')
    resolveStart({ base: 'http://127.0.0.1', token: 'test-token' })
    await pending
    expect(resolveOptions()).toHaveProperty('localNetworkOrigin', undefined)
  })

  it('untrusted sender cannot add a source or issue a playback grant', () => {
    state.handlers.clear()
    registerIpc(() => false)
    expect(() => invoke(IPC.sourcesAdd, { name: 'test', api: 'http://192.168.1.20/api', allowLocalNetwork: true })).toThrow('Untrusted IPC sender')
    expect(() => invoke(IPC.resolvePlay, { url: 'http://192.168.1.20/a' })).toThrow('Untrusted IPC sender')
    expect(state.persist).not.toHaveBeenCalled()
    expect(buildProxyUrl).not.toHaveBeenCalled()
  })
  it('manual sources default to no consent and accept only explicit true', () => {
    invoke(IPC.sourcesAdd, { name: 'no grant', api: 'http://192.168.1.20/api' })
    invoke(IPC.liveSourcesAdd, { name: 'grant', url: 'http://192.168.1.20/list.m3u', allowLocalNetwork: true })
    expect(state.db.sources[0].allowLocalNetwork).toBe(false)
    expect(state.db.liveSources[0].allowLocalNetwork).toBe(true)
    expect(() => invoke(IPC.sourcesAdd, { name: 'credentials', api: 'http://user:password@example.test/api' })).toThrow(/凭据/)
  })

  it('changing origin drops prior consent even if the patch repeats true', () => {
    const allowLocalNetwork = true
    state.db.sources.push(source({ allowLocalNetwork }))
    invoke(IPC.sourcesUpdate, { id: 'vod-local', api: 'http://192.168.1.21:8080/api', allowLocalNetwork: true })
    expect(state.db.sources[0].allowLocalNetwork).toBe(false)
    expect(revokeLocalNetworkOrigin).toHaveBeenCalledWith('http://192.168.1.20:8080')
    invoke(IPC.sourcesUpdate, { id: 'vod-local', allowLocalNetwork: true })
    expect(state.db.sources[0].allowLocalNetwork).toBe(true)
  })

  it('same-origin path edits preserve consent; disable/remove revoke it', () => {
    const allowLocalNetwork = true
    state.db.sources.push(source({ allowLocalNetwork }))
    invoke(IPC.sourcesUpdate, { id: 'vod-local', api: 'http://192.168.1.20:8080/new-api' })
    expect(state.db.sources[0].allowLocalNetwork).toBe(true)
    expect(revokeLocalNetworkOrigin).not.toHaveBeenCalled()
    invoke(IPC.sourcesUpdate, { id: 'vod-local', enabled: false })
    expect(revokeLocalNetworkOrigin).toHaveBeenCalledWith('http://192.168.1.20:8080')
    invoke(IPC.sourcesRemove, 'vod-local')
    expect(state.db.sources).toHaveLength(0)
    expect(revokeLocalNetworkOrigin).toHaveBeenCalledTimes(2)
  })

  it('IPTV origin changes drop consent and its disposable cache only', () => {
    state.db.liveSources.push(liveSource({ allowLocalNetwork: true }))
    state.db.liveCache['live-local'] = { channels: [], updatedAt: 1, localNetworkOrigin: 'http://192.168.1.20:8080' }
    state.db.inlineChannels['manual-inline'] = [{ id: 'owned', name: 'owned', url: 'http://192.168.1.20:8080/owned', group: '' }]
    invoke(IPC.liveSourcesUpdate, { id: 'live-local', url: 'http://192.168.1.20:8081/list.m3u', allowLocalNetwork: true })
    expect(state.db.liveSources[0].allowLocalNetwork).toBe(false)
    expect(state.db.liveCache['live-local']).toBeUndefined()
    const requestEpoch = [...state.db.liveSources]
    expect(invoke(IPC.liveSourcesRemove, 'live-local')).toBe(true)
    expect(requestEpoch).toHaveLength(1)
    expect(state.db.liveSources).toHaveLength(0)
    expect(state.db.liveCache['live-local']).toBeUndefined()
    expect(state.db.inlineChannels['manual-inline']).toHaveLength(1)
  })

  it('playback uses saved source consent and the exact origin', async () => {
    const allowLocalNetwork = true
    state.db.sources.push(source({ allowLocalNetwork }))
    await invoke(IPC.resolvePlay, { sourceId: 'vod-local', url: 'http://192.168.1.20:8080/video.m3u8' })
    expect(resolveOptions()).toMatchObject({ localNetworkOrigin: 'http://192.168.1.20:8080' })
    await invoke(IPC.resolvePlay, { sourceId: 'vod-local', url: 'http://192.168.1.21:8080/video.m3u8' })
    expect(resolveOptions()).toHaveProperty('localNetworkOrigin', undefined)
    state.db.sources[0].enabled = false
    await invoke(IPC.resolvePlay, { sourceId: 'vod-local', url: 'http://192.168.1.20:8080/video.m3u8' })
    expect(resolveOptions()).toHaveProperty('localNetworkOrigin', undefined)
  })

  it('renderer-supplied permission without a saved source is ignored', async () => {
    await invoke(IPC.resolvePlay, {
      url: 'http://192.168.1.20:8080/video.m3u8', allowLocalNetwork: true,
      localNetworkOrigin: 'http://192.168.1.20:8080'
    })
    expect(resolveOptions()).toHaveProperty('localNetworkOrigin', undefined)
  })

  it('IPTV requires trusted fetch provenance; old/public-redirected caches get no grant', async () => {
    state.db.liveSources.push(liveSource({ allowLocalNetwork: true }))
    const request = { liveSourceId: 'live-local', url: 'http://192.168.1.20:8080/video.m3u8' }
    state.db.liveCache['live-local'] = { channels: [], updatedAt: 1 }
    await invoke(IPC.resolvePlay, request)
    expect(resolveOptions()).toHaveProperty('localNetworkOrigin', undefined)
    state.db.liveCache['live-local'].localNetworkOrigin = 'http://192.168.1.20:8080'
    await invoke(IPC.resolvePlay, request)
    expect(resolveOptions()).toMatchObject({ localNetworkOrigin: 'http://192.168.1.20:8080' })
  })

  it('subscription JSON cannot authorize itself', async () => {
    await invoke(IPC.importSubscription, { text: JSON.stringify({ sources: [
      { name: 'imported', api: 'http://192.168.1.20/api.php/provide/vod', allowLocalNetwork: true }
    ] }) })
    expect(state.db.sources).toHaveLength(1)
    expect(state.db.sources[0].allowLocalNetwork).not.toBe(true)
  })
})

describe('起播预热 IPC', () => {
  it('只转发代理 URL 和位置，拒绝不可信发送者与非法参数', async () => {
    registerIpc(() => false)
    expect(() => invoke(IPC.prewarm, { url: 'http://127.0.0.1/p/t?url=x', position: 0 }))
      .toThrow('Untrusted IPC sender')

    registerIpc(() => true)
    for (const payload of [
      undefined,
      {},
      { url: '', position: 0 },
      { url: 'x'.repeat(16385), position: 0 },
      { url: 'http://127.0.0.1/p/t?url=x', position: -1 },
      { url: 'http://127.0.0.1/p/t?url=x', position: Number.NaN },
      { url: 'http://127.0.0.1/p/t?url=x', position: 24 * 3600 + 1 }
    ]) {
      expect(invoke(IPC.prewarm, payload)).toBe(false)
    }
    expect(prewarmPlayback).not.toHaveBeenCalled()

    const forged = {
      url: 'http://127.0.0.1/p/t?url=x',
      position: 12,
      localNetworkOrigin: 'http://192.168.1.20',
      lan: 'forged',
      allowLocalNetwork: true
    }
    vi.mocked(prewarmPlayback).mockResolvedValueOnce(true)
    expect(await invoke(IPC.prewarm, forged)).toBe(true)
    expect(prewarmPlayback).toHaveBeenCalledWith(forged.url, 12)
    expect(vi.mocked(prewarmPlayback).mock.calls.at(-1)).toHaveLength(2)
  })
})
