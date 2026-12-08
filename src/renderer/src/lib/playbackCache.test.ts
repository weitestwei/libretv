import { describe, expect, it, vi } from 'vitest'
import { createPlaybackCacheClient } from './playbackCache'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const status = {
  state: 'downloading' as const, cachedUntil: 120, duration: 600,
  cachedSegments: 20, totalSegments: 100, cacheBytes: 1024
}

function fixture() {
  const api = {
    cacheStart: vi.fn(async () => 'session-1'),
    cacheUpdate: vi.fn(async () => status),
    cacheStop: vi.fn(async () => true)
  }
  const onStatus = vi.fn()
  const readPosition = vi.fn(() => 10)
  return { api, onStatus, readPosition }
}

describe('playback cache client lifetime', () => {
  it('updates cache independently of history and keeps paused position updates', async () => {
    const f = fixture()
    const client = createPlaybackCacheClient(f.api, 'issued-proxy', 10, f.readPosition, f.onStatus)
    await client.ready
    await client.update()
    expect(f.api.cacheStart).toHaveBeenCalledWith({ url: 'issued-proxy', position: 10 })
    expect(f.api.cacheUpdate).toHaveBeenCalledTimes(2)
    expect(f.onStatus).toHaveBeenLastCalledWith(status)
    client.close()
    await client.update()
    expect(f.api.cacheStop).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session-1' })
    expect(f.api.cacheUpdate).toHaveBeenCalledTimes(2)
  })

  it('releases a binding that completes after the player was closed', async () => {
    const f = fixture()
    const start = deferred<string>()
    f.api.cacheStart.mockReturnValueOnce(start.promise)
    const client = createPlaybackCacheClient(f.api, 'old-proxy', 0, f.readPosition, f.onStatus)
    client.close()
    start.resolve('late-session')
    await client.ready
    expect(f.api.cacheStop).toHaveBeenCalledExactlyOnceWith({ sessionId: 'late-session' })
    expect(f.api.cacheUpdate).not.toHaveBeenCalled()
    expect(f.onStatus).not.toHaveBeenCalled()
  })

  it('does not publish late status or overlap polling requests', async () => {
    const f = fixture()
    const result = deferred<typeof status>()
    f.api.cacheUpdate.mockReturnValueOnce(result.promise)
    const client = createPlaybackCacheClient(f.api, 'proxy', 0, f.readPosition, f.onStatus)
    await Promise.resolve()
    await client.update()
    expect(f.api.cacheUpdate).toHaveBeenCalledTimes(1)
    client.close()
    result.resolve(status)
    await client.ready
    expect(f.onStatus).not.toHaveBeenCalled()
  })
})
