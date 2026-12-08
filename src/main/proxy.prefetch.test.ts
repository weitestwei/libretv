/**
 * 代理行为集成测试（本地假上游，不起真实网络）：
 * 1. VOD m3u8 → 分片表登记 → 预取生效（后续分片命中内存缓存）
 * 2. 上游闪断（ECONNRESET）→ 代理透明重试，播放器无感知
 * 3. 直播 m3u8（无 ENDLIST）→ 不做预取（正确性）
 * 4. 上游中途断开 → 响应被截断干净结束，不混入错误文本
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// 生产入口拒绝 loopback。只在本地集成测试替换传输边界，不给生产代码添加豁免。
vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./http')>()
  return {
    ...actual,
    requestPinned: async (value: string, options: {
      headers?: http.OutgoingHttpHeaders
      signal?: AbortSignal
      timeout?: number
    } = {}): Promise<http.IncomingMessage> => {
      const parsed = actual.parseHttpUrl(value)
      if (parsed.hostname !== '127.0.0.1') throw new actual.NetworkPolicyError('测试仅允许假上游')
      return new Promise((resolve, reject) => {
        const request = http.get(parsed, {
          headers: options.headers,
          signal: options.signal,
          timeout: options.timeout
        }, (response) => {
          response.on('error', () => undefined)
          resolve(response)
        })
        request.on('timeout', () => {
          const error = new Error('上游超时') as NodeJS.ErrnoException
          error.code = 'ETIMEDOUT'
          request.destroy(error)
        })
        request.on('error', reject)
      })
    }
  }
})

// 缩短生产环境的 30 秒等待；为本地 33 MiB 超限 fixture 留足传输时间，
// 让字节上限与慢正文超时分别被验证，避免两种失败条件争抢 300ms 截止。
vi.hoisted(() => {
  process.env.LIBRETV_PROXY_IDLE_TIMEOUT_MS = '1500'
  process.env.LIBRETV_PROXY_COLLECT_TIMEOUT_MS = '1000'
})

import { startProxy, buildProxyUrl, stopProxy, prewarmPlayback, warmSeek, __proxyTest } from './proxy'

interface UpstreamStats {
  segRequests: Map<string, number>
  resetNext: Map<string, number>
  stallMid: Set<string>
  closed: Set<string>
  ranges: Map<string, string[]>
  failOnce: Set<string>
}

interface Deferred {
  promise: Promise<void>
  resolve: () => void
}

interface SegmentGate {
  started: Deferred
  headers: Deferred
  firstChunk: Deferred
  tail: Deferred
}

function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

let upstream: http.Server
let base: string
const segmentGates = new Map<string, SegmentGate>()
const stats: UpstreamStats = {
  segRequests: new Map(), resetNext: new Map(), stallMid: new Set(), closed: new Set(), ranges: new Map(), failOnce: new Set()
}

beforeEach(() => {
  // 不同测试使用同一批本地路径时，各自独立统计上游请求，避免把前一用例的命中算进本次。
  stats.segRequests.clear()
  stats.resetNext.clear()
  stats.stallMid.clear()
  stats.closed.clear()
  stats.ranges.clear()
  stats.failOnce.clear()
  segmentGates.clear()
  __proxyTest.resetPrefetch()
})

function segBody(i: number): Buffer {
  return Buffer.alloc(4096, i % 251)
}

function gatedBody(i: number): Buffer {
  return Buffer.concat([Buffer.alloc(4096, i), Buffer.alloc(4096, i + 20)])
}

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', base)
    const path = url.pathname
    res.once('close', () => stats.closed.add(path))

    if (path.startsWith('/edge/')) {
      stats.segRequests.set(path, (stats.segRequests.get(path) ?? 0) + 1)
      if (path === '/edge/invalid.m3u8' || path === '/edge/protocol.m3u8') {
        const prefix = path.includes('invalid') ? 'invalid' : 'protocol'
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end(`#EXTM3U\n#EXTINF:4,\n${prefix}0.ts\n#EXTINF:4,\n${prefix}1.ts\n#EXT-X-ENDLIST\n`)
        return
      }
      if (/\/(invalid|protocol)0\.ts$/.test(path)) {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' })
        res.end(segBody(0))
        return
      }
      if (path === '/edge/invalid1.ts' || path === '/edge/invalid-redirect') {
        res.writeHead(302, { Location: 'http://[' })
        res.end()
        return
      }
      if (path === '/edge/protocol1.ts' || path === '/edge/protocol-redirect') {
        res.writeHead(302, { Location: 'file:///not-media.ts' })
        res.end()
        return
      }
      if (path === '/edge/shared-abort.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end('#EXTM3U\n#EXTINF:4,\nshared0.ts\n#EXTINF:4,\nshared1.ts\n#EXT-X-ENDLIST\n')
        return
      }
      if (path === '/edge/gated.m3u8' || path === '/edge/gated-multi.m3u8' || path === '/edge/gated-fail.m3u8') {
        const prefix = path.includes('fail') ? 'gated-fail' : path.includes('multi') ? 'gated-multi' : 'gated'
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end(`#EXTM3U\n#EXTINF:4,\n${prefix}0.ts\n#EXTINF:4,\n${prefix}-r1.ts\n#EXT-X-ENDLIST\n`)
        return
      }
      if (path === '/edge/gated-r1.ts') {
        res.writeHead(302, { Location: `${base}/edge/gated1.ts` })
        res.end()
        return
      }
      if (path === '/edge/gated-multi-r1.ts') {
        res.writeHead(302, { Location: `${base}/edge/gated-multi-hop.ts` })
        res.end()
        return
      }
      if (path === '/edge/gated-multi-hop.ts') {
        res.writeHead(302, { Location: `${base}/edge/gated-multi-final.ts` })
        res.end()
        return
      }
      if (path === '/edge/gated-multi-final.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': '8192' })
        res.end(gatedBody(1))
        return
      }
      if (path === '/edge/gated-fail-r1.ts') {
        res.writeHead(302, { Location: `${base}/edge/gated-fail-final.ts` })
        res.end()
        return
      }
      if (path === '/edge/gated-fail-final.ts') {
        if (stats.failOnce.delete(path)) {
          res.writeHead(503)
          res.end('temporary upstream failure')
          return
        }
        res.writeHead(200, { 'Content-Type': 'video/mp2t' })
        res.end(Buffer.from('recovered final segment'))
        return
      }
      if (path === '/edge/aux.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end([
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:4',
          '#EXT-X-MEDIA-SEQUENCE:0',
          '#EXT-X-KEY:METHOD=AES-128,URI="aux-key.bin"',
          '#EXT-X-MAP:URI="aux-init.mp4"',
          '#EXTINF:4.000,',
          'aux0.ts',
          '#EXTINF:4.000,',
          'aux1.ts',
          '#EXT-X-ENDLIST'
        ].join('\n'))
        return
      }
      if (path === '/edge/aux-key.bin') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        res.end(Buffer.alloc(16, 7))
        return
      }
      if (path === '/edge/aux-init.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' })
        res.end(Buffer.alloc(64, 9))
        return
      }
      if (path === '/edge/aux0.ts' || path === '/edge/aux1.ts') {
        const index = path.endsWith('1.ts') ? 1 : 0
        res.writeHead(200, { 'Content-Type': 'video/mp2t' })
        res.end(segBody(index))
        return
      }
      if (path === '/edge/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n../vod.m3u8\n')
        return
      }
      if (path === '/edge/playlist-redirect.m3u8') {
        res.writeHead(302, { Location: `${base}/vod.m3u8` })
        res.end()
        return
      }
      if (path === '/edge/prewarm-slow.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.write('#EXTM3U\n')
        const timer = setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.end('#EXTINF:4.000,\n../seg0.ts\n#EXT-X-ENDLIST\n')
          }
        }, 400)
        res.once('close', () => clearTimeout(timer))
        return
      }
      const gatedMatch = /^\/edge\/gated(?:-multi|-fail)?(\d+)\.ts$/.exec(path)
      if (gatedMatch) {
        const index = Number(gatedMatch[1])
        if (stats.failOnce.delete(path)) {
          res.writeHead(503)
          res.end('temporary upstream failure')
          return
        }
        const gate = segmentGates.get(path)
        const full = gatedBody(index)
        const range = req.headers.range
        if (range) {
          const [, startText, endText] = /^bytes=(\d+)-(\d*)$/.exec(range) ?? []
          const start = Number(startText)
          const end = endText ? Math.min(Number(endText), full.length - 1) : full.length - 1
          stats.ranges.set(path, [...(stats.ranges.get(path) ?? []), range])
          res.writeHead(206, {
            'Content-Type': 'video/mp2t',
            'Content-Range': `bytes ${start}-${end}/${full.length}`,
            'Content-Length': String(end - start + 1),
            'Accept-Ranges': 'bytes'
          })
          res.end(full.subarray(start, end + 1))
          return
        }
        gate?.started.resolve()
        if (!gate) {
          res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(full.length) })
          res.end(full)
          return
        }
        void (async () => {
          await gate.headers.promise
          if (res.destroyed) return
          res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(full.length) })
          await gate.firstChunk.promise
          if (res.destroyed) return
          res.write(full.subarray(0, 4096))
          await gate.tail.promise
          if (!res.destroyed && !res.writableEnded) res.end(full.subarray(4096))
        })()
        return
      }
      if (path === '/edge/shared0.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' })
        res.end(segBody(0))
        return
      }
      if (path === '/edge/shared1.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': '8192' })
        res.write(segBody(1))
        const timer = setTimeout(() => res.destroy(), 120)
        res.once('close', () => clearTimeout(timer))
        return
      }
      if (path === '/edge/retry') {
        res.writeHead(503)
        res.end('retry')
        return
      }
      if (path === '/edge/html-retry') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end("<script>var url = '/edge/reset.m3u8'</script>")
        return
      }
      if (path === '/edge/reset.m3u8') {
        req.socket.destroy()
        return
      }
      if (path === '/edge/html-cancel') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end("<script>var url = '/edge/cancel.m3u8'</script>")
        return
      }
      if (path === '/edge/html-loop') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end("<script>var url = '/edge/html-loop.m3u8'</script>")
        return
      }
      if (path === '/edge/html-loop.m3u8') {
        res.writeHead(302, { Location: '/edge/html-loop' })
        res.end()
        return
      }
      if (path.startsWith('/edge/oversize-')) {
        const kind = path.slice('/edge/oversize-'.length)
        res.writeHead(200, { 'Content-Type': kind === 'playlist' ? 'application/vnd.apple.mpegurl' : kind === 'html' ? 'text/html' : 'text/plain' })
        const chunk = Buffer.alloc(1024 * 1024, 120)
        let sent = 0
        const pump = (): void => {
          while (!res.destroyed && sent < 33) {
            sent += 1
            if (!res.write(chunk)) { res.once('drain', pump); return }
          }
          if (!res.destroyed) res.end()
        }
        pump()
        return
      }
      if (path === '/edge/slow.m3u8' || path === '/edge/cancel.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        res.write('#EXTM3U\n')
        const timer = setInterval(() => res.write('# waiting\n'), 50)
        res.once('close', () => clearInterval(timer))
        return
      }
      if (path === '/edge/long-live.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' })
        res.write(segBody(0))
        const timer = setTimeout(() => res.end(segBody(1)), 1300)
        res.once('close', () => clearTimeout(timer))
        return
      }
    }

    if (path.endsWith('/vod.m3u8')) {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0']
      for (let i = 0; i < 8; i++) {
        lines.push('#EXTINF:4.000,', `seg${i}.ts`)
      }
      lines.push('#EXT-X-ENDLIST')
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(lines.join('\n') + '\n')
      return
    }

    if (path.endsWith('/seek.m3u8')) {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0']
      for (let i = 0; i < 24; i++) {
        lines.push('#EXTINF:4.000,', `seek${i}.ts`)
      }
      lines.push('#EXT-X-ENDLIST')
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(lines.join('\n') + '\n')
      return
    }

    if (path.endsWith('/live.m3u8')) {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:100']
      for (let i = 0; i < 3; i++) {
        lines.push('#EXTINF:4.000,', `live${i}.ts`)
      }
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(lines.join('\n') + '\n')
      return
    }

    if (path.endsWith('/chunked.html')) {
      // 不设置 Content-Length：模拟常见的 chunked HTML 播放页
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.write('<html><body><script>')
      res.write("var player = { url: 'movie/vod.m3u8' };")
      res.end('</script></body></html>')
      return
    }

    if (path.endsWith('/redir.m3u8')) {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0']
      for (let i = 0; i < 4; i++) {
        lines.push('#EXTINF:4.000,', `r${i}.ts`)
      }
      lines.push('#EXT-X-ENDLIST')
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(lines.join('\n') + '\n')
      return
    }

    if (path.endsWith('/slow.m3u8')) {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0']
      for (let i = 0; i < 4; i++) lines.push('#EXTINF:4.000,', `slow${i}.ts`)
      lines.push('#EXT-X-ENDLIST')
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(lines.join('\n') + '\n')
      return
    }

    const slowMatch = /^\/slow(\d+)\.ts$/.exec(path)
    if (slowMatch) {
      const index = Number(slowMatch[1])
      stats.segRequests.set(path, (stats.segRequests.get(path) ?? 0) + 1)
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': '8192' })
      res.write(Buffer.alloc(4096, index))
      // 模拟首字节已到达、完整分片很慢：播放器应立即开始接收，而不是另拉一份。
      setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) res.end(Buffer.alloc(4096, index))
      }, 700)
      return
    }

    const redirMatch = /^\/r(\d+)\.ts$/.exec(path)
    if (redirMatch) {
      res.writeHead(302, { Location: `seg${redirMatch[1]}.ts` })
      res.end()
      return
    }

    const seekMatch = /^\/seek(\d+)\.ts$/.exec(path)
    if (seekMatch) {
      const i = Number(seekMatch[1])
      stats.segRequests.set(path, (stats.segRequests.get(path) ?? 0) + 1)
      // 延迟响应：让旧位置的预取保持在途，才能验证跳转时会被中止
      setTimeout(() => {
        if (res.writableEnded || res.destroyed) return
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(segBody(i).length) })
      res.end(segBody(i))
      }, 400)
      return
    }

    const segMatch = /^\/(seg|live|stall)(\d+)\.ts$/.exec(path)
    if (segMatch) {
      const key = path
      stats.segRequests.set(key, (stats.segRequests.get(key) ?? 0) + 1)

      // 闪断注入：第一次请求直接 reset（模拟 CDN 抖动）
      const resetTimes = stats.resetNext.get(key) ?? 0
      if (resetTimes > 0) {
        stats.resetNext.set(key, resetTimes - 1)
        req.socket.destroy()
        return
      }
      // 中途卡死注入：发一半然后挂起
      if (stats.stallMid.has(key)) {
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(segBody(1).length * 2) })
        res.write(segBody(1))
        // 不再发送剩余部分
        return
      }
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(segBody(Number(segMatch[2])).length) })
      res.end(segBody(Number(segMatch[2])))
      return
    }

    res.writeHead(404)
    res.end('nope')
  })
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  await startProxy()
})

afterAll(async () => {
  stopProxy()
  await new Promise<void>((r) => upstream.close(() => r()))
})

function proxyFor(path: string, referer = 'https://api.example.com/'): string {
  return buildProxyUrl(`${base}${path}`, { referer, userAgent: 'test-ua' })
}

async function fetchBuf(url: string): Promise<{ status: number; body: Buffer }> {
  const res = await fetch(url)
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) }
}

/** 等待条件成立（轮询），用于等预取完成 */
async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, 30))
  }
}

