#!/usr/bin/env node
/**
 * Opt-in, local-only desktop cache validation. Never part of the default test suite.
 *
 * node scripts/playback-cache-decode-check.mjs [--tail-only]
 *   [--media-dir <synthetic HLS directory>] [--ffmpeg <executable>]
 *   [--timeout-ms <ms>] [--report <JSON file>]
 *
 * Mirrors proxy.lan.test.ts: keep requestPinned and its grant policy real, inject
 * one synthetic DNS answer, then redirect only that validated socket to our own
 * ephemeral loopback fixture. No production policy or source module is modified.
 * Playlist snapshots are replayed locally because this check validates cached
 * media decoding, not offline persistence of the playlist itself.
 */
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { registerHooks, stripTypeScriptTypes, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createPlaybackCacheFixture } from './playback-cache-fixture.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MAIN_URL = pathToFileURL(join(ROOT, 'src/main/')).href
const FIXTURE_HOST = 'playback-cache-fixture.invalid'
const DNS_ADDRESS = '192.168.20.10'
const LOG = '[playback-cache-decode-check]'
const USAGE = 'Usage: node scripts/playback-cache-decode-check.mjs [--tail-only] [--media-dir <directory>] [--ffmpeg <executable>] [--timeout-ms <ms>] [--report <JSON file>]'

function options(args) {
  const result = {
    mediaDir: join(ROOT, '.tmp/playback-cache-validation-0.6.3/media'),
    ffmpeg: join(ROOT, '.tmp/ffmpeg-validation-0.6.3/ffmpeg.exe'),
    timeoutMs: 120000,
    tailOnly: false
  }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--help' || arg === '-h') return { help: true }
    if (arg === '--tail-only') { result.tailOnly = true; continue }
    const key = { '--media-dir': 'mediaDir', '--ffmpeg': 'ffmpeg', '--timeout-ms': 'timeoutMs', '--report': 'reportFile' }[arg]
    if (!key || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(USAGE)
    result[key] = args[++index]
  }
  result.mediaDir = resolve(result.mediaDir)
  result.ffmpeg = resolve(result.ffmpeg)
  if (result.reportFile) result.reportFile = resolve(result.reportFile)
  result.timeoutMs = Number(result.timeoutMs)
  assert(Number.isSafeInteger(result.timeoutMs) && result.timeoutMs >= 1000 && result.timeoutMs <= 600000,
    'timeout-ms must be an integer from 1000 to 600000')
  return result
}

async function listen(server) {
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); done() })
  })
  return `http://127.0.0.1:${server.address().port}`
}

async function closeServer(server) {
  if (!server.listening) return
  await new Promise((done, reject) => {
    server.close((error) => error ? reject(error) : done())
    server.closeAllConnections()
  })
}

async function getJson(url, method = 'GET') {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(5000) })
  assert.equal(response.status, 200, `fixture control returned ${response.status}`)
  return response.json()
}

async function decode(ffmpeg, input, timeoutMs, localFile = false) {
  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-xerror', '-err_detect', 'explode',
    '-protocol_whitelist', localFile ? 'file' : 'http,tcp',
    '-allowed_extensions', 'ALL', '-extension_picky', '0',
    ...(!localFile ? ['-rw_timeout', '5000000'] : []),
    '-i', input, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-fps_mode', 'passthrough', '-nostats', '-stats_period', '0.25',
    '-progress', 'pipe:1', '-f', 'null', '-'
  ]
  const started = performance.now()
  const child = spawn(ffmpeg, args, { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  let errors = ''
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output = (output + chunk).slice(-131072) })
  child.stderr.setEncoding('utf8').on('data', (chunk) => { errors = (errors + chunk).slice(-65536) })
  try {
    const code = await new Promise((done, reject) => {
      child.once('error', reject)
      child.once('close', done)
    })
    assert(!timedOut, `FFmpeg decode exceeded ${timeoutMs} ms`)
    assert.equal(code, 0, `FFmpeg decode failed: ${errors || output}`)
    assert.equal(errors.trim(), '', `FFmpeg reported a decode error: ${errors}`)
    const progress = Object.fromEntries(output.trim().split(/\r?\n/).map((line) => line.split('=')))
    const frames = Number(progress.frame)
    const seconds = Number(progress.out_time_us) / 1e6
    assert.equal(progress.progress, 'end', 'FFmpeg did not finish decoding')
    assert(Number.isSafeInteger(frames) && frames > 0, `invalid decoded frame count: ${progress.frame}`)
    assert(Number.isFinite(seconds) && seconds > 0, `invalid decoded duration: ${progress.out_time_us}`)
    return { frames, seconds, elapsedMs: Math.round(performance.now() - started) }
  } finally { clearTimeout(timer) }
}

