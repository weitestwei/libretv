import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Keep requestPinned's real policy. Only DNS and the socket transport are fake, as in http.test.ts.
vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))
vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./http')>()
  return { ...actual, requestPinned: vi.fn(actual.requestPinned) }
})

import { requestPinned } from './http'
import { __proxyTest, buildProxyUrl, prewarmPlayback, revokeLocalNetworkOrigin, startProxy, stopProxy, warmSeek } from './proxy'

const LAN = 'http://192.168.20.10:8080'
const PUBLIC = 'http://media.example.test'
const mockedLookup = vi.mocked(lookup)
const pinnedRequests = vi.mocked(requestPinned)

interface Reply {
  body?: string | Buffer
  status?: number
  headers?: http.IncomingHttpHeaders
  open?: boolean
}

interface TransportRequest {
  url: string
  options: http.RequestOptions
  response: http.IncomingMessage
}

interface ProxyTestState {
  grants: number
  streams: string[]
  redirects: Array<[string, string]>
  prefetch: { inflight: number; cachedSegments: number }
}

const replies = new Map<string, Reply>()
let transports: TransportRequest[] = []
let responses: http.IncomingMessage[] = []

function reply(url: string, value: Reply): void {
  replies.set(url, value)
}

function playlist(url: string, body: string): void {
  reply(url, { body, headers: { 'content-type': 'application/vnd.apple.mpegurl' } })
}

function segment(url: string, body = 'segment'): void {
  reply(url, { body, headers: { 'content-type': 'video/mp2t' } })
}

function redirect(url: string, location: string): void {
  reply(url, { status: 302, headers: { location } })
}

function installTransport(): void {
  const transport = ((options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    const host = String((options.headers as http.OutgoingHttpHeaders).host)
    const url = `${options.protocol}//${host}${options.path}`
    const spec = replies.get(url)
    const response = new Readable({ read() {} }) as unknown as http.IncomingMessage
    response.on('error', () => undefined)
    responses.push(response)
    transports.push({ url, options, response })
    // Record attempted socket creation even without a fixture, so a policy bypass cannot look like a blocked request.
    if (!spec) throw new Error(`unexpected upstream request: ${url}`)
    response.statusCode = spec.status ?? 200
    response.headers = spec.headers ?? {}
    const request = new EventEmitter() as EventEmitter & {
      end: () => void
      destroy: (error?: Error) => void
    }
    request.destroy = (error) => {
      response.destroy(error)
      queueMicrotask(() => request.emit('error', error ?? new Error('closed')))
    }
    request.end = () => {
      const onAbort = (): void => request.destroy(options.signal?.reason as Error | undefined)
      options.signal?.addEventListener('abort', onAbort, { once: true })
      response.once('close', () => options.signal?.removeEventListener('abort', onAbort))
      queueMicrotask(() => {
        if (options.signal?.aborted) { onAbort(); return }
        callback(response)
        if (spec.body !== undefined) response.push(Buffer.from(spec.body))
        if (!spec.open) response.push(null)
      })
    }
    return request
  }) as typeof http.request
  vi.spyOn(http, 'request').mockImplementation(transport)
  vi.spyOn(https, 'request').mockImplementation(transport as typeof https.request)
}

beforeEach(async () => {
  transports = []
  responses = []
  replies.clear()
  pinnedRequests.mockClear()
  mockedLookup.mockReset()
  mockedLookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }] as never)
  installTransport()
  await startProxy()
})

afterEach(() => {
  stopProxy()
  for (const response of responses) response.destroy()
  vi.restoreAllMocks()
})

async function fetchText(url: string): Promise<{ status: number; body: string }> {
  const response = await fetch(url)
  return { status: response.status, body: await response.text() }
}

function granted(url: string, origin = new URL(url).origin): string {
  return buildProxyUrl(url, { localNetworkOrigin: origin, referer: 'http://source.example.test/', userAgent: 'lan-test' })
}