describe('代理：VOD 预取', () => {
  it('请求分片触发后续分片预取，且后续请求命中缓存（上游只被请求一次）', async () => {
    // 1) 拉播放列表（登记预取会话）
    const { status, body } = await fetchBuf(proxyFor('/vod.m3u8'))
    expect(status).toBe(200)
    expect(body.toString()).toContain('seg0.ts')
    // 每个分片都被改写为代理地址
    const uris = body
      .toString()
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
    expect(uris.length).toBe(8)
    expect(uris.every((u) => u.includes('127.0.0.1'))).toBe(true)

    // 2) 请求 seg0（播放器起步）→ 冷启动已预取 seg0/seg1，完成后拉起 seg2/seg3
    const seg0 = await fetchBuf(uris[0])
    expect(seg0.status).toBe(200)
    expect(seg0.body.equals(segBody(0))).toBe(true)

    await waitFor(() => (stats.segRequests.get('/seg1.ts') ?? 0) >= 1)
    await waitFor(() => (stats.segRequests.get('/seg2.ts') ?? 0) >= 1)
    await waitFor(() => (stats.segRequests.get('/seg3.ts') ?? 0) >= 1)

    // 3) 播放器请求 seg1、seg2：命中内存缓存，上游请求数不再增加
    const before1 = stats.segRequests.get('/seg1.ts')!
    const before2 = stats.segRequests.get('/seg2.ts')!
    const seg1 = await fetchBuf(uris[1])
    const seg2 = await fetchBuf(uris[2])
    expect(seg1.body.equals(segBody(1))).toBe(true)
    expect(seg2.body.equals(segBody(2))).toBe(true)
    expect(stats.segRequests.get('/seg1.ts')!).toBe(before1)
    expect(stats.segRequests.get('/seg2.ts')!).toBe(before2)
    const ranged = await fetch(uris[1], { headers: { Range: 'bytes=10-29' } })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe('bytes 10-29/4096')
    expect(Buffer.from(await ranged.arrayBuffer()).equals(segBody(1).subarray(10, 30))).toBe(true)
    expect(stats.segRequests.get('/seg1.ts')).toBe(before1)

    // 4) 命中 seg2 后窗口前移 → seg4/seg5 进入预取
    await waitFor(() => (stats.segRequests.get('/seg4.ts') ?? 0) >= 1)

    // 5) 播放器要一个"正在预取中"的分片：应等待同一次下载，不重复请求
    const inFlightCount = stats.segRequests.get('/seg5.ts') ?? 0
    const seg5 = await fetchBuf(uris[5])
    expect(seg5.body.equals(segBody(5))).toBe(true)
    // 上游该分片最多被请求 1 次（预取的那次）；若无预取则是 1 次，若预取+请求各一次则是 2 次
    expect(stats.segRequests.get('/seg5.ts')!).toBeLessThanOrEqual(Math.max(1, inFlightCount))
  })

  it('seek 大跨度跳转：中止旧位置预取，新位置后续分片立即开拉', async () => {
    const { body } = await fetchBuf(proxyFor('/seek.m3u8'))
    const uris = body
      .toString()
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
    expect(uris.length).toBe(24)

    // 起播 seg0 → 预取 seg1..seg3（每个延迟 400ms，保证跳转时仍在途）
    const seg0 = await fetchBuf(uris[0])
    expect(seg0.body.equals(segBody(0))).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seek1.ts') ?? 0) >= 1)

    // 跳到 seg20：旧窗口排队中的 seg4/seg5 应被丢弃，新窗口 seg21 立即开始
    const seg20 = await fetchBuf(uris[20])
    expect(seg20.body.equals(segBody(20))).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seek21.ts') ?? 0) >= 1, 2000)
    expect(stats.segRequests.get('/seek4.ts') ?? 0).toBe(0)
    expect(stats.segRequests.get('/seek5.ts') ?? 0).toBe(0)
  }, 20000)

  it('chunked HTML 播放页也能提取内嵌 m3u8', async () => {
    const { status, body } = await fetchBuf(proxyFor('/chunked.html'))
    expect(status).toBe(200)
    expect(body.toString()).toContain('#EXTM3U')
    expect(body.toString()).toContain('seg0.ts')
  })

  it('预取跟随重定向，播放器请求重定向分片时命中缓存', async () => {
    const { body } = await fetchBuf(proxyFor('/redir.m3u8'))
    const uris = body
      .toString()
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
    expect(uris.length).toBe(4)

    // 播放器拉 r0：代理跟随 302；hint 触发 r1..r3 的后台预取（同样跟随重定向）
    const r0 = await fetchBuf(uris[0])
    expect(r0.status).toBe(200)
    expect(r0.body.equals(segBody(0))).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seg1.ts') ?? 0) >= 1)

    await waitFor(() => __proxyTest.cachedSegment(`${base}/r1.ts`), 6000)
    const r1 = await fetchBuf(uris[1])
    expect(r1.body.equals(segBody(1))).toBe(true)
    expect(stats.segRequests.get('/seg1.ts')!).toBe(1)
  })



  it('播放器先请求、响应头稍后到达时及时接管分片流', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/gated.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    const gate: SegmentGate = {
      started: deferred(),
      headers: deferred(),
      firstChunk: deferred(),
      tail: deferred()
    }
    stats.segRequests.clear()
    stats.ranges.clear()
    segmentGates.set('/edge/gated1.ts', gate)
    const first = fetchBuf(uris[0])
    await gate.started.promise

    const responsePromise = fetch(uris[1])
    await waitFor(() => (__proxyTest.state() as { waitingAdoptions: number }).waitingAdoptions === 1)
    gate.headers.resolve()
    await new Promise((resolve) => setTimeout(resolve, 30))
    gate.firstChunk.resolve()

    const response = await responsePromise
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    const firstChunk = await reader.read()
    expect(firstChunk.done).toBe(false)
    expect(Buffer.from(firstChunk.value!).equals(gatedBody(1).subarray(0, 4096))).toBe(true)
    expect(stats.segRequests.get('/edge/gated1.ts')).toBe(1)

    gate.tail.resolve()
    const remaining: Uint8Array[] = []
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      remaining.push(part.value)
    }
    const bytes = Buffer.concat([Buffer.from(firstChunk.value!), ...remaining.map((part) => Buffer.from(part))])
    expect(bytes.equals(gatedBody(1))).toBe(true)
    expect((await first).body.equals(gatedBody(0))).toBe(true)
  })

  it('重定向预取多跳时所有别名解析到根分片键', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/gated-multi.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    await fetchBuf(uris[0])
    await waitFor(() => __proxyTest.cachedSegment(`${base}/edge/gated-multi-r1.ts`))
    const before = stats.segRequests.get('/edge/gated-multi-final.ts')

    const middleUrl = new URL(uris[1])
    middleUrl.searchParams.set('url', `${base}/edge/gated-multi-hop.ts`)
    const finalUrl = new URL(uris[1])
    finalUrl.searchParams.set('url', `${base}/edge/gated-multi-final.ts`)
    expect((await fetchBuf(middleUrl.toString())).body.equals(gatedBody(1))).toBe(true)
    expect((await fetchBuf(finalUrl.toString())).body.equals(gatedBody(1))).toBe(true)
    expect(stats.segRequests.get('/edge/gated-multi-final.ts')).toBe(before)
  })

  it('Range 请求不接管从零开始的共享流且保留切片偏移', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/gated.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    const gate: SegmentGate = {
      started: deferred(),
      headers: deferred(),
      firstChunk: deferred(),
      tail: deferred()
    }
    segmentGates.set('/edge/gated1.ts', gate)
    const first = fetchBuf(uris[0])
    await gate.started.promise

    const ranged = fetch(uris[1], { headers: { Range: 'bytes=4096-8191' } })
    await waitFor(() => (__proxyTest.state() as { waitingAdoptions: number }).waitingAdoptions === 1)
    gate.headers.resolve()
    gate.firstChunk.resolve()
    gate.tail.resolve()
    const response = await ranged
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 4096-8191/8192')
    expect(Buffer.from(await response.arrayBuffer()).equals(gatedBody(1).subarray(4096))).toBe(true)
    expect(stats.ranges.get('/edge/gated1.ts')).toBeUndefined()
    await first
  })

  it('同一在途流只由一个请求从头接管，后续消费者用完整结果', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/gated.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    const gate: SegmentGate = {
      started: deferred(),
      headers: deferred(),
      firstChunk: deferred(),
      tail: deferred()
    }
    segmentGates.set('/edge/gated1.ts', gate)
    const first = fetchBuf(uris[0])
    await gate.started.promise

    const firstPlayback = fetch(uris[1])
    const secondPlayback = fetch(uris[1])
    await waitFor(() => (__proxyTest.state() as { waitingAdoptions: number }).waitingAdoptions === 2)
    gate.headers.resolve()
    gate.firstChunk.resolve()
    const firstResponse = await firstPlayback
    const firstReader = firstResponse.body!.getReader()
    const firstChunk = await firstReader.read()
    expect(firstChunk.done).toBe(false)
    expect(Buffer.from(firstChunk.value!).equals(gatedBody(1).subarray(0, 4096))).toBe(true)

    // 第二个消费者抢不到独占流，只能等预取完整落盘后读取结果；必须先放行尾块。
    gate.tail.resolve()
    const secondResponse = await secondPlayback
    expect(secondResponse.status).toBe(200)
    const secondBody = Buffer.from(await secondResponse.arrayBuffer())
    expect(secondBody.equals(gatedBody(1))).toBe(true)
    const remaining: Uint8Array[] = []
    for (;;) {
      const part = await firstReader.read()
      if (part.done) break
      remaining.push(part.value)
    }
    const streamed = Buffer.concat([Buffer.from(firstChunk.value!), ...remaining.map((part) => Buffer.from(part))])
    expect(streamed.equals(gatedBody(1))).toBe(true)
    expect(stats.segRequests.get('/edge/gated1.ts')).toBe(1)
    expect((__proxyTest.state() as { claims: number }).claims).toBe(1)
    await first
  })

  it('取消等待共享流的客户端会清除等待器但保留后台预取', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/gated.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    const gate: SegmentGate = {
      started: deferred(),
      headers: deferred(),
      firstChunk: deferred(),
      tail: deferred()
    }
    segmentGates.set('/edge/gated1.ts', gate)
    const first = fetchBuf(uris[0])
    await gate.started.promise

    const controller = new AbortController()
    const cancelled = fetch(uris[1], { signal: controller.signal }).catch((error) => error)
    await waitFor(() => (__proxyTest.state() as { waitingAdoptions: number }).waitingAdoptions === 1)
    controller.abort()
    expect(await cancelled).toBeInstanceOf(Error)
    await waitFor(() => (__proxyTest.state() as { waitingAdoptions: number }).waitingAdoptions === 0)

    gate.headers.resolve()
    gate.firstChunk.resolve()
    gate.tail.resolve()
    // 播放器放弃后，预取任务仍应按自己的根分片键完成并写入缓存。
    await waitFor(() => __proxyTest.cachedSegment(`${base}/edge/gated-r1.ts`))
    expect(stats.segRequests.get('/edge/gated1.ts')).toBe(1)
    expect((__proxyTest.state() as { claims: number }).claims).toBe(0)
    expect((await first).body.equals(gatedBody(0))).toBe(true)
  })

  it('预取失败后 Range 请求真实回源并保留切片偏移', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/gated.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    stats.failOnce.add('/edge/gated1.ts')
    const first = await fetchBuf(uris[0])
    expect(first.body.equals(gatedBody(0))).toBe(true)

    // 后台预取命中 503，分片不会进入缓存。
    await waitFor(() => (stats.segRequests.get('/edge/gated1.ts') ?? 0) >= 1)
    await waitFor(() => (__proxyTest.state() as { prefetch: { inflight: number } }).prefetch.inflight === 0)
    expect(__proxyTest.cachedSegment(`${base}/edge/gated-r1.ts`)).toBe(false)

    const ranged = await fetch(uris[1], { headers: { Range: 'bytes=4096-8191' } })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe('bytes 4096-8191/8192')
    expect(Buffer.from(await ranged.arrayBuffer()).equals(gatedBody(1).subarray(4096))).toBe(true)
    expect(stats.ranges.get('/edge/gated1.ts')).toEqual(['bytes=4096-8191'])
  })

  it('预取失败后原地址与重定向最终地址都能正常回源', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/gated-fail.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    stats.failOnce.add('/edge/gated-fail-final.ts')
    const first = await fetchBuf(uris[0])
    expect(first.body.equals(gatedBody(0))).toBe(true)

    await waitFor(() => (stats.segRequests.get('/edge/gated-fail-final.ts') ?? 0) >= 1)
    await waitFor(() => (__proxyTest.state() as { prefetch: { inflight: number } }).prefetch.inflight === 0)
    expect(__proxyTest.cachedSegment(`${base}/edge/gated-fail-r1.ts`)).toBe(false)

    // 播放器直接请求原始别名：必须按真实地址回源，不能用别名反向改写造成循环。
    const alias = await fetchBuf(uris[1])
    expect(alias.status).toBe(200)
    expect(alias.body.toString()).toBe('recovered final segment')
    expect(stats.segRequests.get('/edge/gated-fail-r1.ts')).toBe(2)
    expect(stats.segRequests.get('/edge/gated-fail-final.ts')).toBe(2)

    // 直接请求重定向终点也必须可用。
    const final = await fetchBuf(`${base}/edge/gated-fail-final.ts`)
    expect(final.status).toBe(200)
    expect(final.body.toString()).toBe('recovered final segment')
    expect(stats.segRequests.get('/edge/gated-fail-final.ts')).toBe(3)
  })

  it('慢分片直接共享在途预取流，不等待完整下载或重复请求', async () => {
    const { body } = await fetchBuf(proxyFor('/slow.m3u8'))
    const uris = body.toString().split('\n').map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))

    // 首片响应到达后推进后台窗口；不必等第一个 Promise 消费完才启动预取。
    const firstResponse = await fetch(uris[0])
    await waitFor(() => (stats.segRequests.get('/slow1.ts') ?? 0) >= 1)
    await waitFor(() => (stats.segRequests.get('/slow2.ts') ?? 0) >= 1)

    const startedAt = Date.now()
    const secondResponse = await fetch(uris[1])
    expect(Date.now() - startedAt).toBeLessThan(500)
    expect(secondResponse.status).toBe(200)
    const secondBody = Buffer.from(await secondResponse.arrayBuffer())
    expect(secondBody.equals(Buffer.alloc(8192, 1))).toBe(true)
    expect(stats.segRequests.get('/slow1.ts')).toBe(1)

    const firstBody = Buffer.from(await firstResponse.arrayBuffer())
    expect(firstBody.equals(Buffer.alloc(8192, 0))).toBe(true)
  })

  it('起播前预热直接播放列表：播放器请求前已开始拉取起播分片', async () => {
    const proxyUrl = proxyFor('/vod.m3u8')
    expect(await prewarmPlayback(proxyUrl, 0)).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seg0.ts') ?? 0) >= 1)
    await waitFor(() => (stats.segRequests.get('/seg1.ts') ?? 0) >= 1)
    await waitFor(() => (stats.segRequests.get('/seg2.ts') ?? 0) >= 1)
    // ahead=2：只应预热起播片及其后 2 片
    expect(stats.segRequests.get('/seg3.ts') ?? 0).toBe(0)
  })

  it('起播前预热按续播秒数定位分片', async () => {
    const proxyUrl = proxyFor('/vod.m3u8')
    // 8 片 × 4s，第 17 秒落在 seg4
    expect(await prewarmPlayback(proxyUrl, 17)).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seg4.ts') ?? 0) >= 1)
    expect(stats.segRequests.get('/seg0.ts') ?? 0).toBe(0)
  })

  it('起播前预热主列表时选择第一个 variant', async () => {
    expect(await prewarmPlayback(proxyFor('/edge/master.m3u8'), 0)).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seg0.ts') ?? 0) >= 1)
    expect(stats.segRequests.get('/edge/master.m3u8')).toBe(1)
  })

  it('重定向播放列表也能按原始地址预热和后续 seek', async () => {
    const original = `${base}/edge/playlist-redirect.m3u8`
    expect(await prewarmPlayback(proxyFor('/edge/playlist-redirect.m3u8'), 0)).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seg0.ts') ?? 0) >= 1)
    expect((__proxyTest.state() as { playlists: [string, string][] }).playlists)
      .toContainEqual([original, `${base}/vod.m3u8`])
    // 用户后续拖动进度条时，原始地址应能解析到最终播放列表的会话
    expect(warmSeek(original, 8)).toBe(true)
  })

  it('预热拒绝非本代理签发的 URL', async () => {
    expect(await prewarmPlayback('https://example.com/vod.m3u8', 0)).toBe(false)
    expect(await prewarmPlayback(`${base}/vod.m3u8`, 0)).toBe(false)
    expect(await prewarmPlayback(proxyFor('/vod.m3u8').replace('/p/', '/x/'), 0)).toBe(false)
    expect(stats.segRequests.get('/seg0.ts') ?? 0).toBe(0)
  })

  it('相同 URL 和位置的预热会去重', async () => {
    const proxyUrl = proxyFor('/edge/aux.m3u8')
    const [first, second] = await Promise.all([prewarmPlayback(proxyUrl, 0), prewarmPlayback(proxyUrl, 0)])
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(stats.segRequests.get('/edge/aux.m3u8')).toBe(1)
    // 等辅助资源下载完成，避免在途请求泄漏到下一个用例的统计里
    await waitFor(() => __proxyTest.cachedSegment(`${base}/edge/aux-key.bin`))
    await waitFor(() => __proxyTest.cachedSegment(`${base}/edge/aux-init.mp4`))
  })

  it('新的起播预热会中止旧的播放列表请求', async () => {
    const slow = prewarmPlayback(proxyFor('/edge/prewarm-slow.m3u8'), 0)
    await waitFor(() => (stats.segRequests.get('/edge/prewarm-slow.m3u8') ?? 0) === 1)
    const fast = prewarmPlayback(proxyFor('/vod.m3u8'), 0)
    expect(await slow).toBe(false)
    expect(await fast).toBe(true)
    await waitFor(() => (stats.segRequests.get('/seg0.ts') ?? 0) >= 1)
  })

  it('播放列表登记后优先预取 KEY/MAP，播放器请求时命中缓存', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/aux.m3u8'))
    const lines = body.toString().split('\n')
    const keyProxy = /URI="([^"]*aux-key\.bin[^"]*)"/.exec(lines.find((line) => line.includes('aux-key.bin'))!)![1]
    const initProxy = /URI="([^"]*aux-init\.mp4[^"]*)"/.exec(lines.find((line) => line.includes('aux-init.mp4'))!)![1]

    await waitFor(() => (stats.segRequests.get('/edge/aux-key.bin') ?? 0) >= 1)
    await waitFor(() => (stats.segRequests.get('/edge/aux-init.mp4') ?? 0) >= 1)
    await waitFor(() => __proxyTest.cachedSegment(`${base}/edge/aux-key.bin`))
    expect(__proxyTest.cachedSegment(`${base}/edge/aux-init.mp4`)).toBe(true)
    // 仅登记不应启动媒体分片；key/init 才属于登记即预取
    expect(stats.segRequests.get('/edge/aux0.ts') ?? 0).toBe(0)

    const key = await fetch(keyProxy)
    expect(key.status).toBe(200)
    expect(key.headers.get('content-type')).toContain('application/octet-stream')
    expect(Buffer.from(await key.arrayBuffer()).equals(Buffer.alloc(16, 7))).toBe(true)
    expect(stats.segRequests.get('/edge/aux-key.bin')).toBe(1)

    const init = await fetch(initProxy)
    expect(init.status).toBe(200)
    expect(init.headers.get('content-type')).toContain('video/mp4')
    expect(Buffer.from(await init.arrayBuffer()).equals(Buffer.alloc(64, 9))).toBe(true)
    expect(stats.segRequests.get('/edge/aux-init.mp4')).toBe(1)
  })

  it('直播列表（无 ENDLIST）不做预取', async () => {
    const { body } = await fetchBuf(proxyFor('/live.m3u8'))
    const uris = body
      .toString()
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
    expect(uris.length).toBe(3)

    const before = stats.segRequests.get('/live0.ts') ?? 0
    const live0 = await fetchBuf(uris[0])
    expect(live0.body.equals(segBody(0))).toBe(true)
    await new Promise((r) => setTimeout(r, 300))
    // live0 只有播放器自己这一次请求；live1/live2 不应被预取
    expect(stats.segRequests.get('/live0.ts')!).toBe(before + 1)
    expect(stats.segRequests.get('/live1.ts') ?? 0).toBe(0)
    expect(stats.segRequests.get('/live2.ts') ?? 0).toBe(0)
  })
})

