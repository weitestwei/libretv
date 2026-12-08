import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '@shared/updates'

type BridgeWindow = EventTarget & {
  NativeBridge?: {
    invoke?: ReturnType<typeof vi.fn>
    postMessage?: ReturnType<typeof vi.fn>
    onmessage?: (event: { data: unknown }) => void
  }
  __nativeCallback?: (id: string, result: string) => void
  __nativeSessionPrefix?: string
  __nativeSessionConnect?: () => void
  __nativePlaybackCmd?: ReturnType<typeof vi.fn>
}

let bridgeWindow: BridgeWindow
let nativeInvoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  nativeInvoke = vi.fn()
  bridgeWindow = Object.assign(new EventTarget(), { NativeBridge: { invoke: nativeInvoke } })
  vi.stubGlobal('window', bridgeWindow)
})

afterEach(() => {
  bridgeWindow.dispatchEvent(new Event('pagehide'))
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function lastId(): string {
  return nativeInvoke.mock.calls.at(-1)![2] as string
}

function reply(id: string, result: unknown): void {
  bridgeWindow.__nativeCallback!(id, JSON.stringify(result))
}

function useMessageTransport(): ReturnType<typeof vi.fn> {
  const postMessage = vi.fn()
  bridgeWindow.NativeBridge = { postMessage, invoke: nativeInvoke }
  return postMessage
}

function messages(postMessage: ReturnType<typeof vi.fn>, type: string): Array<Record<string, unknown>> {
  return postMessage.mock.calls.map(([text]) => JSON.parse(text as string) as Record<string, unknown>)
    .filter((message) => message.type === type)
}

function nativeMessage(payload: Record<string, unknown>): void {
  bridgeWindow.NativeBridge!.onmessage!({ data: JSON.stringify(payload) })
}

describe('Android bridge document message sessions', () => {
  it('forwards search progress only for the active document and supports unsubscribe', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    const prefix = bridgeWindow.__nativeSessionPrefix!
    nativeMessage({ type: 'ready', prefix })
    const listener = vi.fn()
    const off = androidApi.vod.onSearchProgress(listener)
    const progress = { requestId: 'search-1', response: { items: [], hasMore: true }, completedSources: 1, totalSources: 2, done: false }
    nativeMessage({ type: 'search-progress', prefix: '0'.repeat(32), progress })
    expect(listener).not.toHaveBeenCalled()
    nativeMessage({ type: 'search-progress', prefix, progress })
    expect(listener).toHaveBeenCalledExactlyOnceWith(progress)
    off()
    nativeMessage({ type: 'search-progress', prefix, progress })
    expect(listener).toHaveBeenCalledOnce()
    const cancel = androidApi.vod.cancelSearch('search-1')
    const call = messages(postMessage, 'invoke').at(-1)!
    expect(call.method).toBe('vod.cancelSearch')
    expect(JSON.parse(call.args as string)).toEqual({ requestId: 'search-1' })
    nativeMessage({ type: 'callback', prefix, id: call.id, result: '{"ok":true,"data":true}' })
    await cancel
  })

  it('bounds search bridge waiting and propagates a timeout cancellation', async () => {
    const { androidApi } = await import('./androidBridge')
    const search = androidApi.vod.searchPage({ keyword: 'test', requestId: 'timeout-search' })
    const rejected = expect(search).rejects.toThrow('原生调用超时')
    await vi.advanceTimersByTimeAsync(15_000)
    await rejected
    expect(nativeInvoke).toHaveBeenLastCalledWith('vod.cancelSearch', '{"requestId":"timeout-search"}', expect.any(String))
    reply(lastId(), { ok: true, data: true })
  })

  it('forwards fresh details and updater operations without addresses or paths', async () => {
    const { androidApi } = await import('./androidBridge')
    const fresh = androidApi.vod.detail({ sourceId: 'source', vodId: 12, fresh: true })
    expect(nativeInvoke).toHaveBeenLastCalledWith('vod.detail', '{"sourceId":"source","vodId":"12","fresh":true}', expect.any(String))
    reply(lastId(), { ok: true, data: {} })
    await fresh
    for (const method of ['status', 'check', 'download', 'cancel', 'install'] as const) {
      const request = androidApi.updates[method]()
      expect(nativeInvoke).toHaveBeenLastCalledWith(`updates.${method}`, '{}', expect.any(String))
      reply(lastId(), { ok: true, data: { phase: 'unconfigured' } })
      await request
    }
  })

  it('preserves unavailable update snapshots through the document message transport', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    const prefix = bridgeWindow.__nativeSessionPrefix!
    nativeMessage({ type: 'ready', prefix })
    const unavailable: UpdateStatus = {
      phase: 'unavailable', currentVersion: '0.6.6', currentVersionCode: 606,
      downloadedBytes: 0, totalBytes: 0
    }
    for (const method of ['status', 'check'] as const) {
      const request = androidApi.updates[method]()
      const call = messages(postMessage, 'invoke').at(-1)!
      expect(call.method).toBe(`updates.${method}`)
      expect(call.args).toBe('{}')
      nativeMessage({ type: 'callback', prefix, id: call.id, result: JSON.stringify({ ok: true, data: unavailable }) })
      await expect(request).resolves.toEqual(unavailable)
    }
    expect(nativeInvoke).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits for native document handshake and prefers the origin-aware transport to legacy invoke', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    const prefix = bridgeWindow.__nativeSessionPrefix!
    expect(prefix).toMatch(/^[0-9a-f]{32}$/)
    const request = androidApi.system.version()
    expect(messages(postMessage, 'session').at(-1)).toEqual({ type: 'session', prefix })
    expect(messages(postMessage, 'invoke')).toHaveLength(0)
    expect(nativeInvoke).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)

    nativeMessage({ type: 'ready', prefix: '0'.repeat(32) })
    expect(messages(postMessage, 'invoke')).toHaveLength(0)
    nativeMessage({ type: 'ready', prefix })
    const call = messages(postMessage, 'invoke')[0]
    expect(call).toEqual({ type: 'invoke', method: 'system.version', args: '{}', id: `cb_${prefix}_1` })
    nativeMessage({ type: 'ready', prefix })
    expect(messages(postMessage, 'invoke')).toHaveLength(1)
    nativeMessage({ type: 'callback', prefix, id: call.id, result: JSON.stringify({ ok: true, data: 'ready' }) })
    await expect(request).resolves.toBe('ready')
    expect(vi.getTimerCount()).toBe(0)
    expect(nativeInvoke).not.toHaveBeenCalled()
  })

  it('rotates prefix after pagehide and ignores old ready callback and playback messages after restore', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    const oldPrefix = bridgeWindow.__nativeSessionPrefix!
    nativeMessage({ type: 'ready', prefix: oldPrefix })
    const request = androidApi.system.version()
    const requestResult = expect(request).rejects.toThrow('页面已关闭')
    const oldId = messages(postMessage, 'invoke')[0].id
    bridgeWindow.__nativePlaybackCmd = vi.fn()
    bridgeWindow.dispatchEvent(new Event('pagehide'))
    await requestResult
    expect(messages(postMessage, 'pagehide').at(-1)).toEqual({ type: 'pagehide', prefix: oldPrefix })
    expect(vi.getTimerCount()).toBe(0)
    await expect(androidApi.system.version()).rejects.toThrow('页面已关闭')

    bridgeWindow.dispatchEvent(new Event('pageshow'))
    const prefix = bridgeWindow.__nativeSessionPrefix!
    expect(prefix).not.toBe(oldPrefix)
    const fresh = androidApi.system.version()
    nativeMessage({ type: 'ready', prefix: oldPrefix })
    nativeMessage({ type: 'playback', prefix: oldPrefix, command: 'play' })
    nativeMessage({ type: 'callback', prefix: oldPrefix, id: oldId, result: '{"ok":true,"data":"old"}' })
    expect(messages(postMessage, 'invoke')).toHaveLength(1)
    expect(bridgeWindow.__nativePlaybackCmd).not.toHaveBeenCalled()

    nativeMessage({ type: 'ready', prefix })
    const freshId = messages(postMessage, 'invoke')[1].id
    nativeMessage({ type: 'callback', prefix: oldPrefix, id: freshId, result: '{"ok":true,"data":"old"}' })
    expect(vi.getTimerCount()).toBe(1)
    nativeMessage({ type: 'playback', prefix, command: 'seek', positionMs: 1234 })
    expect(bridgeWindow.__nativePlaybackCmd).toHaveBeenCalledWith('seek', 1234)
    nativeMessage({ type: 'callback', prefix, id: freshId, result: '{"ok":true,"data":"fresh"}' })
    await expect(fresh).resolves.toBe('fresh')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retires unsent requests on pagehide and timeout without sending them on later ready', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    const prefix = bridgeWindow.__nativeSessionPrefix!
    const requests = Array.from({ length: 64 }, () => androidApi.system.version())
    const settled = Promise.allSettled(requests)
    await expect(androidApi.system.version()).rejects.toThrow('原生请求过多')
    expect(messages(postMessage, 'invoke')).toHaveLength(0)
    bridgeWindow.dispatchEvent(new Event('pagehide'))
    expect((await settled).every((result) => result.status === 'rejected')).toBe(true)
    nativeMessage({ type: 'ready', prefix })
    expect(messages(postMessage, 'invoke')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    bridgeWindow.dispatchEvent(new Event('pageshow'))
    const freshPrefix = bridgeWindow.__nativeSessionPrefix!
    const timedOut = androidApi.system.version()
    const timedOutResult = expect(timedOut).rejects.toThrow('原生调用超时')
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    await timedOutResult
    nativeMessage({ type: 'ready', prefix: freshPrefix })
    expect(messages(postMessage, 'invoke')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('handles native connect prompts and initial pageshow without replacing a live document prefix', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    const prefix = bridgeWindow.__nativeSessionPrefix!
    bridgeWindow.dispatchEvent(new Event('pageshow'))
    bridgeWindow.__nativeSessionConnect!()
    expect(bridgeWindow.__nativeSessionPrefix).toBe(prefix)
    expect(messages(postMessage, 'session').every((message) => message.prefix === prefix)).toBe(true)
    const request = androidApi.system.version()
    nativeMessage({ type: 'ready', prefix })
    const id = messages(postMessage, 'invoke')[0].id
    nativeMessage({ type: 'callback', prefix, id, result: '{"ok":true,"data":"ok"}' })
    await request
  })

  it('releases pending calls when handshake or invoke transport throws', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    postMessage.mockImplementationOnce(() => { throw new Error('session unavailable') })
    await expect(androidApi.system.version()).rejects.toThrow('session unavailable')
    expect(vi.getTimerCount()).toBe(0)
    nativeMessage({ type: 'ready', prefix: bridgeWindow.__nativeSessionPrefix })
    postMessage.mockImplementationOnce(() => { throw new Error('document destroyed') })
    await expect(androidApi.system.version()).rejects.toThrow('document destroyed')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores malformed channel messages without consuming requests', async () => {
    const postMessage = useMessageTransport()
    const { androidApi } = await import('./androidBridge')
    const prefix = bridgeWindow.__nativeSessionPrefix!
    const request = androidApi.system.version()
    for (const data of ['{invalid', 'null', '42', new ArrayBuffer(8)]) {
      bridgeWindow.NativeBridge!.onmessage!({ data })
    }
    nativeMessage({ type: 'ready', prefix })
    const id = messages(postMessage, 'invoke')[0].id
    nativeMessage({ type: 'callback', prefix, id, result: 42 })
    expect(vi.getTimerCount()).toBe(1)
    nativeMessage({ type: 'callback', prefix, id, result: '{"ok":true,"data":"ok"}' })
    await request
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Android bridge native playback handoff', () => {
  it('passes live identity and opaque provenance to the native player', async () => {
    const { androidApi } = await import('./androidBridge')
    const payload = {
      url: 'http://192.168.1.20/media', kind: 'hls' as const, live: true,
      liveSourceId: 'saved-live-source', playTicket: 'opaque-native-ticket', nested: true
    }
    const request = androidApi.player.play(payload)
    expect(nativeInvoke).toHaveBeenLastCalledWith('player.play', JSON.stringify(payload), lastId())
    reply(lastId(), { ok: true, data: { started: true } })
    await expect(request).resolves.toEqual({ started: true })
  })
})

describe('Android bridge explicit route discovery', () => {
  it('only sends a discovery request on invocation and selects by IDs', async () => {
    const { androidApi } = await import('./androidBridge')
    expect(nativeInvoke).not.toHaveBeenCalled()
    const source = { id: 'discovery-source', name: '线路发现', provider: 'dyxia' as const, api: '', enabled: true, createdAt: 1 }
    const add = androidApi.sources.add({ name: source.name, provider: source.provider, api: '' })
    expect(nativeInvoke).toHaveBeenLastCalledWith('sources.add', JSON.stringify({ name: source.name, provider: 'dyxia', api: '' }), lastId())
    reply(lastId(), { ok: true, data: source })
    await expect(add).resolves.toEqual(source)

    const discover = androidApi.sources.discover(source.id)
    expect(nativeInvoke).toHaveBeenLastCalledWith('sources.discover', JSON.stringify({ id: source.id }), lastId())
    const result = { routes: [{ id: 'route-1', name: '线路一', logic: 'https://logic.example.com', cache: 'https://cache.example.com' }], fetchedAt: 1, errors: [] }
    reply(lastId(), { ok: true, data: result })
    await expect(discover).resolves.toEqual(result)

    const selected = androidApi.sources.selectRoute(source.id, 'route-1')
    expect(nativeInvoke).toHaveBeenLastCalledWith('sources.selectRoute', JSON.stringify({ id: source.id, routeId: 'route-1' }), lastId())
    reply(lastId(), { ok: true, data: { ...source, preferredRouteId: 'route-1' } })
    await expect(selected).resolves.toMatchObject({ preferredRouteId: 'route-1' })
    expect(nativeInvoke).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Android bridge pending request lifecycle', () => {
  it('clears timers for success, native overload, and malformed callbacks', async () => {
    const { androidApi } = await import('./androidBridge')
    const version = androidApi.system.version()
    const id = lastId()
    expect(id.length).toBeLessThanOrEqual(128)
    reply(id, { ok: true, data: '0.6.2' })
    await expect(version).resolves.toBe('0.6.2')
    reply(id, { ok: false, error: 'late duplicate' })
    expect(vi.getTimerCount()).toBe(0)

    const busy = androidApi.system.version()
    const busyResult = expect(busy).rejects.toThrow('原生请求过多')
    reply(lastId(), { ok: false, error: '原生请求过多，请稍后重试' })
    await busyResult

    for (const invalid of ['{invalid', 'null', '{"ok":"true","data":"invalid"}']) {
      const malformed = androidApi.system.version()
      const malformedResult = expect(malformed).rejects.toThrow('原生返回了非法数据')
      bridgeWindow.__nativeCallback!(lastId(), invalid)
      await malformedResult
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('caps unresolved requests and accepts another when a slot is released', async () => {
    const { androidApi } = await import('./androidBridge')
    const requests = Array.from({ length: 64 }, () => androidApi.system.version())
    const settled = Promise.allSettled(requests)
    expect(nativeInvoke).toHaveBeenCalledTimes(64)
    await expect(androidApi.system.version()).rejects.toThrow('原生请求过多')
    expect(nativeInvoke).toHaveBeenCalledTimes(64)
    expect(vi.getTimerCount()).toBe(64)

    reply(nativeInvoke.mock.calls[0][2] as string, { ok: true, data: 'released' })
    const next = androidApi.system.version()
    const nextResult = expect(next).rejects.toThrow('页面已关闭')
    expect(nativeInvoke).toHaveBeenCalledTimes(65)
    expect(vi.getTimerCount()).toBe(64)
    bridgeWindow.dispatchEvent(new Event('pagehide'))
    await nextResult
    const results = await settled
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(63)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('times out absent native callbacks and ignores late results', async () => {
    const { androidApi } = await import('./androidBridge')
    const request = androidApi.music.fetchText('https://example.com/source.json')
    const requestResult = expect(request).rejects.toThrow('原生调用超时')
    const id = lastId()
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    await requestResult
    reply(id, { ok: true, data: 'too late' })
    expect(vi.getTimerCount()).toBe(0)

    const next = androidApi.system.version()
    reply(lastId(), { ok: true, data: 'works' })
    await expect(next).resolves.toBe('works')
  })

  it('rejects on pagehide and accepts fresh IDs after pageshow', async () => {
    const { androidApi } = await import('./androidBridge')
    const request = androidApi.system.version()
    const requestResult = expect(request).rejects.toThrow('页面已关闭')
    const oldId = lastId()
    bridgeWindow.dispatchEvent(new Event('pagehide'))
    await requestResult
    expect(vi.getTimerCount()).toBe(0)
    await expect(androidApi.system.version()).rejects.toThrow('页面已关闭')
    expect(nativeInvoke).toHaveBeenCalledTimes(1)

    bridgeWindow.dispatchEvent(new Event('pageshow'))
    const resumed = androidApi.system.version()
    const currentId = lastId()
    expect(currentId).not.toBe(oldId)
    reply(oldId, { ok: true, data: 'stale' })
    expect(vi.getTimerCount()).toBe(1)
    reply(currentId, { ok: true, data: 'fresh' })
    await expect(resumed).resolves.toBe('fresh')
  })

  it('releases pending slots and timers when native invocation or serialization throws', async () => {
    const { androidApi } = await import('./androidBridge')
    nativeInvoke.mockImplementationOnce(() => { throw new Error('bridge closed') })
    await expect(androidApi.system.version()).rejects.toThrow('bridge closed')
    expect(vi.getTimerCount()).toBe(0)

    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    await expect(androidApi.settings.update(cyclic)).rejects.toThrow()
    expect(vi.getTimerCount()).toBe(0)
    expect(nativeInvoke).toHaveBeenCalledTimes(1)

    delete bridgeWindow.NativeBridge
    await expect(androidApi.system.version()).rejects.toThrow('NativeBridge 未就绪')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses a different document prefix after renderer reinitialization', async () => {
    const first = await import('./androidBridge')
    const request = first.androidApi.system.version()
    const firstId = lastId()
    reply(firstId, { ok: true, data: 'first' })
    await request

    vi.resetModules()
    const second = await import('./androidBridge')
    const next = second.androidApi.system.version()
    const secondId = lastId()
    expect(secondId).not.toBe(firstId)
    reply(firstId, { ok: true, data: 'stale' })
    expect(vi.getTimerCount()).toBe(1)
    reply(secondId, { ok: true, data: 'second' })
    await expect(next).resolves.toBe('second')
  })
})
