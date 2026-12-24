import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearOnlineCache,
  fetchAudiusTrending,
  fetchFlacLyric,
  fetchFullTracks,
  fetchNeteaseLyric,
  fetchNeteasePlaylist,
  fetchRadioStations,
  resolveArchiveTrack,
  resolveFlacTrack,
  searchArchive,
  searchAudius,
  searchFlac,
  searchFullTracks,
  searchItunes,
  searchNetease,
  searchOpenverse,
  searchWikimedia,
  setFlacEndpoint,
  setNeteaseEndpoint
} from './online'
import type { MusicTrack } from './types'

const audiusTrack = { id: 'song-1', title: 'Test song', user: { name: 'Artist' } }
const lyric = '[00:01.00]歌词'
const flacTrack: MusicTrack = {
  id: 'flac-1', title: 'Test song', artist: 'Artist', source: 'online',
  provider: 'flac', providerId: '1', duration: 120, addedAt: 0
}

function json(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } })
}

function openBody(bytes?: Uint8Array) {
  const cancel = vi.fn()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { if (bytes) controller.enqueue(bytes) },
    cancel
  })
  return { response: new Response(stream), stream, cancel }
}

beforeEach(() => {
  vi.useFakeTimers()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) }
  })
  vi.stubGlobal('window', {})
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected fetch')))
  setNeteaseEndpoint('')
  setFlacEndpoint('')
  clearOnlineCache()
})