function children(body: string): string[] {
  return body.split('\n').filter((line) => line && !line.startsWith('#'))
}

function token(url: string): string | null {
  return new URL(url).searchParams.get('lan')
}

function grantOfLastRequest(url: string): string | undefined {
  return pinnedRequests.mock.calls.filter(([value]) => value === url).at(-1)?.[1]?.localNetworkOrigin
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('proxy condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function state(): ProxyTestState {
  return __proxyTest.state() as ProxyTestState
}

describe('proxy LAN grant policy and API compatibility', () => {
  it('keeps the existing options API and public default without an implicit LAN grant', async () => {
    segment(`${PUBLIC}/segment.ts`, 'public')
    const url = buildProxyUrl(`${PUBLIC}/segment.ts`, {
      referer: 'https://referer.example.test/', userAgent: 'old-api', adFilter: true
    })
    const params = new URL(url).searchParams
    expect(params.get('ref')).toBe('https://referer.example.test/')
    expect(params.get('ua')).toBe('old-api')
    expect(params.get('ad')).toBe('1')
    expect(token(url)).toBeNull()
    expect(await fetchText(url)).toEqual({ status: 200, body: 'public' })
    expect(grantOfLastRequest(`${PUBLIC}/segment.ts`)).toBeUndefined()
    expect(transports[0].options.headers).toMatchObject({
      Referer: 'https://referer.example.test/', 'User-Agent': 'old-api'
    })
    const blocked = await fetchText(buildProxyUrl(`${LAN}/segment.ts`))
    expect(blocked.status).toBe(502)
    expect(transports.map((entry) => entry.url)).toEqual([`${PUBLIC}/segment.ts`])
  })

  it.each([
    'http://10.20.30.40:8000', 'http://172.16.20.30:8080', LAN,
    'http://[fc00::1234]:8080', 'http://[fd12:3456::1]:8080'
  ])('allows explicitly granted RFC1918/ULA origin %s', async (origin) => {
    segment(`${origin}/media.ts`, 'local')
    expect((await fetchText(buildProxyUrl(`${origin}/media.ts`))).status).toBe(502)
    expect(transports).toHaveLength(0)
    const url = granted(`${origin}/media.ts`)
    expect(token(url)).toMatch(/^[a-f0-9]{32}$/)
    expect(token(url)).not.toContain(origin)
    expect(new URL(url).searchParams.has('localNetworkOrigin')).toBe(false)
    expect(await fetchText(url)).toEqual({ status: 200, body: 'local' })
    expect(grantOfLastRequest(`${origin}/media.ts`)).toBe(origin)
    expect(transports).toHaveLength(1)
  })

  it.each([
    'http://127.0.0.1:8090/media.ts', 'http://[::1]/media.ts',
    'http://169.254.169.254/media.ts', 'http://[fe80::1]/media.ts',
    'http://100.64.0.1/media.ts', 'http://192.0.2.1/media.ts',
    'http://198.18.0.1/media.ts', 'http://224.0.0.1/media.ts',
    'http://[::ffff:192.168.20.10]/media.ts', 'http://[2001:db8::1]/media.ts'
  ])('cannot authorize loopback/link-local/reserved target %s', async (url) => {
    expect((await fetchText(granted(url))).status).toBe(502)
    expect(transports).toHaveLength(0)
  })

  it('checks actual DNS answers and pins a hostname LAN grant to its exact origin', async () => {
    const origin = 'http://nas.example.test:8080'
    const url = `${origin}/segment.ts`
    mockedLookup.mockResolvedValue([{ address: '192.168.20.10', family: 4 }] as never)
    segment(url)
    expect((await fetchText(buildProxyUrl(url))).status).toBe(502)
    expect(transports).toHaveLength(0)
    expect((await fetchText(granted(url))).status).toBe(200)
    expect(grantOfLastRequest(url)).toBe(origin)
    expect(transports[0].options.hostname).toBe('nas.example.test')
    const callback = vi.fn()
    transports[0].options.lookup!('nas.example.test', { all: false }, callback)
    expect(callback).toHaveBeenCalledWith(null, '192.168.20.10', 4)
    mockedLookup.mockResolvedValue([
      { address: '192.168.20.10', family: 4 }, { address: '169.254.1.1', family: 4 }
    ] as never)
    expect((await fetchText(granted(url))).status).toBe(502)
    expect(transports).toHaveLength(1)
  })

  it('ignores raw query origins and forged opaque tokens', async () => {
    const valid = granted(`${LAN}/segment.ts`)
    for (const forged of ['missing', LAN]) {
      const tampered = new URL(valid)
      tampered.searchParams.set('lan', forged)
      tampered.searchParams.set('localNetworkOrigin', LAN)
      tampered.searchParams.set('allowLocalNetwork', 'true')
      expect((await fetchText(tampered.toString())).status).toBe(502)
    }
    const raw = new URL(buildProxyUrl(`${LAN}/segment.ts`))
    raw.searchParams.set('localNetworkOrigin', LAN)
    raw.searchParams.set('origin', LAN)
    raw.searchParams.set('allowLocalNetwork', '1')
    expect((await fetchText(raw.toString())).status).toBe(502)
    expect(transports).toHaveLength(0)
  })

  it.each([
    'http://192.168.20.11:8080', 'http://192.168.20.10:8081', 'https://192.168.20.10:8080'
  ])('does not let a valid token authorize another host/port/protocol %s', async (other) => {
    const tampered = new URL(granted(`${LAN}/segment.ts`))
    tampered.searchParams.set('url', `${other}/segment.ts`)
    expect((await fetchText(tampered.toString())).status).toBe(502)
    expect(grantOfLastRequest(`${other}/segment.ts`)).toBeUndefined()
    expect(transports).toHaveLength(0)
    const start = `${LAN}/redirect`
    redirect(start, `${other}/segment.ts`)
    expect((await fetchText(granted(start))).status).toBe(502)
    expect(grantOfLastRequest(`${other}/segment.ts`)).toBeUndefined()
    expect(transports.map((entry) => entry.url)).toEqual([start])
  })

  it('issues no token when initial target and requested grant origin differ', () => {
    expect(token(granted(`${PUBLIC}/index.m3u8`, LAN))).toBeNull()
    expect(token(granted(`${LAN}/index.m3u8`, `${LAN}0`))).toBeNull()
    expect(token(granted(`${LAN}/index.m3u8`, 'file:///private'))).toBeNull()
    expect(state().grants).toBe(0)
  })
})

describe('proxy LAN grant propagation and permanent drop', () => {
  it('reuses one token for same-origin playlists, segments and URI tags', async () => {
    const index = `${LAN}/master.m3u8`
    const localVariant = `${LAN}/variant.m3u8`
    const remoteVariant = `${PUBLIC}/remote.m3u8`
    const remoteLocal = `${LAN}/remote-private.ts`
    const localSegment = `${LAN}/segment.ts`
    playlist(index, '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXT-X-MAP:URI="init.mp4"\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=1\nvariant.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\n' +
      `${remoteVariant}\n#EXT-X-STREAM-INF:BANDWIDTH=3\nhttp://192.168.20.10:8081/other.m3u8\n`)
    playlist(localVariant, '#EXTM3U\n#EXTINF:4,\nsegment.ts\n')
    playlist(remoteVariant, `#EXTM3U\n#EXTINF:4,\n${remoteLocal}\n`)
    segment(`${LAN}/key.bin`, 'key')
    segment(`${LAN}/init.mp4`, 'init')
    segment(localSegment)
    const start = granted(index)
    const body = (await fetchText(start)).body
    const [variant, remote, otherPort] = children(body)
    const tagUrls = [...body.matchAll(/URI="([^"]+)"/g)].map((match) => match[1])
    expect(token(start)).toMatch(/^[a-f0-9]{32}$/)
    expect(token(variant)).toBe(token(start))
    expect(tagUrls.map(token)).toEqual([token(start), token(start)])
    expect(token(remote)).toBeNull()
    expect(token(otherPort)).toBeNull()
    for (const uri of tagUrls) expect((await fetchText(uri)).status).toBe(200)
    const localChild = children((await fetchText(variant)).body)[0]
    expect(token(localChild)).toBe(token(start))
    expect((await fetchText(localChild)).status).toBe(200)
    const remoteChild = children((await fetchText(remote)).body)[0]
    expect(token(remoteChild)).toBeNull()
    expect((await fetchText(remoteChild)).status).toBe(502)
    expect((await fetchText(otherPort)).status).toBe(502)
    expect(grantOfLastRequest(remoteVariant)).toBeUndefined()
    expect(grantOfLastRequest(remoteLocal)).toBeUndefined()
    expect(state().grants).toBe(1)
    expect(token(granted(`${LAN}/another.m3u8`))).toBe(token(start))
  })

  it('retains grant on same-origin redirects and HTML follows', async () => {
    const start = `${LAN}/start`
    const page = `${LAN}/player.html`
    const index = `${LAN}/index.m3u8`
    redirect(start, '/player.html')
    reply(page, { body: '<script>var url="/index.m3u8"</script>', headers: { 'content-type': 'text/html' } })
    playlist(index, '#EXTM3U\n#EXTINF:4,\nsegment.ts\n')
    const url = granted(start)
    const result = await fetchText(url)
    expect(result.status).toBe(200)
    expect(token(children(result.body)[0])).toBe(token(url))
    for (const upstream of [start, page, index]) expect(grantOfLastRequest(upstream)).toBe(LAN)
  })

  it('retains the grant through ordinary upstream retries', async () => {
    const target = `${LAN}/retry.ts`
    reply(target, { status: 503 })
    expect((await fetchText(granted(target))).status).toBe(502)
    const calls = pinnedRequests.mock.calls.filter(([value]) => value === target)
    expect(calls).toHaveLength(3)
    expect(calls.map(([, options]) => options?.localNetworkOrigin)).toEqual([LAN, LAN, LAN])
  })

  it.each(['redirect', 'html'] as const)('drops grant across a public %s and blocks a return to LAN', async (kind) => {
    const start = `${LAN}/start`
    const remote = `${PUBLIC}/player.html`
    const back = `${LAN}/private.m3u8`
    redirect(start, remote)
    if (kind === 'redirect') redirect(remote, back)
    else reply(remote, { body: `<script>var url="${back}"</script>`, headers: { 'content-type': 'text/html' } })
    expect((await fetchText(granted(start))).status).toBe(502)
    expect(grantOfLastRequest(start)).toBe(LAN)
    expect(grantOfLastRequest(remote)).toBeUndefined()
    expect(grantOfLastRequest(back)).toBeUndefined()
    expect(transports.map((entry) => entry.url)).toEqual([start, remote])
  })

  it('drops a tampered token at a public initial target and cannot return via its playlist', async () => {
    const local = `${LAN}/segment.ts`
    const remote = `${PUBLIC}/index.m3u8`
    const tampered = new URL(granted(`${LAN}/index.m3u8`))
    tampered.searchParams.set('url', remote)
    playlist(remote, `#EXTM3U\n#EXTINF:4,\n${local}\n`)
    const result = await fetchText(tampered.toString())
    expect(result.status).toBe(200)
    const child = children(result.body)[0]
    expect(token(child)).toBeNull()
    expect((await fetchText(child)).status).toBe(502)
    expect(grantOfLastRequest(remote)).toBeUndefined()
    expect(grantOfLastRequest(local)).toBeUndefined()
    expect(transports.map((entry) => entry.url)).toEqual([remote])
  })

  it('forwards grant through same-origin prefetch redirects and cached aliases', async () => {
    const index = `${LAN}/vod.m3u8`
    const first = `${LAN}/segment0.ts`
    const second = `${LAN}/segment1.ts`
    const redirected = `${LAN}/actual1.ts`
    playlist(index, '#EXTM3U\n#EXTINF:4,\nsegment0.ts\n#EXTINF:4,\nsegment1.ts\n#EXT-X-ENDLIST\n')
    segment(first, 'first')
    redirect(second, '/actual1.ts')
    segment(redirected, 'prefetched')
    const uris = children((await fetchText(granted(index))).body)
    expect((await fetchText(uris[0])).body).toBe('first')
    await waitFor(() => __proxyTest.cachedSegment(second))
    expect(grantOfLastRequest(first)).toBe(LAN)
    expect(grantOfLastRequest(second)).toBe(LAN)
    expect(grantOfLastRequest(redirected)).toBe(LAN)
    expect((await fetchText(uris[1])).body).toBe('prefetched')
    expect((await fetchText(granted(redirected))).body).toBe('prefetched')
    expect(transports.filter((entry) => entry.url === redirected)).toHaveLength(1)
    expect((await fetchText(buildProxyUrl(redirected))).status).toBe(502)
    expect(state().grants).toBe(1)
  })

  it('prefetches public segments with no grant after leaving a LAN playlist origin', async () => {
    const index = `${LAN}/vod.m3u8`
    const first = `${LAN}/segment0.ts`
    const second = `${PUBLIC}/segment1.ts`
    playlist(index, `#EXTM3U\n#EXTINF:4,\nsegment0.ts\n#EXTINF:4,\n${second}\n#EXT-X-ENDLIST\n`)
    segment(first)
    segment(second, 'public segment')
    const uris = children((await fetchText(granted(index))).body)
    expect(token(uris[0])).toMatch(/^[a-f0-9]{32}$/)
    expect(token(uris[1])).toBeNull()
    await fetchText(uris[0])
    await waitFor(() => __proxyTest.cachedSegment(second))
    expect(grantOfLastRequest(second)).toBeUndefined()
    expect((await fetchText(uris[1])).body).toBe('public segment')
    expect(grantOfLastRequest(second)).toBeUndefined()
  })

  it('drops prefetch grant on a public redirect and cannot return to the LAN origin', async () => {
    const index = `${LAN}/vod.m3u8`
    const first = `${LAN}/segment0.ts`
    const second = `${LAN}/segment1.ts`
    const remote = `${PUBLIC}/bounce.ts`
    const back = `${LAN}/private.ts`
    playlist(index, '#EXTM3U\n#EXTINF:4,\nsegment0.ts\n#EXTINF:4,\nsegment1.ts\n#EXT-X-ENDLIST\n')
    segment(first)
    redirect(second, remote)
    redirect(remote, back)
    const uris = children((await fetchText(granted(index))).body)
    expect((await fetchText(uris[0])).status).toBe(200)
    await waitFor(() => pinnedRequests.mock.calls.some(([value]) => value === back))
    await waitFor(() => state().prefetch.inflight === 0)
    expect(grantOfLastRequest(second)).toBe(LAN)
    expect(grantOfLastRequest(remote)).toBeUndefined()
    expect(grantOfLastRequest(back)).toBeUndefined()
    expect(__proxyTest.cachedSegment(second)).toBe(false)
    expect(transports.some((entry) => entry.url === back)).toBe(false)
    expect(state().redirects.some(([url]) => url === remote)).toBe(false)
  })

  it('does not let public playlist prefetch borrow an active LAN grant or cached data', async () => {
    const localIndex = `${LAN}/vod.m3u8`
    const first = `${LAN}/segment0.ts`
    const second = `${LAN}/segment1.ts`
    playlist(localIndex, '#EXTM3U\n#EXTINF:4,\nsegment0.ts\n#EXTINF:4,\nsegment1.ts\n#EXT-X-ENDLIST\n')
    segment(first, 'first')
    segment(second, 'private cache')
    const localUris = children((await fetchText(granted(localIndex))).body)
    await fetchText(localUris[0])
    await waitFor(() => __proxyTest.cachedSegment(second))
    // Missing/forged tokens cannot adopt LAN cache even before the public playlist replaces the session.
    expect((await fetchText(buildProxyUrl(second))).status).toBe(502)
    const forged = new URL(localUris[1])
    forged.searchParams.set('lan', 'forged')
    expect((await fetchText(forged.toString())).status).toBe(502)
    const remoteIndex = `${PUBLIC}/vod.m3u8`
    const publicFirst = `${PUBLIC}/segment.ts`
    playlist(remoteIndex, `#EXTM3U\n#EXTINF:4,\n${publicFirst}\n#EXTINF:4,\n${second}\n#EXT-X-ENDLIST\n`)
    segment(publicFirst, 'public')
    const publicUris = children((await fetchText(buildProxyUrl(remoteIndex))).body)
    expect(token(publicUris[1])).toBeNull()
    expect((await fetchText(publicUris[0])).status).toBe(200)
    await waitFor(() => pinnedRequests.mock.calls.some(([value, options]) => value === second && !options?.localNetworkOrigin))
    await waitFor(() => state().prefetch.inflight === 0)
    expect((await fetchText(publicUris[1])).status).toBe(502)
    expect(__proxyTest.cachedSegment(second)).toBe(false)
    expect(transports.filter((entry) => entry.url === second)).toHaveLength(1)
  })
})

describe('proxy LAN grant lifetime, limits and revocation', () => {
  it('expires tokens before cache adoption and bounds replacement tokens to the active origin', async () => {
    const index = `${LAN}/vod.m3u8`
    const first = `${LAN}/segment0.ts`
    const second = `${LAN}/segment1.ts`
    playlist(index, '#EXTM3U\n#EXTINF:4,\nsegment0.ts\n#EXTINF:4,\nsegment1.ts\n#EXT-X-ENDLIST\n')
    segment(first)
    segment(second, 'cached private')
    const start = granted(index)
    const uris = children((await fetchText(start)).body)
    await fetchText(uris[0])
    await waitFor(() => __proxyTest.cachedSegment(second))
    const future = Date.now() + __proxyTest.grantTtlMs + 1
    vi.spyOn(Date, 'now').mockReturnValue(future)
    expect((await fetchText(uris[1])).status).toBe(502)
    expect(__proxyTest.cachedSegment(second)).toBe(false)
    expect(state().streams).toHaveLength(0)
    expect(state().grants).toBe(0)
    expect(warmSeek(index, 4)).toBe(false)
    const replacement = granted(second)
    expect(token(replacement)).not.toBe(token(start))
    expect((await fetchText(replacement)).status).toBe(200)
    expect((await fetchText(uris[1])).status).toBe(502)
  })

  it('reuses a token across many rewritten segments and evicts the least recently used grant at its cap', async () => {
    const index = `${LAN}/large.m3u8`
    const lines = ['#EXTM3U']
    for (let i = 0; i < 300; i++) lines.push('#EXTINF:4,', `segment${i}.ts`)
    playlist(index, lines.join('\n'))
    const oldest = granted(index)
    const uris = children((await fetchText(oldest)).body)
    expect(uris).toHaveLength(300)
    expect(new Set(uris.map(token))).toEqual(new Set([token(oldest)]))
    expect(state().grants).toBe(1)
    let latest = ''
    for (let i = 0; i < __proxyTest.grantLimit; i++) latest = granted(`http://10.0.0.1:${10000 + i}/segment.ts`)
    expect(state().grants).toBe(__proxyTest.grantLimit)
    expect((await fetchText(oldest)).status).toBe(502)
    const target = new URL(latest).searchParams.get('url')!
    segment(target, 'latest')
    expect((await fetchText(latest)).body).toBe('latest')
  })

  it('prewarms a LAN playlist through its issued proxy URL and stops after revocation', async () => {
    const index = `${LAN}/prewarm.m3u8`
    const first = `${LAN}/prewarm0.ts`
    const second = `${LAN}/prewarm1.ts`
    mockedLookup.mockResolvedValue([{ address: '192.168.20.10', family: 4 }] as never)
    playlist(index, '#EXTM3U\n#EXTINF:4,\nprewarm0.ts\n#EXTINF:4,\nprewarm1.ts\n#EXT-X-ENDLIST\n')
    segment(first)
    segment(second)
    const start = granted(index)
    expect(await prewarmPlayback(start, 0)).toBe(true)
    await waitFor(() => pinnedRequests.mock.calls.some(([value]) => value === first))
    expect(grantOfLastRequest(first)).toBe(LAN)
    revokeLocalNetworkOrigin(LAN)
    expect(await prewarmPlayback(start, 0)).toBe(false)
    expect(state().grants).toBe(0)
  })

  it('revokes only the canonical exact origin and invalidates existing tokens', async () => {
    const first = granted(`${LAN}/segment.ts`)
    const otherOrigin = 'http://192.168.20.10:8081'
    const other = granted(`${otherOrigin}/segment.ts`)
    segment(`${LAN}/segment.ts`)
    segment(`${otherOrigin}/segment.ts`, 'other port')
    revokeLocalNetworkOrigin(`${LAN}/source/api`)
    expect((await fetchText(first)).status).toBe(502)
    expect((await fetchText(other)).body).toBe('other port')
    expect(state().grants).toBe(1)
    expect(token(granted(`${LAN}/segment.ts`))).not.toBe(token(first))
    expect((await fetchText(first)).status).toBe(502)
  })

  it('revokes active ordinary LAN media transfers', async () => {
    const target = `${LAN}/live.ts`
    reply(target, { body: 'first bytes', open: true, headers: { 'content-type': 'video/mp2t' } })
    const response = await fetch(granted(target))
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    expect((await reader.read()).done).toBe(false)
    revokeLocalNetworkOrigin(LAN)
    await waitFor(() => transports[0].response.destroyed)
    await expect(reader.read()).rejects.toBeInstanceOf(Error)
    expect(state().grants).toBe(0)
  })

  it('revokes active shared prefetch transfers and clears cache, aliases and warm-seek state', async () => {
    const index = `${LAN}/vod.m3u8`
    const first = `${LAN}/segment0.ts`
    const second = `${LAN}/segment1.ts`
    playlist(index, '#EXTM3U\n#EXTINF:4,\nsegment0.ts\n#EXTINF:4,\nsegment1.ts\n#EXT-X-ENDLIST\n')
    segment(first)
    reply(second, { body: 'prefetch bytes', open: true, headers: { 'content-type': 'video/mp2t' } })
    const uris = children((await fetchText(granted(index))).body)
    await fetchText(uris[0])
    await waitFor(() => state().streams.includes(second))
    const response = await fetch(uris[1])
    const reader = response.body!.getReader()
    expect((await reader.read()).done).toBe(false)
    revokeLocalNetworkOrigin(LAN)
    await waitFor(() => transports.find((entry) => entry.url === second)!.response.destroyed)
    await expect(reader.read()).rejects.toBeInstanceOf(Error)
    expect(state().prefetch.cachedSegments).toBe(0)
    expect(state().streams).toHaveLength(0)
    expect(state().redirects).toHaveLength(0)
    expect(warmSeek(index, 4)).toBe(false)
    expect((await fetchText(uris[1])).status).toBe(502)
  })
})
