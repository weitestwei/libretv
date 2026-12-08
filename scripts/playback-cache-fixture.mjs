#!/usr/bin/env node
/** Local synthetic-media fixture. Uses no remote services or package dependencies. */
import { createServer } from 'node:http'
import { open, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const CMS_PATH = '/api.php/provide/vod'
const TITLE = '持续缓存验证'
const MIME_TYPES = new Map([
  ['.m3u8', 'application/vnd.apple.mpegurl'],
  ['.ts', 'video/mp2t'],
  ['.mp4', 'video/mp4'],
  ['.m4s', 'video/iso.segment']
])
const USAGE = 'Usage: node scripts/playback-cache-fixture.mjs <mediaDir> [port=4189]'

function httpError(status, message) {
  return Object.assign(new Error(message), { status })
}

function reply(req, res, status, body, headers = {}, sample) {
  if (res.destroyed) return
  const data = Buffer.from(body)
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    ...headers
  })
  if (req.method === 'HEAD') res.end()
  else {
    if (sample) sample.bytes += data.length
    res.end(data)
  }
}

function json(req, res, status, value, headers = {}) {
  reply(req, res, status, `${JSON.stringify(value)}\n`, {
    'Content-Type': 'application/json; charset=utf-8', ...headers
  })
}

function requestOrigin(req, port) {
  const host = req.headers.host || `127.0.0.1:${port}`
  if (!/^[a-zA-Z0-9.:[\]-]+$/.test(host)) throw httpError(400, 'Invalid Host header')
  let url
  try { url = new URL(`http://${host}`) } catch { throw httpError(400, 'Invalid Host header') }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw httpError(400, 'Invalid Host header')
  }
  return url.origin
}

function cmsResponse(url, origin) {
  const item = {
    vod_id: 1,
    vod_name: TITLE,
    type_id: 1,
    type_name: '电影',
    vod_year: '2026',
    vod_pic: '',
    vod_remarks: '本地合成媒体',
    vod_content: '用于验证本集持续缓存、暂停下载、额度和离线播放。',
    vod_play_from: 'm3u8',
    vod_play_url: `第1集$${origin}/media/index.m3u8`
  }
  const keyword = (url.searchParams.get('wd') || '').trim()
  const ids = url.searchParams.get('ids')
  const type = url.searchParams.get('t')
  const matches = (!keyword || TITLE.includes(keyword)) &&
    (!ids || ids.split(',').includes('1')) && (!type || type === '1')
  const requestedPage = Number(url.searchParams.get('pg') || 1)
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1
  return {
    code: 1, msg: 'ok', page, pagecount: matches ? 1 : 0, limit: 20, total: matches ? 1 : 0,
    class: [{ type_id: 1, type_name: '电影' }],
    list: matches && page === 1 ? [item] : []
  }
}

function byteRange(header, size) {
  if (header === undefined) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (!match[1] && !match[2]) || size === 0) throw httpError(416, 'Unsatisfiable byte range')
  const first = match[1] ? Number(match[1]) : null
  const last = match[2] ? Number(match[2]) : null
  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) {
    throw httpError(416, 'Unsatisfiable byte range')
  }
  if (first === null) {
    if (last <= 0) throw httpError(416, 'Unsatisfiable byte range')
    return { start: Math.max(0, size - last), end: size - 1 }
  }
  if (first >= size || (last !== null && last < first)) throw httpError(416, 'Unsatisfiable byte range')
  return { start: first, end: Math.min(last ?? size - 1, size - 1) }
}

async function mediaPath(root, rawPath) {
  let name
  try { name = decodeURIComponent(rawPath.slice('/media/'.length)) } catch { throw httpError(400, 'Invalid media path') }
  const parts = name.split('/')
  if (!name || name.length > 2048 || /[\\\0:]/.test(name) ||
      parts.some((part) => !part || part.startsWith('.')) || !MIME_TYPES.has(extname(name).toLowerCase())) {
    throw httpError(403, 'Media path is not allowed')
  }
  const target = await realpath(resolve(root, ...parts))
  const within = relative(root, target)
  if (!within || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within) ||
      !MIME_TYPES.has(extname(target).toLowerCase())) {
    throw httpError(403, 'Media path leaves the fixture directory or uses a disallowed file type')
  }
  return target
}

