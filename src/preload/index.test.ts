import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { LibretvApi } from './index'
import './index'

const electron = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  exposeInMainWorld: vi.fn()
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: { invoke: electron.invoke, on: electron.on, removeListener: electron.removeListener }
}))

const api = electron.exposeInMainWorld.mock.calls.find(([name]) => name === 'libretv')?.[1] as LibretvApi

describe('source permission preload payloads', () => {
  beforeEach(() => {
    electron.invoke.mockClear()
  })

  it('forwards updates without any renderer supplied address or file path', () => {
    for (const [method, channel] of [
      ['status', IPC.updateStatus], ['check', IPC.updateCheck], ['download', IPC.updateDownload],
      ['cancel', IPC.updateCancel], ['install', IPC.updateInstall]
    ] as const) {
      api.updates[method]()
      expect(electron.invoke).toHaveBeenLastCalledWith(channel)
    }
  })

  it('forwards fresh detail and binds search progress listeners with removable identity', () => {
    const detail = { sourceId: 'vod-source', vodId: 'episode-1', fresh: true }
    api.vod.detail(detail)
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.detail, detail)
    api.vod.searchPage({ keyword: 'test', page: 1, requestId: 'search-1' })
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.searchPage, { keyword: 'test', page: 1, requestId: 'search-1' })
    const callback = vi.fn()
    const off = api.vod.onSearchProgress(callback)
    const listener = electron.on.mock.calls.at(-1)![1] as (event: unknown, progress: unknown) => void
    const progress = { requestId: 'search-1', done: false }
    listener({}, progress)
    expect(callback).toHaveBeenCalledWith(progress)
    off()
    expect(electron.removeListener).toHaveBeenLastCalledWith(IPC.searchProgress, listener)
    api.vod.cancelSearch('search-1')
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.searchCancel, 'search-1')
  })

  it('forwards explicit VOD source permission and revocation', () => {
    for (const allowLocalNetwork of [false, true]) {
      const payload = { name: 'VOD', api: 'http://192.168.1.20/api', allowLocalNetwork }
      api.sources.add(payload)
      expect(electron.invoke).toHaveBeenLastCalledWith(IPC.sourcesAdd, payload)
      const patch = { id: 'vod-source', allowLocalNetwork }
      api.sources.update(patch)
      expect(electron.invoke).toHaveBeenLastCalledWith(IPC.sourcesUpdate, patch)
    }
  })

  it('forwards discovery and selection by saved source and route ID only', () => {
    const payload = { name: '线路发现', api: '', provider: 'dyxia' as const }
    api.sources.add(payload)
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.sourcesAdd, payload)
    api.sources.discover('discovery-source')
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.sourcesDiscover, 'discovery-source')
    api.sources.selectRoute('discovery-source', 'route-1')
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.sourcesSelectRoute, { id: 'discovery-source', routeId: 'route-1' })
  })

  it('forwards explicit live source permission and revocation', () => {
    for (const allowLocalNetwork of [false, true]) {
      const payload = { name: 'Live', url: 'http://192.168.1.20/live.m3u', allowLocalNetwork }
      api.live.sourcesAdd(payload)
      expect(electron.invoke).toHaveBeenLastCalledWith(IPC.liveSourcesAdd, payload)
      const patch = { id: 'live-source', allowLocalNetwork }
      api.live.sourcesUpdate(patch)
      expect(electron.invoke).toHaveBeenLastCalledWith(IPC.liveSourcesUpdate, patch)
    }
  })

  it('forwards source identifiers to resolvePlay without constructing a grant', () => {
    for (const payload of [
      { url: 'http://192.168.1.20/video.m3u8', sourceId: 'vod-source' },
      { url: 'http://192.168.1.20/live.m3u8', liveSourceId: 'live-source' },
      { url: 'https://media.example/video.m3u8' }
    ]) {
      api.vod.resolvePlay(payload)
      expect(electron.invoke).toHaveBeenLastCalledWith(IPC.resolvePlay, payload)
    }
  })

  it('forwards cache lifetime using opaque session IDs', () => {
    const start = { url: 'http://127.0.0.1:4321/p/issued?url=media', position: 10 }
    api.vod.cacheStart(start)
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.playbackCacheStart, start)
    api.vod.cacheUpdate({ sessionId: 'opaque-session', position: 42 })
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.playbackCacheUpdate, { sessionId: 'opaque-session', position: 42 })
    api.vod.cacheStop({ sessionId: 'opaque-session' })
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.playbackCacheStop, { sessionId: 'opaque-session' })
  })

  it('forwards the issued proxy URL and position to prewarm without extra fields', () => {
    const payload = { url: 'http://127.0.0.1:4321/p/token?url=https%3A%2F%2Fcdn.example%2Fa.m3u8', position: 42 }
    api.vod.prewarmPlayback(payload)
    expect(electron.invoke).toHaveBeenLastCalledWith(IPC.prewarm, payload)
  })
})
