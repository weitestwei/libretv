import http from 'node:http'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.LIBRETV_PROXY_PREFETCH_IDLE_TIMEOUT_MS = '1000'
  process.env.LIBRETV_PROXY_PREFETCH_TOTAL_TIMEOUT_MS = '20000'
})
vi.mock('./http', async (original) => {
  const actual = await original<typeof import('./http')>()
  return {
    ...actual,
    requestPinned: async (value: string, options: { headers?: http.OutgoingHttpHeaders; signal?: AbortSignal; timeout?: number } = {}) => {
      const url = actual.parseHttpUrl(value)
      if (url.hostname !== '127.0.0.1') throw new Error('测试仅允许本地 fixture')
      return new Promise<http.IncomingMessage>((resolve, reject) => {
        const request = http.get(url, options, (response) => { response.on('error', () => undefined); resolve(response) })
        request.once('timeout', () => request.destroy(Object.assign(new Error('idle'), { code: 'ETIMEDOUT' })))
        request.once('error', reject)
      })
    }
  }
})

import {
  __proxyTest, buildProxyUrl, clearVideoCache, configureVideoCache, getVideoCacheStats,
  startPlaybackCache, startProxy, stopPlaybackCache, stopProxy, updatePlaybackCache
} from './proxy'

let upstream: http.Server
let base: string
let directory: string
const requests = new Map<string, number>()
const observedHeaders = new Map<string, string[]>()
const delays = new Map<string, number>()
const closed = new Set<string>()
let active = 0
let maximumActive = 0
let tail: (() => void) | undefined
const PART = Buffer.alloc(4096, 42)

function media(count: number, prefix: string, tags = ''): string {
  return ['#EXTM3U', tags, ...Array.from({ length: count }, (_, index) => `#EXTINF:4,\n${prefix}${index}.ts`), '#EXT-X-ENDLIST'].filter(Boolean).join('\n')
}

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const path = new URL(req.url!, base).pathname
    requests.set(path, (requests.get(path) ?? 0) + 1)
    observedHeaders.set(path, [...(observedHeaders.get(path) ?? []), String(req.headers['user-agent'])])
    res.once('close', () => closed.add(path))
    const playlist = (body: string): void => { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end(body) }
    if (path === '/vod.m3u8') { playlist(media(18, 'seg')); return }
    if (path === '/master.m3u8') { playlist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh.m3u8'); return }
    if (path === '/low.m3u8' || path === '/high.m3u8') { playlist(media(10, path.includes('low') ? 'low' : 'high')); return }
    if (path === '/other.m3u8') { playlist(media(3, 'other')); return }
    if (path === '/gated.m3u8') { playlist(media(1, 'gated')); return }
    if (path === '/aux.m3u8') { playlist(media(3, 'aux', '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXT-X-MAP:URI="init.mp4"')); return }
    if (path === '/byterange.m3u8') { playlist(media(2, 'range', '#EXT-X-MAP:URI="init.mp4",BYTERANGE="10@0"')); return }
    if (path === '/live.m3u8') { playlist('#EXTM3U\n#EXTINF:4,\nlive0.ts'); return }
    if (path === '/delayed.m3u8') {
      const timer = setTimeout(() => playlist(media(3, 'obsolete')), 250)
      res.once('close', () => clearTimeout(timer))
      return
    }
    if (path === '/long.m3u8') { playlist(media(1, 'long')); return }
    if (path === '/retry.m3u8') { playlist(media(1, 'retry')); return }
    if (path === '/retry0.ts' && requests.get(path) === 1) { res.writeHead(503); res.end(); return }
    if (path === '/redirect.m3u8') { res.writeHead(302, { Location: '/vod.m3u8' }); res.end(); return }
    if (path === '/gated0.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(PART.length * 2) })
      res.write(PART)
      tail = () => { if (!res.destroyed) res.end(PART) }
      return
    }
    if (path === '/long0.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(220) })
      let chunks = 0
      const timer = setInterval(() => { if (!res.destroyed) res.write('x'); if (++chunks === 220) { clearInterval(timer); res.end() } }, 60)
      res.once('close', () => clearInterval(timer))
      return
    }
    active += 1
    maximumActive = Math.max(maximumActive, active)
    res.once('close', () => { active -= 1 })
    const send = (): void => { if (!res.destroyed) { res.writeHead(200, { 'Content-Type': path.endsWith('.ts') ? 'video/mp2t' : 'application/octet-stream', 'Content-Length': String(PART.length) }); res.end(PART) } }
    const timer = setTimeout(send, delays.get(path) ?? 0)
    res.once('close', () => clearTimeout(timer))
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
})