/** Exported so local checks can listen on an ephemeral port and close without signals. */
export async function createPlaybackCacheFixture(mediaDir) {
  const root = await realpath(resolve(mediaDir))
  if (!(await stat(root)).isDirectory()) throw new Error('mediaDir must be an existing directory')
  const startedAt = new Date().toISOString()
  const media = new Map()
  const recentRequests = []
  let online = true
  let delayMs = 0
  let totalRequests = 0
  let activeRequests = 0
  let closePromise

  function track(req, res, path) {
    let entry = media.get(path)
    if (!entry) {
      entry = { requests: 0, completedRequests: 0, bytes: 0, statuses: {}, totalMs: 0, maxMs: 0, lastRequest: null }
      media.set(path, entry)
    }
    const sample = {
      id: ++totalRequests, path, method: req.method, range: req.headers.range || null,
      startedAt: new Date().toISOString(), status: null, bytes: 0, durationMs: null, aborted: false
    }
    const start = performance.now()
    entry.requests++
    entry.lastRequest = sample
    activeRequests++
    recentRequests.push(sample)
    if (recentRequests.length > 2000) recentRequests.shift()
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      sample.status = res.headersSent ? res.statusCode : 0
      sample.durationMs = Math.round((performance.now() - start) * 1000) / 1000
      sample.aborted = !res.writableFinished
      entry.completedRequests++
      entry.bytes += sample.bytes
      entry.statuses[sample.status] = (entry.statuses[sample.status] || 0) + 1
      entry.totalMs += sample.durationMs
      entry.maxMs = Math.max(entry.maxMs, sample.durationMs)
      activeRequests--
    }
    res.once('finish', finish)
    res.once('close', finish)
    return sample
  }

  function snapshot() {
    return {
      startedAt, online, delayMs, totalRequests, activeRequests,
      bytes: [...media.values()].reduce((total, entry) => total + entry.bytes, 0),
      media: Object.fromEntries([...media].map(([path, entry]) => [path, {
        ...entry, avgMs: entry.completedRequests ? entry.totalMs / entry.completedRequests : 0
      }])),
      recentRequests
    }
  }

  async function serveMedia(req, res, rawPath, sample) {
    const cors = { 'Access-Control-Allow-Origin': '*' }
    const unavailable = () => reply(req, res, 503, 'Synthetic media is offline\n', { ...cors, 'Retry-After': '1' }, sample)
    if (!online) return unavailable()
    const target = await mediaPath(root, rawPath)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.once('close', cancel)
    try {
      if (delayMs) await delay(delayMs, undefined, { signal: controller.signal })
      if (res.destroyed) return
      if (!online) return unavailable()
      const handle = await open(target, 'r')
      try {
        const info = await handle.stat()
        if (!info.isFile()) throw httpError(404, 'Media file not found')
        let range
        try { range = byteRange(req.headers.range, info.size) } catch (error) {
          if (error.status === 416) {
            reply(req, res, 416, `${error.message}\n`, {
              ...cors, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${info.size}`
            }, sample)
            return
          }
          throw error
        }
        const headers = {
          ...cors, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes',
          'Content-Type': MIME_TYPES.get(extname(target).toLowerCase()) || 'application/octet-stream',
          'Content-Length': range ? range.end - range.start + 1 : info.size
        }
        if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${info.size}`
        res.writeHead(range ? 206 : 200, headers)
        if (req.method === 'HEAD' || info.size === 0) { res.end(); return }
        const stream = handle.createReadStream({ ...range, autoClose: false })
        stream.on('data', (chunk) => { sample.bytes += chunk.length })
        await pipeline(stream, res)
      } finally { await handle.close() }
    } finally { res.removeListener('close', cancel) }
  }

  async function route(req, res) {
    req.resume()
    let sample
    try {
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw httpError(400, 'Invalid request target')
      const rawPath = req.url.split('?')[0]
      const url = new URL(req.url, 'http://127.0.0.1')
      if (rawPath.startsWith('/__test__/')) {
        if (!['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
          throw httpError(403, 'Test controls only accept 127.0.0.1')
        }
        if (rawPath === '/__test__/stats') {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            reply(req, res, 405, 'Use GET\n', { Allow: 'GET, HEAD' }); return
          }
          json(req, res, 200, snapshot()); return
        }
        if (!['/__test__/offline', '/__test__/online', '/__test__/delay'].includes(rawPath)) throw httpError(404, 'Not found')
        if (req.method !== 'POST') { reply(req, res, 405, 'Use POST\n', { Allow: 'POST' }); return }
        if (rawPath === '/__test__/offline') online = false
        if (rawPath === '/__test__/online') { online = true; delayMs = 0 }
        if (rawPath === '/__test__/delay') {
          const value = url.searchParams.get('ms')
          if (value === null || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > 10000) {
            throw httpError(400, 'ms must be an integer from 0 to 10000')
          }
          delayMs = Number(value)
        }
        json(req, res, 200, { online, delayMs }); return
      }
      if (rawPath.startsWith('/media/')) sample = track(req, res, rawPath)
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        reply(req, res, 405, 'Use GET or HEAD\n', { Allow: 'GET, HEAD' }, sample); return
      }
      if (rawPath === CMS_PATH || rawPath === `${CMS_PATH}/`) {
        json(req, res, 200, cmsResponse(url, requestOrigin(req, server.address()?.port)), {
          'Access-Control-Allow-Origin': '*'
        })
        return
      }
      if (sample) { await serveMedia(req, res, rawPath, sample); return }
      throw httpError(404, 'Not found')
    } catch (error) {
      if (res.destroyed) return
      if (res.headersSent) { res.destroy(); return }
      const status = error.status || (['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : error.code === 'EACCES' ? 403 : 500)
      const message = error.status ? error.message : status === 404 ? 'Media file not found' : 'Fixture request failed'
      reply(req, res, status, `${message}\n`, {}, sample)
    }
  }

  const server = createServer((req, res) => { void route(req, res) })
  server.requestTimeout = 15000
  server.headersTimeout = 10000
  server.keepAliveTimeout = 1000

  function close() {
    if (closePromise) return closePromise
    closePromise = new Promise((done, reject) => {
      const force = setTimeout(() => server.closeAllConnections(), 5000)
      force.unref()
      server.close((error) => {
        clearTimeout(force)
        if (error) reject(error)
        else done()
      })
      server.closeIdleConnections()
    })
    return closePromise
  }

  return { server, close }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(`${USAGE}\nListens on 0.0.0.0. Test controls accept only 127.0.0.1.\nPOST /__test__/delay?ms=0..10000 sets each media-request delay; online resets it.`)
    return
  }
  if (args.length < 1 || args.length > 2) throw new Error(USAGE)
  const portValue = args[1] ?? '4189'
  const port = Number(portValue)
  if (!/^\d+$/.test(portValue) || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('port must be an integer from 1 to 65535')
  }
  const fixture = await createPlaybackCacheFixture(args[0])
  await new Promise((done, reject) => {
    fixture.server.once('error', reject)
    fixture.server.listen(port, '0.0.0.0', () => { fixture.server.removeListener('error', reject); done() })
  })
  console.log(`[playback-cache-fixture] Listening on 0.0.0.0:${port}`)
  console.log(`Desktop CMS: http://127.0.0.1:${port}${CMS_PATH}`)
  console.log(`Android emulator CMS: http://10.0.2.2:${port}${CMS_PATH}`)
  console.log(`Media: http://127.0.0.1:${port}/media/index.m3u8`)
  console.log(`Stats: http://127.0.0.1:${port}/__test__/stats`)
  console.log('POST /__test__/offline | /__test__/online | /__test__/delay?ms=0..10000 (loopback only)')
  const shutdown = () => {
    console.log('[playback-cache-fixture] Closing server')
    void fixture.close().catch((error) => { console.error(error.message); process.exitCode = 1 })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`[playback-cache-fixture] ${error.message}`); process.exitCode = 1 })
}