describe('代理：边界、跳转和取消', () => {
  it.each(['invalid', 'protocol'])('预取 %s Location 失败收敛且代理继续可用', async (kind) => {
    const { body } = await fetchBuf(proxyFor(`/edge/${kind}.m3u8`))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    expect((await fetchBuf(uris[0])).status).toBe(200)
    await waitFor(() => (stats.segRequests.get(`/edge/${kind}1.ts`) ?? 0) === 1)
    await waitFor(() => (__proxyTest.state() as { prefetch: { inflight: number } }).prefetch.inflight === 0)
    expect(__proxyTest.cachedSegment(`${base}/edge/${kind}1.ts`)).toBe(false)
    expect((await fetchBuf(proxyFor('/live.m3u8'))).status).toBe(200)
  })

  it.each(['invalid-redirect', 'protocol-redirect'])('普通 %s 返回 502', async (path) => {
    const result = await fetchBuf(proxyFor(`/edge/${path}`))
    expect(result.status).toBe(502)
    expect(stats.segRequests.get(`/edge/${path}`)).toBe(1)
  })

  it.each(['playlist', 'html', 'sniffer'])('%s chunked 超大 body 立即拒绝且不返回截断成功内容', async (kind) => {
    const result = await fetchBuf(proxyFor(`/edge/oversize-${kind}`))
    expect(result.status).toBe(502)
    expect(result.body.toString()).toMatch(/字节限制/)
    expect(stats.segRequests.get(`/edge/oversize-${kind}`)).toBe(1)
    await waitFor(() => stats.closed.has(`/edge/oversize-${kind}`))
  }, 10000)

  it('持续慢 body 也受总时限限制', async () => {
    const startedAt = Date.now()
    const result = await fetchBuf(proxyFor('/edge/slow.m3u8'))
    expect(result.status).toBe(502)
    expect(result.body.toString()).toMatch(/超时/)
    expect(Date.now() - startedAt).toBeLessThan(2200)
    expect(stats.segRequests.get('/edge/slow.m3u8')).toBe(1)
    await waitFor(() => stats.closed.has('/edge/slow.m3u8'))
  })

  it('直播媒体流可超过文本总时限持续传输', async () => {
    const result = await fetchBuf(proxyFor('/edge/long-live.ts'))
    expect(result.status).toBe(200)
    expect(result.body.equals(Buffer.concat([segBody(0), segBody(1)]))).toBe(true)
  })

  it('HTML 跟随失败保留重试预算，最多请求三次', async () => {
    const result = await fetchBuf(proxyFor('/edge/html-retry'))
    expect(result.status).toBe(502)
    expect(stats.segRequests.get('/edge/html-retry')).toBe(1)
    expect(stats.segRequests.get('/edge/reset.m3u8')).toBe(3)
  })

  it('HTML 与 HTTP 跳转循环在统一跳数上限内结束', async () => {
    const result = await fetchBuf(proxyFor('/edge/html-loop'))
    expect(result.status).toBe(502)
    expect(result.body.toString()).toContain('重定向次数过多')
    expect((stats.segRequests.get('/edge/html-loop') ?? 0) + (stats.segRequests.get('/edge/html-loop.m3u8') ?? 0)).toBe(6)
  })

  it('共享预取流中断会截断客户端且不重复下载', async () => {
    const { body } = await fetchBuf(proxyFor('/edge/shared-abort.m3u8'))
    const uris = body.toString().split('\n').filter((line) => line && !line.startsWith('#'))
    await fetchBuf(uris[0])
    await waitFor(() => stats.segRequests.get('/edge/shared1.ts') === 1)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('client fallback timeout')), 800)
    try {
      const response = await fetch(uris[1], { signal: controller.signal })
      await expect(response.arrayBuffer()).rejects.toBeInstanceOf(Error)
      expect(controller.signal.aborted).toBe(false)
      expect(stats.segRequests.get('/edge/shared1.ts')).toBe(1)
    } finally {
      clearTimeout(timer)
    }
  })

  it('持续 503 最多三次并返回失败', async () => {
    const result = await fetchBuf(proxyFor('/edge/retry'))
    expect(result.status).toBe(502)
    expect(result.body.toString()).toContain('503')
    expect(stats.segRequests.get('/edge/retry')).toBe(3)
  })

  it('客户端断开取消等待中的重试', async () => {
    const controller = new AbortController()
    const pending = fetch(proxyFor('/edge/retry'), { signal: controller.signal }).catch((error) => error)
    await waitFor(() => stats.segRequests.get('/edge/retry') === 1)
    controller.abort()
    expect(await pending).toBeInstanceOf(Error)
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(stats.segRequests.get('/edge/retry')).toBe(1)
  })

  it('客户端断开可取消 HTML 跟随后正在收集的上游', async () => {
    const controller = new AbortController()
    const pending = fetch(proxyFor('/edge/html-cancel'), { signal: controller.signal }).catch((error) => error)
    await waitFor(() => stats.segRequests.get('/edge/cancel.m3u8') === 1)
    controller.abort()
    expect(await pending).toBeInstanceOf(Error)
    await waitFor(() => stats.closed.has('/edge/cancel.m3u8'))
    expect(stats.segRequests.get('/edge/cancel.m3u8')).toBe(1)
  })
})

