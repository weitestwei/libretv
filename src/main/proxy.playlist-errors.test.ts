import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Only the local fixture transport is replaced; production LAN policy gains no exceptions.
vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./http')>()
  return {
    ...actual,
    requestPinned: async (value: string, options: {
      headers?: http.OutgoingHttpHeaders; signal?: AbortSignal; timeout?: number
    } = {}): Promise<http.IncomingMessage> => {
      const url = actual.parseHttpUrl(value)
      if (url.hostname !== '127.0.0.1') throw new Error('Only local fixtures are allowed')
      return new Promise((resolve, reject) => {
        const request = http.get(url, options, (response) => {
          response.on('error', () => undefined)
          resolve(response)
        })
        request.on('error', reject)
      })
    }
  }
})

import { __proxyTest, buildProxyUrl, startProxy, stopProxy } from './proxy'

let upstream: http.Server
let base = ''
const requests: string[] = []

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', base)
    requests.push(url.pathname)
    const status = Number(url.searchParams.get('status') ?? 200)
    if (url.pathname === '/expired.m3u8' || url.pathname === '/error-page') {
      res.writeHead(status || 403, { 'Content-Type': 'text/html' })
      res.end('<html>expired token "https://untrusted.example/never-follow.m3u8"</html>')
    } else if (url.pathname === '/invalid.m3u8' || url.pathname === '/mime-only') {
      res.writeHead(200, { 'Content-Type': url.pathname === '/mime-only' ? 'application/vnd.apple.mpegurl' : 'text/plain' })
      res.end(url.searchParams.get('body') ?? '{"error":"token expired"}')
    } else if (url.pathname === '/fresh.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end('\uFEFF#EXTM3U\r\n#EXT-X-TARGETDURATION:5\r\n#EXTINF:5,\r\nsegment.ts\r\n')
    } else if (url.pathname === '/segment.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' })
      res.end('segment')
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  await startProxy()
})
beforeEach(() => {
  requests.length = 0
  __proxyTest.resetPrefetch()
})
afterAll(async () => {
  stopProxy()
  upstream.closeAllConnections()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})

describe('proxy expiry and HLS response validation', () => {
  it.each([401, 403, 404, 410])('preserves upstream %i without rewriting/following HTML at an HLS URL', async (status) => {
    const response = await fetch(buildProxyUrl(`${base}/expired.m3u8?status=${status}`))
    expect(response.status).toBe(status)
    expect(response.headers.get('content-type')).toContain('text/plain')
    expect(await response.text()).toContain(`HTTP ${status}`)
    expect(requests).toEqual(['/expired.m3u8'])
    expect(__proxyTest.state()).toMatchObject({ playlists: [], prefetch: { cachedSegments: 0 } })
  })

  it('rejects non-2xx HTML before following any extracted playback address', async () => {
    const response = await fetch(buildProxyUrl(`${base}/error-page?status=403`))
    expect(response.status).toBe(403)
    expect(requests).toEqual(['/error-page'])
  })

  it.each([
    ['/invalid.m3u8', '<html>please log in</html>'],
    ['/invalid.m3u8', '{"code":403,"error":"expired"}'],
    ['/mime-only', 'access denied'],
    ['/mime-only', '#EXTM3U_NOT_A_PLAYLIST\nsegment.ts'],
    ['/invalid.m3u8', '']
  ])('rejects an HTTP 200 non-HLS body from %s', async (path, body) => {
    const response = await fetch(buildProxyUrl(`${base}${path}?body=${encodeURIComponent(body)}`))
    expect(response.status).toBe(502)
    expect(response.headers.get('content-type') ?? '').not.toContain('mpegurl')
    expect(await response.text()).toMatch(/有效的 HLS.*刷新地址/)
    expect(requests).toEqual([path])
    expect(__proxyTest.state()).toMatchObject({ playlists: [], prefetch: { cachedSegments: 0 } })
  })

  it('accepts a freshly resolved valid HLS address after the previous token expired', async () => {
    const expired = await fetch(buildProxyUrl(`${base}/expired.m3u8?status=403`))
    expect(expired.status).toBe(403)
    const fresh = await fetch(buildProxyUrl(`${base}/fresh.m3u8?token=new`))
    expect(fresh.status).toBe(200)
    expect(fresh.headers.get('content-type')).toContain('mpegurl')
    const playlist = await fresh.text()
    expect(playlist).toContain('#EXTM3U')
    const child = playlist.split(/\r?\n/).find((line) => line && !line.startsWith('#') && !line.startsWith('\uFEFF'))!
    expect(new URL(child).searchParams.get('url')).toBe(`${base}/segment.ts`)
    expect(await (await fetch(child)).text()).toBe('segment')
  })
})