afterEach(() => {
  clearOnlineCache()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('browser music provider redirects', () => {
  const providers = [
    { name: 'Audius', run: () => fetchAudiusTrending(), payload: { data: [] } },
    { name: 'iTunes', run: () => searchItunes('test'), payload: { results: [] } },
    { name: 'Openverse', run: () => searchOpenverse('test'), payload: { results: [] } },
    { name: 'Archive search', run: () => searchArchive('etree', 'test'), payload: { response: { docs: [] } } },
    { name: 'Archive metadata', run: () => resolveArchiveTrack({ provider: 'archive', providerId: 'test' }), payload: { files: [] } },
    { name: 'Wikimedia', run: () => searchWikimedia('test'), payload: { query: { pages: {} } } },
    { name: 'Radio Browser', run: () => fetchRadioStations(), payload: [] },
    { name: 'Meting', run: () => searchNetease('test'), payload: [] },
    { name: 'FLAC form', run: () => searchFlac('test'), payload: { code: 0, data: { list: [] } } }
  ]

  it.each(providers)('allows legitimate redirects for $name without manual Location inspection', async ({ run, payload }) => {
    const response = json(payload)
    // This represents the final CORS-readable response. Browser redirects themselves are opaque.
    Object.defineProperties(response, {
      redirected: { value: true }, url: { value: 'https://provider-cdn.example/result' }
    })
    vi.mocked(fetch).mockResolvedValue(response)
    await run()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ redirect: 'follow', credentials: 'omit' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('allows redirects for built-in lyric endpoints too', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(lyric))
    await expect(fetchNeteaseLyric('1')).resolves.toBe(lyric)
    expect(vi.mocked(fetch).mock.calls[0][1]?.redirect).toBe('follow')
  })

  it.each([
    'https://custom.example/api',
    'https://met.liiiu.cn.evil.example/meting/api',
    'https://met.liiiu.cn/other-api',
    'http://met.liiiu.cn/meting/api',
    'https://user:password@met.liiiu.cn/meting/api'
  ])('keeps redirects disabled for the custom browser endpoint %s', async (endpoint) => {
    setNeteaseEndpoint(endpoint)
    vi.mocked(fetch).mockResolvedValue(json([]))
    await searchNetease('test')
    expect(vi.mocked(fetch).mock.calls[0][1]?.redirect).toBe('error')
  })

  it('bounds direct FLAC forms while preserving their method and fields', async () => {
    vi.mocked(fetch).mockResolvedValue(json({
      code: 0, data: { list: [{ id: '42', name: 'Song', artist: 'Artist' }] }
    }))
    await expect(searchFlac('a & b', { page: 2, size: 10 })).resolves.toMatchObject([
      { provider: 'flac', providerId: '42', title: 'Song' }
    ])
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    expect(url).toBe('https://flac.music.hi.cn/ajax.php?act=search')
    expect(init?.method).toBe('POST')
    expect(init?.body?.toString()).toBe('platform=myhkw&type=kw&keyword=a+%26+b&page=2&size=10')
  })

  it('retains redirect:error for custom FLAC browser forms', async () => {
    setFlacEndpoint('https://custom.example/flac')
    vi.mocked(fetch).mockResolvedValue(json({ code: 0, data: { list: [] } }))
    await searchFlac('test')
    expect(vi.mocked(fetch).mock.calls[0][1]?.redirect).toBe('error')
  })
})

describe('provider bounds and fallback', () => {
  it('bounds fetchJson actual bytes and falls back from an oversized Audius node', async () => {
    const oversized = openBody(new Uint8Array(5 * 1024 * 1024 + 1))
    vi.mocked(fetch).mockResolvedValueOnce(oversized.response).mockResolvedValueOnce(json({ data: [audiusTrack] }))
    await expect(fetchAudiusTrending()).resolves.toMatchObject([{ id: 'audius-song-1' }])
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain('https://discoveryprovider.audius.co/')
    expect(vi.mocked(fetch).mock.calls[1][1]?.redirect).toBe('follow')
    expect(oversized.cancel).toHaveBeenCalledTimes(1)
    expect(oversized.stream.locked).toBe(false)
  })

  it('retries Audius after a slow body timeout rather than treating timeout as cancellation', async () => {
    const slow = openBody()
    vi.mocked(fetch).mockResolvedValueOnce(slow.response).mockResolvedValueOnce(json({ data: [audiusTrack] }))
    const result = fetchAudiusTrending()
    await vi.advanceTimersByTimeAsync(12000)
    await expect(result).resolves.toHaveLength(1)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(slow.cancel).toHaveBeenCalledTimes(1)
    expect(slow.stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries Radio Browser after an HTTP error', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('unavailable', { status: 503 })).mockResolvedValueOnce(json([]))
    await expect(fetchRadioStations()).resolves.toEqual({ tracks: [], rawCount: 0 })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain('https://nl1.api.radio-browser.info/')
  })

  it('retries Meting after invalid JSON and uses the successful node for mapped URLs', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('not JSON')).mockResolvedValueOnce(json([
      { id: 42, title: 'Song', author: 'Artist' }
    ]))
    const tracks = await searchNetease('test')
    expect(tracks[0].url).toContain('https://api.qijieya.cn/meting/')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('bounds lyric bytes and tries the next Meting node', async () => {
    const oversized = openBody(new Uint8Array(512 * 1024 + 1))
    vi.mocked(fetch).mockResolvedValueOnce(oversized.response).mockResolvedValueOnce(new Response(lyric))
    await expect(fetchNeteaseLyric('1')).resolves.toBe(lyric)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(oversized.cancel).toHaveBeenCalledTimes(1)
    expect(oversized.stream.locked).toBe(false)
  })

  it('times out a slow lyric body and still tries the next node', async () => {
    const slow = openBody()
    vi.mocked(fetch).mockResolvedValueOnce(slow.response).mockResolvedValueOnce(new Response(lyric))
    const result = fetchNeteaseLyric('1', { timeout: 25 })
    await vi.advanceTimersByTimeAsync(25)
    await expect(result).resolves.toBe(lyric)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(slow.cancel).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves the empty lyric result when all nodes fail', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('no lyrics', { status: 503 }))
    await expect(fetchNeteaseLyric('1')).resolves.toBe('')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('bounds the direct FLAC body before parsing JSON', async () => {
    const oversized = openBody(new Uint8Array(2 * 1024 * 1024 + 1))
    vi.mocked(fetch).mockResolvedValue(oversized.response)
    await expect(searchFlac('test')).rejects.toMatchObject({ name: 'BodyLimitError' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(oversized.cancel).toHaveBeenCalledTimes(1)
    expect(oversized.stream.locked).toBe(false)
  })

  it('keeps the direct FLAC deadline active through its body', async () => {
    const slow = openBody()
    vi.mocked(fetch).mockResolvedValue(slow.response)
    const assertion = expect(searchFlac('test')).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(15000)
    await assertion
    expect(slow.cancel).toHaveBeenCalledTimes(1)
    expect(slow.stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps ordinary full-track provider failures compatible with partial success', async () => {
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('api.openverse.org')
        ? new Response('unavailable', { status: 503 })
        : json({ data: [audiusTrack] })
    )
    await expect(searchFullTracks('test')).resolves.toMatchObject([{ id: 'audius-song-1' }])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('preserves FLAC resolver and lyric soft failure for ordinary provider errors', async () => {
    vi.mocked(fetch).mockImplementation(async () => new Response('unavailable', { status: 503 }))
    await expect(resolveFlacTrack(flacTrack)).resolves.toBeNull()
    await expect(fetchFlacLyric('1')).resolves.toBe('')
  })
})

describe('music cancellation is never a retry or a successful fallback', () => {
  const requests = [
    { name: 'Audius trending', run: (signal: AbortSignal) => fetchAudiusTrending({ signal }) },
    { name: 'Audius search', run: (signal: AbortSignal) => searchAudius('test', { signal }) },
    { name: 'iTunes', run: (signal: AbortSignal) => searchItunes('test', { signal }) },
    { name: 'Openverse', run: (signal: AbortSignal) => searchOpenverse('test', { signal }) },
    { name: 'Archive search', run: (signal: AbortSignal) => searchArchive('etree', 'test', { signal }) },
    { name: 'Archive metadata', run: (signal: AbortSignal) => resolveArchiveTrack({ provider: 'archive', providerId: 'test' }, { signal }) },
    { name: 'Wikimedia', run: (signal: AbortSignal) => searchWikimedia('test', { signal }) },
    { name: 'Radio Browser', run: (signal: AbortSignal) => fetchRadioStations({ signal }) },
    { name: 'Meting search', run: (signal: AbortSignal) => searchNetease('test', { signal }) },
    { name: 'Meting playlist', run: (signal: AbortSignal) => fetchNeteasePlaylist('1', { signal }) },
    { name: 'Meting lyric', run: (signal: AbortSignal) => fetchNeteaseLyric('1', { signal }) },
    { name: 'FLAC search', run: (signal: AbortSignal) => searchFlac('test', { signal }) },
    { name: 'FLAC resolver', run: (signal: AbortSignal) => resolveFlacTrack(flacTrack, { signal }) },
    { name: 'FLAC lyric', run: (signal: AbortSignal) => fetchFlacLyric('1', undefined, undefined, { signal }) },
    { name: 'Full tracks', run: (signal: AbortSignal) => fetchFullTracks({ signal }) },
    { name: 'Full track search', run: (signal: AbortSignal) => searchFullTracks('test', { signal }) }
  ]

  it.each(requests)('does no network work for pre-aborted $name', async ({ run }) => {
    const controller = new AbortController()
    controller.abort(new Error('navigation cancelled'))
    await expect(run(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(requests.filter(({ name }) => !name.startsWith('Full')))('stops $name during a body read', async ({ run }) => {
    const controller = new AbortController()
    const slow = openBody()
    vi.mocked(fetch).mockResolvedValueOnce(slow.response)
    const assertion = expect(run(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort('cancel with a non-Error reason')
    await assertion
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(slow.cancel).toHaveBeenCalledTimes(1)
    expect(slow.stream.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not return a cached value to an already aborted caller', async () => {
    vi.mocked(fetch).mockResolvedValue(json({ results: [] }))
    await searchItunes('test')
    const controller = new AbortController()
    controller.abort()
    await expect(searchItunes('test', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not hide cancellation behind the partial success of a full-track provider', async () => {
    const controller = new AbortController()
    const slow = openBody()
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('api.openverse.org') ? slow.response : json({ data: [audiusTrack] })
    )
    const assertion = expect(searchFullTracks('test', { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await assertion
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(slow.cancel).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('native FLAC compatibility', () => {
  it('keeps using postForm with the original bridge arguments', async () => {
    const postForm = vi.fn().mockResolvedValue(JSON.stringify({ code: 0, data: { list: [] } }))
    vi.stubGlobal('window', { libretv: { music: { postForm } } })
    await expect(searchFlac('test')).resolves.toEqual([])
    expect(postForm).toHaveBeenCalledWith('https://flac.music.hi.cn/ajax.php?act=search', {
      platform: 'myhkw', type: 'kw', keyword: 'test', page: 1, size: 20
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not bypass a native policy failure with a browser retry', async () => {
    const postForm = vi.fn().mockRejectedValue(new Error('blocked by native network policy'))
    vi.stubGlobal('window', { libretv: { music: { postForm } } })
    await expect(searchFlac('test')).rejects.toThrow('原生请求失败：blocked by native network policy')
    expect(fetch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not start a native request for pre-abort', async () => {
    const postForm = vi.fn()
    vi.stubGlobal('window', { libretv: { music: { postForm } } })
    const controller = new AbortController()
    controller.abort()
    await expect(searchFlac('test', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(postForm).not.toHaveBeenCalled()
  })

  it('bounds native returned text as well as browser responses', async () => {
    const postForm = vi.fn().mockResolvedValue('词'.repeat(800000))
    vi.stubGlobal('window', { libretv: { music: { postForm } } })
    await expect(searchFlac('test')).rejects.toThrow('响应内容过大')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('applies a renderer deadline to a native request that never resolves', async () => {
    const postForm = vi.fn().mockReturnValue(new Promise<string>(() => undefined))
    vi.stubGlobal('window', { libretv: { music: { postForm } } })
    const assertion = expect(searchFlac('test')).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(15000)
    await assertion
    expect(postForm).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects native wait cancellation immediately without treating it as an empty lyric', async () => {
    const postForm = vi.fn().mockReturnValue(new Promise<string>(() => undefined))
    vi.stubGlobal('window', { libretv: { music: { postForm } } })
    const controller = new AbortController()
    const assertion = expect(fetchFlacLyric('1', undefined, undefined, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await assertion
    expect(postForm).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
