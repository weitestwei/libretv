import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchBoundedText, readBoundedBridgeText } from './onlineRequest'

const url = 'https://itunes.apple.com/search?term=test'
const limits = { timeoutMs: 100, maxBytes: 8 }
const encoder = new TextEncoder()

function body(chunks: Uint8Array[], headers?: HeadersInit) {
  const cancel = vi.fn()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { chunks.forEach((chunk) => controller.enqueue(chunk)) },
    cancel
  })
  return { response: new Response(stream, { headers }), stream, cancel }
}

beforeEach(() => {
  vi.useFakeTimers()
  // Every request is mocked: a missing mock must never access the network.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected fetch')))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('bounded music response reader', () => {
  it('does not start fetch or a deadline for an already aborted caller', async () => {
    const controller = new AbortController()
    controller.abort(new Error('custom cancellation reason'))
    await expect(fetchBoundedText(url, { ...limits, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts UTF-8 bytes and decodes a character split between chunks at the exact cap', async () => {
    const bytes = encoder.encode('歌词')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1))
        controller.enqueue(bytes.slice(1, 4))
        controller.enqueue(bytes.slice(4))
        controller.close()
      }
    })
    vi.mocked(fetch).mockResolvedValue(new Response(stream))
    await expect(fetchBoundedText(url, { ...limits, maxBytes: 6 })).resolves.toBe('歌词')
    expect(stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    { name: 'missing length', headers: undefined },
    { name: 'false length', headers: new Headers({ 'content-length': '1' }) },
    { name: 'compressed body', headers: new Headers({ 'content-encoding': 'gzip' }) }
  ])(
    'enforces actual body bytes with $name',
    async ({ headers }) => {
      const { response, stream, cancel } = body([
        encoder.encode('歌词'), encoder.encode('词')
      ], headers)
      vi.mocked(fetch).mockResolvedValue(response)
      await expect(fetchBoundedText(url, limits)).rejects.toMatchObject({ name: 'BodyLimitError' })
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(stream.locked).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('rejects an excessive declared length and cancels the body without reading it', async () => {
    const { response, stream, cancel } = body([], { 'content-length': '9' })
    vi.mocked(fetch).mockResolvedValue(response)
    await expect(fetchBoundedText(url, limits)).rejects.toMatchObject({ name: 'BodyLimitError' })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the total deadline active through a stalled body and releases its lock', async () => {
    const { response, stream, cancel } = body([encoder.encode('a')])
    vi.mocked(fetch).mockResolvedValue(response)
    const assertion = expect(fetchBoundedText(url, limits)).rejects.toMatchObject({
      name: 'TimeoutError', message: '请求超时，请检查网络后重试'
    })
    await vi.advanceTimersByTimeAsync(100)
    await assertion
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not wait for a stalled underlying cancel operation when the body times out', async () => {
    const cancel = vi.fn().mockReturnValue(new Promise<void>(() => undefined))
    const stream = new ReadableStream<Uint8Array>({ cancel })
    vi.mocked(fetch).mockResolvedValue(new Response(stream))
    const assertion = expect(fetchBoundedText(url, limits)).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(100)
    await assertion
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('removes the caller listener on successful completion', async () => {
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    vi.mocked(fetch).mockResolvedValue(new Response('ok'))
    await expect(fetchBoundedText(url, { ...limits, signal: controller.signal })).resolves.toBe('ok')
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('expires even before headers arrive and cancels a late response', async () => {
    let deliver!: (response: Response) => void
    vi.mocked(fetch).mockReturnValue(new Promise((resolve) => { deliver = resolve }))
    const assertion = expect(fetchBoundedText(url, limits)).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(100)
    await assertion
    const { response, cancel } = body([])
    deliver(response)
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves caller AbortError during a body read and removes listeners', async () => {
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const { response, stream, cancel } = body([])
    vi.mocked(fetch).mockResolvedValue(response)
    const assertion = expect(fetchBoundedText(url, { ...limits, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    const reason = new DOMException('caller cancelled', 'AbortError')
    controller.abort(reason)
    await assertion
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(stream.locked).toBe(false)
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1])
    expect(vi.getTimerCount()).toBe(0)
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.reason).toBe(reason)
  })

  it('cancels HTTP error bodies and preserves the status for provider fallback', async () => {
    const cancel = vi.fn().mockRejectedValue(new Error('cancel failure'))
    const stream = new ReadableStream<Uint8Array>({ cancel })
    vi.mocked(fetch).mockResolvedValue(new Response(stream, { status: 429 }))
    await expect(fetchBoundedText(url, limits)).rejects.toThrow('HTTP 429')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans up listeners and the reader lock after a body read error', async () => {
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const stream = new ReadableStream<Uint8Array>({
      start(control) { control.error(new Error('broken body')) }
    })
    vi.mocked(fetch).mockResolvedValue(new Response(stream))
    await expect(fetchBoundedText(url, { ...limits, signal: controller.signal })).rejects.toThrow('broken body')
    expect(stream.locked).toBe(false)
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('bounded native music bridge wait', () => {
  it('does not invoke the native bridge for an already aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const load = vi.fn().mockResolvedValue('ok')
    await expect(readBoundedBridgeText(load, { ...limits, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(load).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('checks UTF-8 bytes of returned bridge text', async () => {
    await expect(readBoundedBridgeText(async () => '歌词词', limits))
      .rejects.toMatchObject({ name: 'BodyLimitError' })
    await expect(readBoundedBridgeText(async () => '歌词', limits)).resolves.toBe('歌词')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('times out a stalled bridge and consumes a late rejection', async () => {
    let rejectNative!: (reason: Error) => void
    const pending = new Promise<string>((_resolve, reject) => { rejectNative = reject })
    const assertion = expect(readBoundedBridgeText(() => pending, limits))
      .rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(100)
    await assertion
    rejectNative(new Error('late native error'))
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a stalled bridge wait immediately and ignores a late result', async () => {
    const controller = new AbortController()
    let resolveNative!: (text: string) => void
    const pending = new Promise<string>((resolve) => { resolveNative = resolve })
    const assertion = expect(readBoundedBridgeText(() => pending, { ...limits, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort('navigation')
    await assertion
    resolveNative('late result')
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