beforeEach(async () => {
  requests.clear(); delays.clear(); observedHeaders.clear(); closed.clear()
  active = 0; maximumActive = 0; tail = undefined
  directory = mkdtempSync(join(tmpdir(), 'libretv-proxy-cache-'))
  await startProxy()
  configureVideoCache({ directory, enabled: true, maxBytes: 1024 * 1024 })
})
afterEach(async () => {
  tail?.()
  stopProxy()
  await clearVideoCache()
  expect(getVideoCacheStats().bytes).toBe(0)
  // 本机杀毒软件扫描分片时会短暂生成同 key 的 .CACHE.tmp 影子文件，不是应用写入；
  // 应用自己的临时/最终文件只有 .part / .cache，清理后这两类必须为空。
  const leftovers = appEntries(join(directory, 'segments-v1'))
  expect(leftovers).toEqual([])
  // 缓存已验证清空；Windows 的短暂目录占用只允许有限次数重试。
  try {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  } catch (error) {
    // 杀软扫描可能短暂锁住空目录；只有确认目录内已无任何文件才允许留给系统清理。
    if ((error as NodeJS.ErrnoException).code !== 'EPERM' || !existsSync(directory)) throw error
    if (containsFiles(directory)) throw error
  }
})

function containsFiles(directory: string): boolean {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isFile() && !/^[a-f0-9]{64}\.[a-f0-9]{16}\.CACHE\.tmp$/i.test(entry.name)) return true
    if (entry.isDirectory() && containsFiles(join(directory, entry.name))) return true
  }
  return false
}