function sha256(source) { return createHash('sha256').update(source).digest('hex') }

function installTypescriptLoader() {
  // Only the trusted application modules are transformed; media is always data.
  const sourceHashes = {}
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(MAIN_URL) && specifier.startsWith('.') && !extname(specifier)) {
        return nextResolve(`${specifier}.ts`, context)
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url.startsWith(MAIN_URL) && url.endsWith('.ts')) {
        const source = readFileSync(fileURLToPath(url), 'utf8')
        sourceHashes[fileURLToPath(url)] = sha256(source)
        return {
          format: 'module', shortCircuit: true,
          source: stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: url })
        }
      }
      return nextLoad(url, context)
    }
  })
  return { hooks, sourceHashes }
}

function installFixtureTransport() {
  const originalLookup = dns.lookup
  const originalRequest = http.request
  const originalHttpsRequest = https.request
  let allowedOrigin
  let socketRequests = 0
  let deniedSocketRequests = 0
  dns.lookup = async (hostname, settings) => {
    assert.equal(hostname, FIXTURE_HOST, 'unexpected DNS lookup; real DNS is forbidden')
    assert.equal(settings?.all, true)
    return [{ address: DNS_ADDRESS, family: 4 }]
  }
  http.request = (settings, callback) => {
    try {
      assert(settings && typeof settings === 'object' && !(settings instanceof URL), 'unexpected HTTP transport call')
      assert.equal(settings.hostname, FIXTURE_HOST, 'only our synthetic fixture may be an upstream')
      assert.equal(settings.protocol, 'http:')
      const origin = `http://${FIXTURE_HOST}:${settings.port}`
      assert.equal(origin, allowedOrigin, 'fixture origin differs from the exact authorized origin')
      assert(/^\/media\/(?:index\.m3u8|seg\d{3}\.ts)$/.test(settings.path), 'unexpected fixture resource')
      assert.equal(settings.agent, false, 'LAN grant must keep requestPinned agent isolation')
      let pinned
      settings.lookup(FIXTURE_HOST, { all: false }, (error, address, family) => {
        assert.ifError(error)
        pinned = { address, family }
      })
      assert.deepEqual(pinned, { address: DNS_ADDRESS, family: 4 }, 'requestPinned did not validate and pin the injected DNS answer')
      socketRequests++
      return originalRequest.call(http, {
        ...settings, hostname: '127.0.0.1', lookup: undefined, family: 4
      }, callback)
    } catch (error) { deniedSocketRequests++; throw error }
  }
  https.request = () => { deniedSocketRequests++; throw new Error('HTTPS is not used by the local synthetic fixture') }
  syncBuiltinESMExports()
  return {
    authorize(origin) { allowedOrigin = origin },
    stats() { return { socketRequests, deniedSocketRequests } },
    restore() {
      dns.lookup = originalLookup
      http.request = originalRequest
      https.request = originalHttpsRequest
      syncBuiltinESMExports()
    }
  }
}

async function loadProxy() {
  const loader = installTypescriptLoader()
  try {
    const api = await import(pathToFileURL(join(ROOT, 'src/main/proxy.ts')).href)
    return { api, sourceHashes: loader.sourceHashes }
  } finally { loader.hooks.deregister() }
}

async function startObservedProxy(proxy) {
  const original = http.createServer
  const requests = []
  http.createServer = (...args) => {
    const server = original.apply(http, args)
    server.on('request', (request) => {
      const url = new URL(request.url, 'http://127.0.0.1')
      const target = url.searchParams.get('url')
      requests.push({ method: request.method, path: target ? new URL(target).pathname : null })
    })
    return server
  }
  try { return { info: await proxy.startProxy(), requests } }
  finally { http.createServer = original }
}

