import { describe, expect, it, vi } from 'vitest'
import type { SearchPageRequest, SearchPageResponse, SearchProgress } from '@shared/search'
import { requestSearchPage } from './searchRequest'

function response(keyword = 'new', page = 1): SearchPageResponse {
  return { keyword, page, pageCount: 1, total: 1, items: [], stats: [], cached: false, hasMore: false }
}
function setup() {
  const listeners = new Set<(progress: SearchProgress) => void>()
  let resolve!: (response: SearchPageResponse) => void
  let reject!: (error: Error) => void
  const promise = new Promise<SearchPageResponse>((res, rej) => { resolve = res; reject = rej })
  const unsubscribe = vi.fn()
  const api = {
    searchPage: vi.fn((_request: SearchPageRequest) => promise),
    cancelSearch: vi.fn(async (_requestId: string) => true),
    onSearchProgress: vi.fn((listener: (progress: SearchProgress) => void) => {
      listeners.add(listener)
      return () => { unsubscribe(); listeners.delete(listener) }
    })
  }
  const emit = (requestId: string, data = response()): void => {
    for (const listener of listeners) listener({ requestId, response: data, completedSources: 1, totalSources: 2, done: false })
  }
  return { api, resolve, reject, emit, listeners, unsubscribe }
}

describe('search request lifecycle', () => {
  it('subscribes before invoking and forwards fast progress while the final promise is pending', async () => {
    const { api, emit, resolve, unsubscribe } = setup()
    const update = vi.fn()
    const request = requestSearchPage(api, 'new', 1, update)
    expect(api.onSearchProgress.mock.invocationCallOrder[0]).toBeLessThan(api.searchPage.mock.invocationCallOrder[0])
    const id = api.searchPage.mock.calls[0][0].requestId!
    emit('another-request')
    emit(id, response('old'))
    emit(id, response('new', 2))
    expect(update).not.toHaveBeenCalled()
    emit(id)
    expect(update).toHaveBeenCalledTimes(1)
    let settled = false
    void request.promise.then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    resolve(response())
    await request.promise
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(api.cancelSearch).not.toHaveBeenCalled()
  })

  it('cancels immediately on replacement or unmount and rejects stale work without waiting for native timeout', async () => {
    const { api, emit, resolve, unsubscribe } = setup()
    const update = vi.fn()
    const request = requestSearchPage(api, 'old', 2, update)
    const oldId = api.searchPage.mock.calls[0][0].requestId!
    const outcome = request.promise.catch((error: Error) => error)
    request.cancel()
    request.cancel()
    expect((await outcome as Error).name).toBe('AbortError')
    expect(api.cancelSearch).toHaveBeenCalledExactlyOnceWith(oldId)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    emit(oldId, response('old', 2))
    resolve(response('old', 2))
    await Promise.resolve()
    expect(update).not.toHaveBeenCalled()
  })

  it('removes progress listeners after failure and cannot send cancellation for a completed request', async () => {
    const { api, reject, listeners } = setup()
    const request = requestSearchPage(api, 'new', 1, vi.fn())
    reject(new Error('offline'))
    await expect(request.promise).rejects.toThrow('offline')
    expect(listeners.size).toBe(0)
    request.cancel()
    expect(api.cancelSearch).not.toHaveBeenCalled()
  })

  it('isolates request IDs across simultaneous page instances', async () => {
    const { api, emit, resolve } = setup()
    const firstUpdate = vi.fn()
    const secondUpdate = vi.fn()
    const first = requestSearchPage(api, 'new', 1, firstUpdate)
    const second = requestSearchPage(api, 'new', 1, secondUpdate)
    const [a, b] = api.searchPage.mock.calls.map(([payload]) => payload.requestId!)
    expect(a).not.toBe(b)
    emit(a)
    expect(firstUpdate).toHaveBeenCalledTimes(1)
    expect(secondUpdate).not.toHaveBeenCalled()
    resolve(response())
    await Promise.all([first.promise, second.promise])
  })
})