describe('代理：透明重试与断流', () => {
  it('上游第一次连接被 reset → 代理重试，客户端拿到完整数据', async () => {
    stats.resetNext.set('/seg9.ts', 1) // 第一次 reset，第二次成功
    const { status, body } = await fetchBuf(proxyFor('/seg9.ts'))
    expect(status).toBe(200)
    expect(body.equals(segBody(9))).toBe(true)
    expect(stats.segRequests.get('/seg9.ts')).toBe(2) // 确认发生了重试
  })

  it('上游传输中途卡死 → 响应干净截断，不混入错误文本', async () => {
    stats.stallMid.add('/stall1.ts')
    const res = await fetch(proxyFor('/stall1.ts'))
    let aborted = false
    let received = 0
    let tail = ''
    try {
      const reader = res.body!.getReader()
      const parts: Uint8Array[] = []
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        parts.push(value)
        received += value.length
      }
      tail = Buffer.concat(parts).subarray(-100).toString('utf8')
    } catch {
      aborted = true
    }
    const expected = segBody(1).length * 2
    expect(received).toBeLessThan(expected) // 明确截断
    if (!aborted) {
      expect(tail).not.toContain('上游') // 错误文本绝不能混进视频字节流
      expect(tail).not.toContain('失败')
    }
  }, 40000)
})