async function scenario(proxy, observed, transport, settings, fixtureMedia, baseline, position, whole) {
  const cacheDirectory = await mkdtemp(join(tmpdir(), 'libretv-cache-decode-'))
  const fixture = await createPlaybackCacheFixture(settings.mediaDir)
  let replay
  let sessionId
  try {
    const upstream = await listen(fixture.server)
    const fixturePort = fixture.server.address().port
    assert.notEqual(fixturePort, 4189, 'the Android fixture port must remain untouched')
    const origin = `http://${FIXTURE_HOST}:${fixturePort}`
    transport.authorize(origin)
    proxy.configureVideoCache({ directory: cacheDirectory, enabled: true, maxBytes: 128 * 1024 ** 2 })
    const socketsBeforePolicyControl = transport.stats().socketRequests
    const ungranted = proxy.buildProxyUrl(`${origin}/media/index.m3u8`)
    const blocked = await fetch(ungranted, { signal: AbortSignal.timeout(10000) })
    await blocked.text()
    assert.equal(blocked.status, 502, 'real requestPinned policy must reject the injected LAN DNS answer without a grant')
    assert.equal(transport.stats().socketRequests, socketsBeforePolicyControl, 'a denied target must never reach socket transport')
    assert.equal((await getJson(`${upstream}/__test__/stats`)).totalRequests, 0)
    const signed = proxy.buildProxyUrl(`${origin}/media/index.m3u8`, {
      localNetworkOrigin: origin, referer: `${origin}/`, userAgent: 'libretv-local-cache-decode-validation'
    })
    assert.match(new URL(signed).searchParams.get('lan') || '', /^[a-f0-9]{32}$/, 'a real exact-origin LAN grant must be issued')
    const playlistResponse = await fetch(signed, { signal: AbortSignal.timeout(10000) })
    assert.equal(playlistResponse.status, 200)
    const rewritten = await playlistResponse.text()
    const children = rewritten.split(/\r?\n/).filter((line) => line && !line.startsWith('#'))
    assert.equal(children.length, 70)
    for (let index = 0; index < children.length; index++) {
      const child = new URL(children[index])
      assert.equal(child.origin, observed.info.base, 'FFmpeg must fetch segments through the actual proxy')
      assert.equal(child.searchParams.get('url'), `${origin}/media/${fixtureMedia.names[index]}`)
      assert.equal(child.searchParams.get('lan'), new URL(signed).searchParams.get('lan'))
    }
    assert.equal((await getJson(`${upstream}/__test__/stats`)).totalRequests, 1, 'playlist registration must not request media')
    const playerRequestCount = observed.requests.length
    const startedAt = performance.now()
    // Exactly one start signal. No prewarm, warmSeek, updates, or player GETs while waiting.
    sessionId = await proxy.startPlaybackCache(signed, position)
    assert.match(sessionId || '', /^[a-f0-9]{48}$/)
    const firstIndex = position === 10 ? 1 : 0
    const expectedSegments = fixtureMedia.names.length - firstIndex
    let finalStats
    let lastReported = -1
    let beyondFiveObserved = false
    while (performance.now() - startedAt < settings.timeoutMs) {
      const stats = await getJson(`${upstream}/__test__/stats`)
      const ready = fixtureMedia.names.slice(firstIndex)
        .filter((name) => proxy.__proxyTest.cachedSegment(`${origin}/media/${name}`)).length
      if (ready > 5) beyondFiveObserved = true
      if (Math.floor(ready / 10) !== lastReported || ready === expectedSegments) {
        lastReported = Math.floor(ready / 10)
        console.log(`${LOG} position=${position} committed=${ready}/${expectedSegments}; no update hints or player segment requests`)
      }
      assert.equal(observed.requests.length, playerRequestCount, 'the cache must advance without player requests')
      if (ready === expectedSegments && stats.activeRequests === 0 && proxy.__proxyTest.state().prefetch.inflight === 0) {
        finalStats = stats
        break
      }
      await delay(25)
    }
    assert(finalStats, `cache did not finish with a single start at position=${position}; read-only state=${JSON.stringify(proxy.__proxyTest.state())}`)
    assert(beyondFiveObserved)
    const cacheElapsedMs = Math.round(performance.now() - startedAt)
    // The first and only status/position query occurs after every expected segment committed.
    const status = proxy.updatePlaybackCache(sessionId, position)
    assert.equal(status.state, 'complete')
    assert.equal(status.cachedUntil, 420)
    assert.equal(status.duration, 420)
    assert.equal(status.cachedSegments, expectedSegments)
    assert.equal(status.totalSegments, 70)
    const segmentStats = Object.entries(finalStats.media).filter(([path]) => path.endsWith('.ts'))
    assert.equal(segmentStats.length, expectedSegments)
    assert.equal(finalStats.totalRequests, expectedSegments + 1)
    assert.equal(finalStats.media['/media/index.m3u8'].requests, 1)
    for (const [, entry] of segmentStats) {
      assert.equal(entry.requests, 1, 'background cache must not duplicate a segment request')
      assert.deepEqual(entry.statuses, { 200: 1 })
    }
    if (position === 10) assert(!finalStats.media['/media/seg000.ts'], 'resume cache must start at the segment containing 10 seconds')
    const expectedBytes = fixtureMedia.sizes.slice(firstIndex).reduce((sum, size) => sum + size, 0)
    assert.equal(status.cacheBytes, expectedBytes)
    assert.equal(proxy.getVideoCacheStats().bytes, expectedBytes)

    // Full scenario replays the exact rewritten playlist. Tail scenario keeps the
    // actual proxy-issued child URLs unchanged and selects only [360, 420).
    const decodeStart = whole ? 0 : 360
    const decodeDuration = whole ? 420 : 60
    const replayText = whole ? rewritten : [
      '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:60',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      ...children.slice(60).flatMap((child) => ['#EXTINF:6.000000,', child]), '#EXT-X-ENDLIST', ''
    ].join('\n')
    let replayRequests = 0
    replay = http.createServer((request, response) => {
      assert.equal(request.url, '/snapshot.m3u8')
      replayRequests++
      response.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(replayText) })
      response.end(replayText)
    })
    const replayBase = await listen(replay)
    const offline = await getJson(`${upstream}/__test__/offline`, 'POST')
    assert.equal(offline.online, false)
    const offlineBefore = await getJson(`${upstream}/__test__/stats`)
    const socketsBefore = transport.stats().socketRequests
    const proxyBefore = observed.requests.length
    console.log(`${LOG} fixture=${upstream} offline; decoding cached [${decodeStart},420) through actual proxy HLS URLs`)
    const decoded = await decode(settings.ffmpeg, `${replayBase}/snapshot.m3u8`, settings.timeoutMs)
    const after = await getJson(`${upstream}/__test__/stats`)
    const newProxyRequests = observed.requests.slice(proxyBefore)
    const expectedFrames = baseline.frames * decodeDuration / 420
    assert(Number.isSafeInteger(expectedFrames))
    assert.equal(decoded.frames, expectedFrames, 'decoded frames must match the local source baseline')
    assert(Math.abs(decoded.seconds - decodeDuration) < 0.1, 'decoded duration must cover the complete selected interval')
    assert.equal(after.online, false)
    assert.equal(after.totalRequests, offlineBefore.totalRequests, 'offline decoding must make zero new upstream requests')
    assert.equal(transport.stats().socketRequests, socketsBefore, 'offline decoding must not attempt an upstream socket')
    assert.deepEqual(after.media, offlineBefore.media, 'offline upstream media stats must remain unchanged')
    assert(newProxyRequests.length >= (whole ? 70 : 10), 'FFmpeg must request cached segments from the proxy')
    const paths = new Set(newProxyRequests.map((request) => request.path))
    const expectedPaths = fixtureMedia.names.slice(whole ? 0 : 60).map((name) => `/media/${name}`)
    assert.deepEqual([...paths].sort(), [...expectedPaths].sort())
    const result = {
      position, startSignals: 1, updateHintsWhileCaching: 0, playerRequestsWhileCaching: 0,
      ungrantedPolicyControl: { status: blocked.status, upstreamSocketAttempts: 0 },
      passedFiveSegmentsWithoutHints: beyondFiveObserved,
      upstreamSegments: expectedSegments, upstreamRequests: finalStats.totalRequests,
      duplicateUpstreamSegments: 0, cacheElapsedMs, status,
      decode: {
        interval: [decodeStart, 420], ...decoded, expectedFrames, proxyRequests: newProxyRequests.length,
        proxyUniqueSegments: paths.size, manifestSnapshotRequests: replayRequests,
        newUpstreamRequests: after.totalRequests - offlineBefore.totalRequests,
        newUpstreamSocketAttempts: transport.stats().socketRequests - socketsBefore
      }
    }
    console.log(`${LOG} PASS position=${position}: ${decoded.frames} decoded frames / ${decoded.seconds}s; new upstream requests=0`)
    return result
  } finally {
    if (sessionId) proxy.stopPlaybackCache(sessionId)
    if (replay) await closeServer(replay)
    await fixture.close()
    await proxy.clearVideoCache()
    await rm(cacheDirectory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
}

async function main() {
  const startedAt = new Date().toISOString()
  const settings = options(process.argv.slice(2))
  if (settings.help) { console.log(USAGE); return }
  assert((await stat(settings.ffmpeg)).isFile(), 'FFmpeg executable is missing')
  const source = await readFile(join(settings.mediaDir, 'index.m3u8'), 'utf8')
  assert(source.startsWith('#EXTM3U'))
  assert(source.includes('#EXT-X-ENDLIST'))
  assert(!/URI\s*=|#EXT-X-BYTERANGE/i.test(source), 'this harness requires the clear synthetic MPEG-TS fixture')
  const names = source.split(/\r?\n/).filter((line) => line && !line.startsWith('#'))
  assert.deepEqual(names, Array.from({ length: 70 }, (_, index) => `seg${String(index).padStart(3, '0')}.ts`))
  const durations = [...source.matchAll(/^#EXTINF:([\d.]+),/gm)].map((match) => Number(match[1]))
  assert.equal(durations.length, 70)
  assert(durations.every((duration) => duration === 6))
  const sizes = await Promise.all(names.map(async (name) => (await stat(join(settings.mediaDir, name))).size))
  console.log(`${LOG} decoding local synthetic source baseline (420 seconds, 70 segments)`)
  const baseline = await decode(settings.ffmpeg, join(settings.mediaDir, 'index.m3u8'), settings.timeoutMs, true)
  assert(Math.abs(baseline.seconds - 420) < 0.1)
  console.log(`${LOG} source baseline=${baseline.frames} frames / ${baseline.seconds}s`)
  const transport = installFixtureTransport()
  let proxy
  try {
    const loaded = await loadProxy()
    proxy = loaded.api
    const observed = await startObservedProxy(proxy)
    const resumePaused = await scenario(proxy, observed, transport, settings, { names, sizes }, baseline, 10, false)
    const wholeEpisode = settings.tailOnly ? undefined
      : await scenario(proxy, observed, transport, settings, { names, sizes }, baseline, 0, true)
    assert.equal(transport.stats().deniedSocketRequests, 0)
    const currentHashes = await Promise.all(Object.entries(loaded.sourceHashes)
      .map(async ([path, hash]) => sha256(await readFile(path)) === hash))
    const report = {
      schemaVersion: 1, passed: true, startedAt, finishedAt: new Date().toISOString(),
      command: [process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)],
      inputs: { mediaDir: settings.mediaDir, ffmpeg: settings.ffmpeg, node: process.version, playlistSha256: sha256(source) },
      coreSourceSha256: loaded.sourceHashes, coreSourcesUnchangedAtFinish: currentHashes.every(Boolean),
      baseline, resumePaused, ...(wholeEpisode ? { wholeEpisode } : {}),
      transport: { policy: 'real requestPinned + exact-origin LAN grant; isolated DNS/socket injection', ...transport.stats() },
      scope: {
        playlist: 'locally replayed actual proxy rewrite; tail selects its unchanged signed segment URLs',
        seekPriorityAndCancellation: 'covered by core tests, not exercised by this decode harness',
        androidFixture4189: 'untouched', externalServices: false
      }
    }
    const serialized = `${JSON.stringify(report, null, 2)}\n`
    console.log(serialized)
    if (settings.reportFile) {
      await mkdir(dirname(settings.reportFile), { recursive: true })
      await writeFile(settings.reportFile, serialized)
      console.log(`${LOG} JSON report: ${settings.reportFile}`)
    }
  } finally {
    proxy?.stopProxy()
    transport.restore()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`${LOG} FAIL ${error.stack || error}`); process.exitCode = 1 })
}