function appEntries(directory: string): string[] {
  return readdirSync(directory).filter((name) => !/^[a-f0-9]{64}\.[a-f0-9]{16}\.CACHE\.tmp$/i.test(name))
}
afterAll(async () => { await new Promise<void>((resolve) => upstream.close(() => resolve())) })
const proxy = (path: string, userAgent = 'cache-test'): string => buildProxyUrl(`${base}${path}`, { referer: 'https://source.test/', userAgent })
async function until(condition: () => boolean, timeout = 4000): Promise<void> {
  const deadline = Date.now() + timeout
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('cache condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const children = (body: string): string[] => body.split('\n').filter((line) => line && !line.startsWith('#'))

describe('proxy disk playback cache', () => {
  it('downloads from resume to the end while paused and uses only two background connections', async () => {
    const url = proxy('/vod.m3u8')
    for (let index = 0; index < 18; index++) delays.set(`/seg${index}.ts`, 10)
    const id = await startPlaybackCache(url, 17)
    expect(id).toMatch(/^[a-f0-9]{48}$/)
    // No hints, no position updates, and no player segment requests while the cache advances.
    await until(() => requests.get('/seg17.ts') === 1 && (__proxyTest.state() as { prefetch: { inflight: number } }).prefetch.inflight === 0)
    const status = updatePlaybackCache(id!, 17)
    expect(status).toMatchObject({ state: 'complete', cachedUntil: 72, duration: 72, cachedSegments: 14, totalSegments: 18 })
    expect(maximumActive).toBeLessThanOrEqual(2)
    expect(requests.has('/seg0.ts')).toBe(false)
    expect(getVideoCacheStats().bytes).toBe(14 * PART.length)
    expect(appEntries(join(directory, 'segments-v1')).every((name) => name.endsWith('.cache'))).toBe(true)
    expect(JSON.stringify(status)).not.toMatch(/127\.0\.0\.1|https?:|cache-test|segments-v1|source\.test/)
  })

  it('serves committed files and Range from disk without duplicating the upstream download', async () => {
    const url = proxy('/vod.m3u8')
    const text = await (await fetch(url)).text()
    const id = await startPlaybackCache(url, 0)
    await until(() => updatePlaybackCache(id!, 0).state === 'complete')
    const segment = children(text)[0]
    const response = await fetch(segment, { headers: { Range: 'bytes=100-199' } })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 100-199/4096')
    expect(Buffer.from(await response.arrayBuffer()).equals(PART.subarray(100, 200))).toBe(true)
    expect(requests.get('/seg0.ts')).toBe(1)
  })

  it('shares a growing disk download with the player, including a second consumer waiting for the complete file', async () => {
    const url = proxy('/gated.m3u8')
    const text = await (await fetch(url)).text()
    const id = await startPlaybackCache(url, 0)
    await until(() => Boolean(tail))
    const first = await fetch(children(text)[0])
    const reader = first.body!.getReader()
    const head = await reader.read()
    expect(head.value?.byteLength).toBe(PART.length)
    const second = fetch(children(text)[0])
    expect(updatePlaybackCache(id!, 0).cachedSegments).toBe(0)
    tail!()
    const rest: Buffer[] = []
    for (;;) { const chunk = await reader.read(); if (chunk.done) break; rest.push(Buffer.from(chunk.value)) }
    expect(Buffer.concat([Buffer.from(head.value!), ...rest]).equals(Buffer.concat([PART, PART]))).toBe(true)
    expect(Buffer.from(await (await second).arrayBuffer()).equals(Buffer.concat([PART, PART]))).toBe(true)
    expect(requests.get('/gated0.ts')).toBe(1)
    await until(() => updatePlaybackCache(id!, 0).state === 'complete')
  })

  it('rejects unsigned and modified own-proxy URLs before any upstream request', async () => {
    const url = proxy('/vod.m3u8')
    const tampered = new URL(url)
    tampered.searchParams.set('url', `${base}/other.m3u8`)
    const header = new URL(url)
    header.searchParams.set('ua', 'different')
    expect(await startPlaybackCache(tampered.toString(), 0)).toBeNull()
    expect(await startPlaybackCache(header.toString(), 0)).toBeNull()
    expect(await startPlaybackCache(`${base}/vod.m3u8`, 0)).toBeNull()
    expect(requests.size).toBe(0)
  })

  it('retired starts never take over a newer active session; wrong stop and stale update are harmless', async () => {
    const pending = startPlaybackCache(proxy('/delayed.m3u8'), 0)
    await until(() => requests.has('/delayed.m3u8'))
    const id = await startPlaybackCache(proxy('/other.m3u8'), 0)
    expect(await pending).toBeNull()
    stopPlaybackCache('stale-session')
    await until(() => updatePlaybackCache(id!, 0).state === 'complete')
    expect(requests.has('/obsolete0.ts')).toBe(false)
    expect(updatePlaybackCache('stale-session', 0).state).toBe('idle')
  })

  it('master uses the actually requested variant and switch retires old variant instead of running two tracks', async () => {
    const root = proxy('/master.m3u8')
    const variants = children(await (await fetch(root)).text())
    await (await fetch(variants[1])).text()
    for (let index = 0; index < 10; index++) delays.set(`/high${index}.ts`, 120)
    const id = await startPlaybackCache(root, 16)
    await until(() => requests.has('/high4.ts'))
    expect(requests.has('/low4.ts')).toBe(false)
    await (await fetch(variants[0])).text()
    await until(() => updatePlaybackCache(id!, 16).state === 'complete')
    expect(requests.has('/low4.ts')).toBe(true)
    expect(requests.has('/high9.ts')).toBe(false)
    expect(maximumActive).toBeLessThanOrEqual(2)
  })

  it('seek waits for canceled upstream requests before filling the new target', async () => {
    delays.set('/seg0.ts', 120)
    delays.set('/seg1.ts', 120)
    const id = await startPlaybackCache(proxy('/vod.m3u8'), 0)
    await until(() => requests.has('/seg0.ts') && requests.has('/seg1.ts'))
    updatePlaybackCache(id!, 40)
    await until(() => updatePlaybackCache(id!, 40).state === 'complete')
    expect(closed.has('/seg0.ts') && closed.has('/seg1.ts')).toBe(true)
    expect(requests.has('/seg2.ts')).toBe(false)
    expect(requests.has('/seg10.ts')).toBe(true)
    expect(maximumActive).toBeLessThanOrEqual(2)
  })

  it('changed configuration waits for the old engine physical tasks before restarting', async () => {
    delays.set('/seg0.ts', 120)
    delays.set('/seg1.ts', 120)
    const id = await startPlaybackCache(proxy('/vod.m3u8'), 0)
    await until(() => requests.has('/seg0.ts') && requests.has('/seg1.ts'))
    configureVideoCache({ directory, enabled: true, maxBytes: 2 * 1024 * 1024 })
    await until(() => updatePlaybackCache(id!, 0).state === 'complete')
    expect(requests.get('/seg0.ts')).toBe(2)
    expect(maximumActive).toBeLessThanOrEqual(2)
  })

  it('clear waits for an unfinished download and leaves no late file until update resumes it', async () => {
    const id = await startPlaybackCache(proxy('/gated.m3u8'), 0)
    await until(() => Boolean(tail))
    const previousTail = tail
    await clearVideoCache()
    expect(getVideoCacheStats().bytes).toBe(0)
    expect(getVideoCacheStats().active).toBeUndefined()
    expect(appEntries(join(directory, 'segments-v1'))).toEqual([])
    expect((__proxyTest.state() as { prefetch: { inflight: number } }).prefetch.inflight).toBe(0)
    updatePlaybackCache(id!, 0)
    await until(() => tail !== previousTail)
    tail!()
    await until(() => updatePlaybackCache(id!, 0).state === 'complete')
    expect(requests.get('/gated0.ts')).toBe(2)
  })

  it('clear and identical configure preserve session semantics; an update restores caching', async () => {
    const url = proxy('/other.m3u8')
    const id = await startPlaybackCache(url, 0)
    await until(() => updatePlaybackCache(id!, 0).state === 'complete')
    configureVideoCache({ directory, enabled: true, maxBytes: 1024 * 1024 })
    expect(updatePlaybackCache(id!, 0).state).toBe('complete')
    await clearVideoCache()
    expect(getVideoCacheStats().bytes).toBe(0)
    updatePlaybackCache(id!, 4)
    await until(() => updatePlaybackCache(id!, 4).state === 'complete')
    expect(requests.get('/other1.ts')).toBe(2)
    expect(requests.get('/other0.ts')).toBe(1)
  })

  it('isolates different signed roots, headers and playback sessions for identical upstream URLs', async () => {
    const first = proxy('/other.m3u8', 'one')
    const second = proxy('/other.m3u8', 'two')
    const old = await startPlaybackCache(first, 0)
    await until(() => updatePlaybackCache(old!, 0).state === 'complete')
    const current = await startPlaybackCache(second, 0)
    await until(() => updatePlaybackCache(current!, 0).state === 'complete')
    expect(current).not.toBe(old)
    expect(observedHeaders.get('/other0.ts')).toEqual(['one', 'two'])
    stopPlaybackCache(old!)
    expect(updatePlaybackCache(current!, 0).state).toBe('complete')
  })

  it.each(['/byterange.m3u8', '/live.m3u8'])('unsupported %s remains idle without background media requests', async (path) => {
    const id = await startPlaybackCache(proxy(path), 0)
    expect(id).toBeTruthy()
    expect(updatePlaybackCache(id!, 0).state).toBe('idle')
    expect([...requests.keys()]).toEqual([path])
  })

  it('retries temporary failures with a backoff and completes without a new hint', async () => {
    const id = await startPlaybackCache(proxy('/retry.m3u8'), 0)
    await until(() => updatePlaybackCache(id!, 0).state === 'complete')
    expect(requests.get('/retry0.ts')).toBe(2)
  })

  it('a body making steady progress can exceed twelve seconds and still commit a complete file', async () => {
    const id = await startPlaybackCache(proxy('/long.m3u8'), 0)
    await until(() => requests.has('/long0.ts'))
    // Poll only requests/physical tasks; do not supply another cache hint during the long body.
    await until(() => (__proxyTest.state() as { prefetch: { inflight: number } }).prefetch.inflight === 0, 17000)
    expect(updatePlaybackCache(id!, 0)).toMatchObject({ state: 'complete', cachedSegments: 1, cacheBytes: 220 })
    expect(requests.get('/long0.ts')).toBe(1)
  }, 19000)
})
