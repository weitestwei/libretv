/**
 * 本地流媒体代理 —— 客户端内置的「后端代理」，解决：
 * 1. 防盗链：自动附带源站 Referer / User-Agent
 * 2. CORS：附加 Access-Control-Allow-* 头，渲染进程可自由请求
 * 3. m3u8 改链：播放列表内所有 URI（分片/子列表/key/映射）改写回本代理
 * 4. Range 透传：支持拖动进度条（206 Partial Content）
 * 5. VOD 分片预取：请求第 N 片时后台并行预取 N+1..N+5（见 prefetch.ts），
 *    吸收源站 CDN 的单连接限速与慢分片抖动
 * 6. 起播前预热：播放器创建前拉取播放列表并按起播位置预取，KEY/MAP 也优先缓存
 * 7. 透明重试：上游闪断/DNS 抖动自动重拉（最多 2 次），不惊动播放器
 *
 * 仅监听 127.0.0.1，随机端口 + 每次启动随机 token 路径，防止本机其他程序滥用。
 */
import http from 'node:http'
import { PassThrough } from 'node:stream'
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto'
import type { Socket } from 'node:net'
import type { VideoCacheStatus } from '../shared/types'
import { analyzeCachePlaylist, extractM3U8FromHtml, isM3U8Body, rewritePlaylist, type HlsCachePlaylist } from './m3u8'
import {
  SegmentPrefetcher, ContinuousSegmentPrefetcher, idleVideoCacheStatus, parseRangeHeader,
  type PrefetchAuxiliary, type PrefetchAuxiliaryKind, type PrefetchResult, type PrefetchStorage
} from './prefetch'
import {
  DEFAULT_VIDEO_CACHE_BYTES, VideoCacheDisk, VideoCacheLimitedError, type VideoCacheWriter
} from './video-cache-disk'
import {
  BodyLimitError, DEFAULT_UA, nodeBodyStream, parseHttpUrl, readBoundedBytes, requestPinned,
  sharedHttpAgent, sharedHttpsAgent
} from './http'

export interface ProxyInfo {
  base: string
  token: string
}

interface ProxyRequestContext {
  referer?: string
  userAgent?: string
  /** 仅保存服务端签发的 opaque token，不能从代理 query 接收原始 origin。 */
  localNetworkGrant?: string
  /** 根播放地址签发的身份，沿列表及分片传播，不能由 unsigned query 恢复。 */
  provenance?: string
  adFilter?: boolean
}

interface TargetRequest extends ProxyRequestContext {
  url: string
}

interface LocalNetworkGrant {
  origin: string
  expiresAt: number
  controller: AbortController
}

interface ProxyUrlOptions {
  referer?: string
  userAgent?: string
  adFilter?: boolean
  localNetworkOrigin?: string
  provenance?: string
}

const LOCAL_NETWORK_GRANT_TTL_MS = 30 * 60 * 1000
const MAX_LOCAL_NETWORK_GRANTS = 128
const localNetworkGrants = new Map<string, LocalNetworkGrant>()

const MAX_REDIRECTS = 5
const PLAYLIST_MAX_BYTES = 32 * 1024 * 1024
const COLLECT_TOTAL_TIMEOUT_MS = Number(process.env.LIBRETV_PROXY_COLLECT_TIMEOUT_MS) || 30000
const UPSTREAM_IDLE_TIMEOUT_MS = Number(process.env.LIBRETV_PROXY_IDLE_TIMEOUT_MS) || 30000
const PREFETCH_TIMEOUT_MS = Number(process.env.LIBRETV_PROXY_PREFETCH_IDLE_TIMEOUT_MS) || 30000
const PREFETCH_TOTAL_TIMEOUT_MS = Number(process.env.LIBRETV_PROXY_PREFETCH_TOTAL_TIMEOUT_MS) || 5 * 60 * 1000
const PREFETCH_SEGMENT_MAX_BYTES = 256 * 1024 * 1024
const DISK_SHARED_PREFIX_BYTES = 512 * 1024
const proxySigningKey = randomBytes(32)
const PREFETCH_RETRIES = 2
/** 在途预取未返回响应头时允许短暂接管；不能无期限占着并发槽等待一个死连接。 */
const PREFETCH_ADOPT_TIMEOUT_MS = 5000
/** 上游连接级错误（可安全重试）的判定 */
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_SOCKET'
])
const MAX_TRIES = 3

let server: http.Server | null = null
let info: ProxyInfo | null = null
let starting: Promise<ProxyInfo> | null = null
const sockets = new Set<Socket>()
/** 已经在输出的预取响应，播放器可直接消费同一个字节流，不能另开一份上游下载。 */
interface PrefetchStreamTask {
  url: string
  stream?: PassThrough
  claimed: boolean
  finished: boolean
  cancelled: boolean
  /** key/init 等辅助资源：不共享流，避免把响应标成视频分片 */
  auxiliary: boolean
  contentType?: string
  storage?: PrefetchStorage
  readyWaiters: Set<(stream: PassThrough | null) => void>
}

const MAX_SHARED_STREAMS = 12
const MAX_REDIRECT_ALIASES = 64
const sharedSegmentStreams = new Map<string, PassThrough>()
const claimedSharedStreams = new WeakSet<PassThrough>()
const prefetchStreamTasks = new Map<string, PrefetchStreamTask>()
let sharedStreamClaims = 0

/** 预取器：用与普通请求相同的头部策略，经连接池拉取分片供缓存。 */
const prefetchFetch = (url: string, ctx: ProxyRequestContext, signal?: AbortSignal,
  auxiliary?: PrefetchAuxiliaryKind, storage?: PrefetchStorage): Promise<PrefetchResult | null> =>
  fetchPrefetchSegment(url, ctx, signal, auxiliary, storage)
let prefetcher: SegmentPrefetcher = new SegmentPrefetcher(prefetchFetch)
let cacheDisk: VideoCacheDisk | undefined
let cacheConfig: { directory: string; enabled: boolean; maxBytes: number } | undefined
interface PlaybackCacheBinding {
  id: string
  proxyUrl: string
  target: TargetRequest
  position: number
  mediaUrl?: string
  error?: string
}
let playbackCache: PlaybackCacheBinding | undefined
let cacheStartGeneration = 0
let cacheStartController: AbortController | undefined
let cacheClear: Promise<void> | undefined
let cacheRetirement: Promise<void> = Promise.resolve()
interface CachePlaylistRecord { target: TargetRequest; analysis: HlsCachePlaylist; observed: number }
let playlistObservation = 0
const cachePlaylists = new Map<string, CachePlaylistRecord>()
const cachePlaylistAliases = new Map<string, string>()
const CACHE_PLAYLIST_RECORD_LIMIT = 64
/** URL-only 预取缓存必须与签发它的 grant 隔离，不能被未授权的播放列表复用。 */
let prefetchGrant: string | undefined
/** 播放列表原始地址 → 重定向后的最终地址，供 seek/起播预热定位会话。 */
const playlistRedirects = new Map<string, string>()
const MAX_PLAYLIST_ALIASES = 16
const PREWARM_PLAYLIST_MAX_BYTES = 4 * 1024 * 1024
const PREWARM_TIMEOUT_MS = 5000
let prewarmSeq = 0
let prewarmCurrent: { key: string; controller: AbortController; promise: Promise<boolean> } | undefined
export const __proxyTest = {
  cachedSegment: (url: string): boolean => prefetcher.get(url) !== undefined,
  grantTtlMs: LOCAL_NETWORK_GRANT_TTL_MS,
  grantLimit: MAX_LOCAL_NETWORK_GRANTS,
  resetPrefetch: (): void => {
    cancelPrewarm()
    clearPrefetchState()
  },
  state: (): unknown => ({
    prefetch: prefetcher.stats(),
    redirects: [...segmentRedirects.entries()],
    playlists: [...playlistRedirects.entries()],
    streams: [...sharedSegmentStreams.keys()],
    claims: sharedStreamClaims,
    waitingAdoptions: [...prefetchStreamTasks.values()].reduce((count, task) => count + task.readyWaiters.size, 0),
    grants: localNetworkGrants.size
  })
}
const segmentRedirects = new Map<string, string>()

function clearPrefetchState(): void {
  prefetcher.clear()
  segmentRedirects.clear()
  playlistRedirects.clear()
  sharedStreamClaims = 0
  for (const task of prefetchStreamTasks.values()) cancelPrefetchStreamTask(task)
  for (const [url, stream] of sharedSegmentStreams) {
    if (!claimedSharedStreams.has(stream)) stream.destroy()
    sharedSegmentStreams.delete(url)
  }
  prefetchGrant = undefined
}

function removeLocalNetworkGrant(token: string): void {
  const grant = localNetworkGrants.get(token)
  localNetworkGrants.delete(token)
  grant?.controller.abort(new Error('局域网授权已失效'))
  if (playbackCache?.target.localNetworkGrant === token) stopPlaybackCache(playbackCache.id)
  if (prefetchGrant === token) {
    cancelPrewarm()
    clearPrefetchState()
  }
}

function pruneLocalNetworkGrants(now = Date.now()): void {
  for (const [token, grant] of localNetworkGrants) {
    if (grant.expiresAt <= now) removeLocalNetworkGrant(token)
  }
}

function grantForUrl(token: string | undefined, value: string): LocalNetworkGrant | undefined {
  const now = Date.now()
  pruneLocalNetworkGrants(now)
  if (!token) return undefined
  const grant = localNetworkGrants.get(token)
  if (!grant) return undefined
  try {
    if (parseHttpUrl(value).origin !== grant.origin) return undefined
  } catch {
    return undefined
  }
  grant.expiresAt = now + LOCAL_NETWORK_GRANT_TTL_MS
  // 使用同一个 token 续期并触达 LRU；每个分片/播放列表改写都不创建新的 grant。
  localNetworkGrants.delete(token)
  localNetworkGrants.set(token, grant)
  return grant
}

function issueLocalNetworkGrant(value: string, origin: string | undefined): string | undefined {
  if (!origin) return undefined
  let canonicalOrigin: string
  try {
    canonicalOrigin = parseHttpUrl(origin).origin
    if (parseHttpUrl(value).origin !== canonicalOrigin) return undefined
  } catch {
    return undefined
  }
  pruneLocalNetworkGrants()
  for (const [token, grant] of localNetworkGrants) {
    if (grant.origin === canonicalOrigin) {
      grantForUrl(token, value)
      return token
    }
  }
  while (localNetworkGrants.size >= MAX_LOCAL_NETWORK_GRANTS) {
    const oldest = localNetworkGrants.keys().next().value as string | undefined
    if (oldest === undefined) break
    removeLocalNetworkGrant(oldest)
  }
  const token = randomBytes(16).toString('hex')
  localNetworkGrants.set(token, {
    origin: canonicalOrigin,
    expiresAt: Date.now() + LOCAL_NETWORK_GRANT_TTL_MS,
    controller: new AbortController()
  })
  return token
}

/** 源撤销 LAN 权限或变更 origin 时，立即撤销该 origin 的 token 和预取数据。 */
export function revokeLocalNetworkOrigin(origin: string): void {
  let canonicalOrigin: string
  try {
    canonicalOrigin = parseHttpUrl(origin).origin
  } catch {
    return
  }
  for (const [token, grant] of localNetworkGrants) {
    if (grant.origin === canonicalOrigin) removeLocalNetworkGrant(token)
  }
}

function retainGrant(ctx: ProxyRequestContext, url: string): ProxyRequestContext {
  return {
    referer: ctx.referer,
    userAgent: ctx.userAgent,
    provenance: ctx.provenance,
    adFilter: ctx.adFilter,
    localNetworkGrant: grantForUrl(ctx.localNetworkGrant, url) ? ctx.localNetworkGrant : undefined
  }
}

/** 每次改变 URL 都消耗当前上下文；离开 origin 后不能凭后续 URL 恢复 grant。 */
function retarget(target: TargetRequest, url: string): TargetRequest {
  return { url, ...retainGrant(target, url) }
}

function matchesPrefetchContext(target: TargetRequest): boolean {
  if (target.localNetworkGrant && !grantForUrl(target.localNetworkGrant, target.url)) return false
  if (prefetcher instanceof ContinuousSegmentPrefetcher) {
    return prefetcher.matchesContext(resolvePrefetchKey(target.url), target)
  }
  return prefetchGrant === target.localNetworkGrant
}

function resolvePrefetchKey(url: string): string {
  const seen = new Set<string>()
  let current = url
  for (let redirects = 0; redirects < MAX_REDIRECTS; redirects++) {
    if (seen.has(current)) return url
    seen.add(current)
    const original = segmentRedirects.get(current)
    if (!original) return current
    current = original
  }
  return current
}

function recordPrefetchAlias(task: PrefetchStreamTask, from: string, to: string, ctx: ProxyRequestContext): void {
  if (from === to || parseHttpUrl(from).origin !== parseHttpUrl(to).origin ||
      !matchesPrefetchContext({ ...ctx, url: from })) return
  while (segmentRedirects.size >= MAX_REDIRECT_ALIASES) {
    const oldest = segmentRedirects.keys().next().value as string | undefined
    if (oldest === undefined) break
    segmentRedirects.delete(oldest)
  }
  segmentRedirects.set(to, task.url)
}

/** 记住播放列表原始地址，seek/起播预热才能找到重定向后注册的会话。 */
function recordPlaylistRedirect(from: string, to: string): void {
  if (from === to) return
  while (playlistRedirects.size >= MAX_PLAYLIST_ALIASES) {
    const oldest = playlistRedirects.keys().next().value as string | undefined
    if (oldest === undefined) break
    playlistRedirects.delete(oldest)
  }
  playlistRedirects.set(from, to)
}

function fetchPrefetchSegment(
  url: string,
  ctx: ProxyRequestContext,
  signal?: AbortSignal,
  auxiliary?: PrefetchAuxiliaryKind,
  storage?: PrefetchStorage
): Promise<PrefetchResult | null> {
  const task: PrefetchStreamTask = {
    url,
    claimed: false,
    finished: false,
    cancelled: false,
    auxiliary: auxiliary !== undefined,
    storage,
    readyWaiters: new Set()
  }
  prefetchStreamTasks.set(url, task)
  const budget = new AbortController()
  const timer = setTimeout(() => budget.abort(Object.assign(new Error('预取总预算超时'), { code: 'ETIMEDOUT' })), PREFETCH_TOTAL_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, budget.signal]) : budget.signal
  const onAbort = (): void => cancelPrefetchStreamTask(task)
  combined.addEventListener('abort', onAbort, { once: true })
  if (combined.aborted) onAbort()
  return fetchPrefetchAttempt(url, ctx, 0, combined, 0, task)
    .finally(() => {
      clearTimeout(timer)
      combined.removeEventListener('abort', onAbort)
      finishPrefetchStreamTask(task)
    })
}

async function fetchPrefetchAttempt(
  url: string,
  ctx: ProxyRequestContext,
  attempt: number,
  signal: AbortSignal | undefined,
  redirects: number,
  task: PrefetchStreamTask
): Promise<PrefetchResult | null> {
  if (signal?.aborted) return null
  ctx = retainGrant(ctx, url)
  const grant = grantForUrl(ctx.localNetworkGrant, url)
  const upstreamSignal = grant ? AbortSignal.any([...(signal ? [signal] : []), grant.controller.signal]) : signal
  let response: http.IncomingMessage
  try {
    response = await requestPinned(url, {
      headers: {
        'User-Agent': ctx.userAgent || DEFAULT_UA,
        ...(ctx.referer ? { Referer: ctx.referer } : {}),
        Accept: '*/*',
        'Accept-Encoding': 'identity'
      },
      agent: parseHttpUrl(url).protocol === 'https:' ? sharedHttpsAgent : sharedHttpAgent,
      timeout: PREFETCH_TIMEOUT_MS,
      signal: upstreamSignal,
      localNetworkOrigin: grant?.origin
    })
  } catch (error) {
    if (!signal?.aborted && isRetryable(error as NodeJS.ErrnoException) && attempt < PREFETCH_RETRIES &&
      await retryDelay(150 * (attempt + 1), signal)) {
      return fetchPrefetchAttempt(url, ctx, attempt + 1, signal, redirects, task)
    }
    return null
  }

  const status = response.statusCode ?? 500
  if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
    await releasePrefetchResponse(response)
    if (redirects >= MAX_REDIRECTS || signal?.aborted) return null
    let next: string
    try {
      next = parseHttpUrl(response.headers.location, url).toString()
    } catch {
      // Location 可能不合法或指向非 HTTP 协议，不能从 response callback 向外抛错。
      return null
    }
    const nextContext = retainGrant(ctx, next)
    // Alias targets always resolve to the playlist's root segment key, never to another redirect hop.
    if (parseHttpUrl(url).origin === parseHttpUrl(next).origin) recordPrefetchAlias(task, url, next, ctx)
    return fetchPrefetchAttempt(next, nextContext, attempt, signal, redirects + 1, task)
  }
  if (status !== 200) {
    await releasePrefetchResponse(response)
    if (task.storage && (status >= 500 || status === 429) && attempt < PREFETCH_RETRIES &&
        await retryDelay(250 * 2 ** attempt, signal)) {
      return fetchPrefetchAttempt(url, ctx, attempt + 1, signal, redirects, task)
    }
    return null
  }

  task.contentType = response.headers['content-type'] as string | undefined
  const sharedStream = task.auxiliary ? undefined : new PassThrough({ highWaterMark: task.storage ? 64 * 1024 : PLAYLIST_MAX_BYTES })
  const shared = Boolean(sharedStream) && matchesPrefetchContext({ ...ctx, url }) &&
    registerSharedSegmentStream(task, sharedStream!)
  const cleanupStream = (): void => {
    if (sharedStream && sharedSegmentStreams.get(task.url) === sharedStream) sharedSegmentStreams.delete(task.url)
    if (task.stream === sharedStream) task.stream = undefined
  }
  try {
    if (task.storage) {
      return await collectDiskSegment(response, task.storage, upstreamSignal, async (chunk, received) => {
        if (!shared || !sharedStream || sharedStream.destroyed) return
        if (!task.claimed && received > DISK_SHARED_PREFIX_BYTES) {
          // 尚无播放器接管时只保留有限前缀；后续消费者等待完整文件，从磁盘读取。
          cleanupStream()
          sharedStream.destroy()
          return
        }
        if (!sharedStream.write(chunk) && task.claimed) await waitForDrain(sharedStream, upstreamSignal)
      }).then((result) => { sharedStream?.end(); return result })
    }
    let sharedSize = 0
    response.on('data', (chunk: Buffer) => {
      if (chunk.length > PLAYLIST_MAX_BYTES - sharedSize) {
        response.destroy(new BodyLimitError(PLAYLIST_MAX_BYTES))
        return
      }
      sharedSize += chunk.length
      if (shared && sharedStream && !response.destroyed && !sharedStream.destroyed) sharedStream.write(chunk)
    })
    const body = await collectUpstream(response, upstreamSignal, PLAYLIST_MAX_BYTES, PREFETCH_TOTAL_TIMEOUT_MS)
    sharedStream?.end()
    return { body, contentType: task.contentType }
  } catch (error) {
    cleanupStream()
    sharedStream?.destroy()
    await releasePrefetchResponse(response)
    if (error instanceof VideoCacheLimitedError) throw error
    // 流已经交给播放器后绝不在同一响应中重播；未接管的失败可以退避后重试。
    if (task.storage && !task.claimed && !signal?.aborted && !(error instanceof BodyLimitError) &&
        attempt < PREFETCH_RETRIES && await retryDelay(250 * 2 ** attempt, signal)) {
      return fetchPrefetchAttempt(url, ctx, attempt + 1, signal, redirects, task)
    }
    return null
  }
}

function releasePrefetchResponse(response: http.IncomingMessage): Promise<void> {
  if (response.closed) return Promise.resolve()
  return new Promise((resolve) => {
    response.once('close', resolve)
    response.destroy()
  })
}

function waitForDrain(stream: PassThrough | http.ServerResponse, signal?: AbortSignal): Promise<void> {
  if (stream.destroyed || signal?.aborted) return Promise.reject(new Error('流已取消'))
  return new Promise((resolve, reject) => {
    const done = (error?: Error): void => {
      stream.removeListener('drain', drained)
      stream.removeListener('close', closed)
      stream.removeListener('error', closed)
      signal?.removeEventListener('abort', closed)
      if (error) reject(error)
      else resolve()
    }
    const drained = (): void => done()
    const closed = (): void => done(new Error('流已取消'))
    stream.once('drain', drained)
    stream.once('close', closed)
    stream.once('error', closed)
    signal?.addEventListener('abort', closed, { once: true })
  })
}

async function collectDiskSegment(
  response: http.IncomingMessage,
  storage: PrefetchStorage,
  signal: AbortSignal | undefined,
  onChunk?: (chunk: Buffer, received: number) => Promise<void>
): Promise<PrefetchResult> {
  // 响应头已到达；后续由本函数按“读取进展”计时。socket 空闲计时若继续生效，
  // 会在磁盘配额/清理阻塞时把已收到的 body 直接 dump 掉，造成无谓重试。
  const request = (response as http.IncomingMessage & { req?: http.ClientRequest }).req
  request?.setTimeout(0)
  const declared = response.headers['content-length'] === undefined ? undefined : Number(response.headers['content-length'])
  if (declared !== undefined && declared > PREFETCH_SEGMENT_MAX_BYTES) throw new BodyLimitError(PREFETCH_SEGMENT_MAX_BYTES)
  const writer = await storage.disk.begin(storage.key, signal, declared, storage.epoch)
  let size = 0
  let idle: ReturnType<typeof setTimeout> | undefined
  const timeout = (): void => { response.destroy(Object.assign(new Error('预取读取无进展超时'), { code: 'ETIMEDOUT' })) }
  const progress = (): void => { clearTimeout(idle); idle = setTimeout(timeout, PREFETCH_TIMEOUT_MS) }
  const onAbort = (): void => { response.destroy(new Error('缓存下载已取消')) }
  signal?.addEventListener('abort', onAbort, { once: true })
  progress()
  try {
    if (signal?.aborted) throw new Error('缓存下载已取消')
    for await (const value of response) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
      size += chunk.length
      if (size > PREFETCH_SEGMENT_MAX_BYTES) throw new BodyLimitError(PREFETCH_SEGMENT_MAX_BYTES)
      progress()
      await writer.append(chunk)
      await onChunk?.(chunk, size)
    }
    const file = await writer.commit(response.headers['content-type'] as string | undefined)
    return { body: Buffer.alloc(0), contentType: file.contentType, file }
  } catch (error) {
    await writer.abort()
    throw error
  } finally {
    clearTimeout(idle)
    signal?.removeEventListener('abort', onAbort)
  }
}

function finishPrefetchStreamTask(task: PrefetchStreamTask): void {
  task.finished = true
  for (const waiter of [...task.readyWaiters]) waiter(null)
  task.readyWaiters.clear()
  if (prefetchStreamTasks.get(task.url) === task) prefetchStreamTasks.delete(task.url)
  if (!task.claimed && sharedSegmentStreams.get(task.url) === task.stream) sharedSegmentStreams.delete(task.url)
}

function cancelPrefetchStreamTask(task: PrefetchStreamTask): void {
  task.cancelled = true
  for (const waiter of [...task.readyWaiters]) waiter(null)
  task.readyWaiters.clear()
  if (sharedSegmentStreams.get(task.url) === task.stream) sharedSegmentStreams.delete(task.url)
  if (task.stream && !task.stream.destroyed) task.stream.destroy()
}

function registerSharedSegmentStream(task: PrefetchStreamTask, stream: PassThrough): boolean {
  if (task.cancelled || task.finished || prefetchStreamTasks.get(task.url) !== task) return false
  while (sharedSegmentStreams.size >= MAX_SHARED_STREAMS) {
    const oldestUrl = sharedSegmentStreams.keys().next().value as string | undefined
    if (oldestUrl === undefined) break
    const oldest = sharedSegmentStreams.get(oldestUrl)
    if (oldest && !claimedSharedStreams.has(oldest)) oldest.destroy()
    sharedSegmentStreams.delete(oldestUrl)
  }
  task.stream = stream
  sharedSegmentStreams.set(task.url, stream)
  for (const waiter of [...task.readyWaiters]) waiter(stream)
  return true
}


function claimSharedSegmentStream(task: PrefetchStreamTask, stream = task.stream): PassThrough | undefined {
  if (!stream || task.cancelled || task.claimed || task.stream !== stream || stream.destroyed ||
      prefetchStreamTasks.get(task.url) !== task) return undefined
  task.claimed = true
  sharedStreamClaims += 1
  claimedSharedStreams.add(stream)
  if (sharedSegmentStreams.get(task.url) === stream) sharedSegmentStreams.delete(task.url)
  return stream
}

type PrefetchAdoption =
  | { kind: 'stream'; stream: PassThrough }
  | { kind: 'result'; result: PrefetchResult | null }
  | { kind: 'timeout' }
  | { kind: 'aborted' }

function adoptPrefetchResult(
  inflight: Promise<PrefetchResult | null>,
  url: string,
  signal: AbortSignal,
  allowSharedStream: boolean
): Promise<PrefetchAdoption> {
  if (signal.aborted) return Promise.resolve({ kind: 'aborted' })
  const task = prefetchStreamTasks.get(url)
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: PrefetchAdoption): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      task?.readyWaiters.delete(onReady)
      resolve(value)
    }
    const onReady = (stream: PassThrough | null): void => {
      if (!allowSharedStream || !stream || !task) return
      const claimed = claimSharedSegmentStream(task, stream)
      if (claimed) finish({ kind: 'stream', stream: claimed })
    }
    const onAbort = (): void => finish({ kind: 'aborted' })
    const timer = setTimeout(() => {
      const ready = allowSharedStream && task ? claimSharedSegmentStream(task) : undefined
      finish(ready ? { kind: 'stream', stream: ready } : { kind: 'timeout' })
    }, PREFETCH_ADOPT_TIMEOUT_MS)
    task?.readyWaiters.add(onReady)
    signal.addEventListener('abort', onAbort, { once: true })
    onReady(task?.stream ?? null)
    void inflight.then(
      (result) => finish({ kind: 'result', result }),
      () => finish({ kind: 'result', result: null })
    )
  })
}

function retryDelay(delay: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const finish = (ready: boolean): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(ready)
    }
    const onAbort = (): void => finish(false)
    const timer = setTimeout(() => finish(true), delay)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function cacheRecordKey(target: TargetRequest): string {
  return JSON.stringify([target.url, target.provenance, target.referer, target.userAgent, target.localNetworkGrant, Boolean(target.adFilter)])
}

function cacheRecord(target: TargetRequest): CachePlaylistRecord | undefined {
  const key = cacheRecordKey(target)
  return cachePlaylists.get(cachePlaylistAliases.get(key) ?? key)
}

function mediaRecords(root: TargetRequest, depth = 0, seen = new Set<string>()): CachePlaylistRecord[] {
  if (depth > MAX_REDIRECTS) return []
  const record = cacheRecord(root)
  if (!record || !record.analysis.supported || seen.has(cacheRecordKey(record.target))) return []
  seen.add(cacheRecordKey(record.target))
  if (record.analysis.segments.length) return [record]
  return record.analysis.variants.flatMap((url) => mediaRecords(retarget(record.target, url), depth + 1, seen))
    .sort((first, second) => first.observed - second.observed)
}

function activateCacheRecord(binding: PlaybackCacheBinding, record: CachePlaylistRecord): void {
  if (!(prefetcher instanceof ContinuousSegmentPrefetcher) || playbackCache !== binding || cacheClear) return
  if (binding.mediaUrl === record.target.url && prefetcher.activeMediaUrl() === record.target.url) return
  if (prefetcher.start(binding.id, record.target.url, record.target, binding.position)) {
    binding.mediaUrl = record.target.url
    binding.error = undefined
  }
}

function cancelCacheStart(): void {
  cacheStartGeneration += 1
  cacheStartController?.abort()
  cacheStartController = undefined
}

export function configureVideoCache(options: { directory: string; enabled: boolean; maxBytes: number }): void {
  const next = {
    directory: options.directory,
    enabled: Boolean(options.enabled),
    maxBytes: Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? Math.floor(options.maxBytes) : DEFAULT_VIDEO_CACHE_BYTES
  }
  if (cacheConfig && cacheConfig.directory === next.directory && cacheConfig.enabled === next.enabled && cacheConfig.maxBytes === next.maxBytes) return
  cancelCacheStart()
  const writers = cacheDisk?.retireWriters()
  const binding = playbackCache
  const retirement = prefetcher instanceof ContinuousSegmentPrefetcher ? prefetcher.retire() : Promise.resolve()
  cacheRetirement = Promise.all([cacheRetirement, retirement, writers]).then(() => undefined)
  const ready = cacheRetirement
  clearPrefetchState()
  if (cacheConfig?.directory !== next.directory) { cacheDisk?.close(); cacheDisk = undefined }
  cacheConfig = next
  try {
    if (!cacheDisk) cacheDisk = new VideoCacheDisk(next.directory, { maxBytes: next.maxBytes })
    cacheDisk.maxBytes = next.maxBytes
    prefetcher = next.enabled
      ? new ContinuousSegmentPrefetcher(async (...args) => { await ready; return prefetchFetch(...args) }, cacheDisk, 2)
      : new SegmentPrefetcher(prefetchFetch)
    if (prefetcher instanceof ContinuousSegmentPrefetcher) {
      for (const record of cachePlaylists.values()) prefetcher.registerPlaylist(record.target.url, record.analysis, record.target)
      if (binding) {
        const records = mediaRecords(binding.target)
        const record = records.find((item) => item.target.url === binding.mediaUrl) ?? records.at(-1)
        if (record) activateCacheRecord(binding, record)
      }
    }
  } catch {
    prefetcher = new SegmentPrefetcher(prefetchFetch)
    if (binding) binding.error = '缓存目录不可用'
  }
}

/** 校验完整签发参数；仅有 token 路径或篡改后的 query 不能用于创建下载会话。 */
export async function startPlaybackCache(proxyUrl: string, position: number): Promise<string | null> {
  const targetUrl = ownProxyTarget(proxyUrl)
  if (!targetUrl || !Number.isFinite(position) || position < 0 || !cacheConfig?.enabled ||
      !(prefetcher instanceof ContinuousSegmentPrefetcher)) return null
  const parsed = new URL(proxyUrl)
  const grant = parsed.searchParams.get('lan') ?? undefined
  if (grant && !grantForUrl(grant, targetUrl)) return null
  cancelCacheStart()
  if (playbackCache) stopPlaybackCache(playbackCache.id)
  const generation = cacheStartGeneration
  const controller = new AbortController()
  cacheStartController = controller
  const binding: PlaybackCacheBinding = {
    id: randomBytes(24).toString('hex'), proxyUrl, position,
    target: {
      url: targetUrl,
      referer: parsed.searchParams.get('ref') ?? undefined,
      userAgent: parsed.searchParams.get('ua') ?? undefined,
      localNetworkGrant: grant,
      provenance: parsed.searchParams.get('pv') ?? undefined,
      adFilter: parsed.searchParams.get('ad') === '1'
    }
  }
  playbackCache = binding
  const current = (): boolean => generation === cacheStartGeneration && playbackCache === binding && !controller.signal.aborted
  try {
    if (cacheClear) await cacheClear
    if (!current()) return null
    let record = cacheRecord(binding.target)
    if (!record) {
      const text = await fetchOwnProxyText(proxyUrl, controller.signal)
      if (!current()) return null
      if (!text) binding.error = '缓存播放列表读取失败'
      record = cacheRecord(binding.target)
    }
    // 已观察到播放器实际选中的 variant 时优先采用；尚未选择则仅引导第一个普通 variant。
    for (let depth = 0; current() && record && depth <= MAX_REDIRECTS; depth++) {
      if (!record.analysis.supported) break
      const existing = mediaRecords(binding.target)
      if (existing.length) { activateCacheRecord(binding, existing.at(-1)!); break }
      const url = record.analysis.variants[0]
      if (!url) break
      const child = retarget(record.target, url)
      const next = cacheRecord(child)
      if (next) { record = next; continue }
      const childProxy = proxyUrlForContext(url, {
        referer: child.referer, userAgent: child.userAgent, adFilter: child.adFilter, provenance: child.provenance
      }, child.localNetworkGrant)
      const text = await fetchOwnProxyText(childProxy, controller.signal)
      if (!current()) return null
      if (!text) { binding.error = '缓存播放列表读取失败'; break }
      record = cacheRecord(child)
    }
    return current() ? binding.id : null
  } catch {
    if (current()) { binding.error = '缓存初始化失败'; return binding.id }
    return null
  } finally {
    if (cacheStartController === controller) cacheStartController = undefined
  }
}

export function updatePlaybackCache(sessionId: string, position: number, paused?: boolean): VideoCacheStatus {
  const binding = playbackCache
  if (!binding || binding.id !== sessionId || !Number.isFinite(position) || position < 0) return idleVideoCacheStatus()
  binding.position = position
  if (!cacheConfig?.enabled || cacheClear) return idleVideoCacheStatus()
  if (binding.target.localNetworkGrant && !grantForUrl(binding.target.localNetworkGrant, binding.target.url)) {
    stopPlaybackCache(sessionId)
    return idleVideoCacheStatus()
  }
  if (prefetcher instanceof ContinuousSegmentPrefetcher) {
    if (!prefetcher.activeMediaUrl()) {
      const record = mediaRecords(binding.target).at(-1)
      if (record) activateCacheRecord(binding, record)
    }
    const status = prefetcher.update(sessionId, position, paused)
    if (binding.error && status.state === 'idle') return { ...status, state: 'error', error: binding.error }
    return status
  }
  return binding.error ? { ...idleVideoCacheStatus(), state: 'error', error: binding.error } : idleVideoCacheStatus()
}

export function stopPlaybackCache(sessionId: string): void {
  if (playbackCache?.id !== sessionId) return
  cancelCacheStart()
  if (prefetcher instanceof ContinuousSegmentPrefetcher) prefetcher.stop(sessionId)
  playbackCache = undefined
}

export function getVideoCacheStats(): { bytes: number; quotaBytes?: number; active?: VideoCacheStatus } {
  const bytes = cacheDisk?.stats().bytes ?? 0
  const quotaBytes = cacheConfig?.maxBytes
  const active = playbackCache && prefetcher instanceof ContinuousSegmentPrefetcher
    ? prefetcher.status(playbackCache.id)
    : undefined
  return {
    bytes,
    ...(quotaBytes !== undefined ? { quotaBytes } : {}),
    ...(active && active.state !== 'idle' ? { active } : {})
  }
}

export function clearVideoCache(): Promise<void> {
  if (cacheClear) return cacheClear
  cancelCacheStart()
  const engine = prefetcher
  for (const task of prefetchStreamTasks.values()) cancelPrefetchStreamTask(task)
  const operation = engine instanceof ContinuousSegmentPrefetcher ? engine.clearFiles() : (engine.clear(), cacheDisk?.clear() ?? Promise.resolve())
  const promise = operation.finally(() => { if (cacheClear === promise) cacheClear = undefined })
  cacheClear = promise
  return promise
}

export function getProxyInfo(): ProxyInfo {
  if (!info) throw new Error('代理尚未启动')
  return info
}

export function stopProxy(): void {
  cancelPrewarm()
  cancelCacheStart()
  if (playbackCache) stopPlaybackCache(playbackCache.id)
  cacheDisk?.retireWriters()
  cachePlaylists.clear()
  cachePlaylistAliases.clear()
  for (const s of sockets) s.destroy()
  sockets.clear()
  sharedHttpAgent.destroy()
  sharedHttpsAgent.destroy()
  clearPrefetchState()
  for (const token of localNetworkGrants.keys()) removeLocalNetworkGrant(token)
  server?.close()
  server = null
  info = null
  starting = null
}

/**
 * 拖动进度条预热入口：把「秒」映射到已登记的分片并提前下载。
 * @param mediaUrl 播放列表地址（代理改写前的原始 m3u8 地址）
 */
export function warmSeek(mediaUrl: string, positionSeconds: number, ahead = 3): boolean {
  if (prefetchGrant && !grantForUrl(prefetchGrant, mediaUrl)) return false
  const playlistUrl = playlistRedirects.get(mediaUrl) ?? segmentRedirects.get(mediaUrl) ?? mediaUrl
  return prefetcher.warmForTime(playlistUrl, positionSeconds, ahead)
}

function cancelPrewarm(): void {
  prewarmSeq += 1
  const current = prewarmCurrent
  prewarmCurrent = undefined
  current?.controller.abort()
}

/** 只接受本代理实例签发的 URL，防止把预热入口变成任意地址请求器。 */
function ownProxyTarget(proxyUrl: string): string | undefined {
  let proxy: ProxyInfo
  try {
    proxy = getProxyInfo()
  } catch {
    return undefined
  }
  let parsed: URL
  try {
    parsed = new URL(proxyUrl)
  } catch {
    return undefined
  }
  if (parsed.origin !== proxy.base || parsed.pathname !== `/p/${proxy.token}` || parsed.hash ||
      !validProxySignature(parsed.searchParams)) return undefined
  const target = parsed.searchParams.get('url')
  if (!target) return undefined
  try {
    parseHttpUrl(target)
  } catch {
    return undefined
  }
  return target
}

function fetchOwnProxyText(proxyUrl: string, signal: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value?: string): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    const request = http.get(proxyUrl, { signal, agent: false, timeout: PREWARM_TIMEOUT_MS }, (response) => {
      if ((response.statusCode ?? 0) !== 200) {
        response.resume()
        finish()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        if (settled) return
        size += chunk.length
        if (size > PREWARM_PLAYLIST_MAX_BYTES) {
          request.destroy()
          finish()
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => finish(Buffer.concat(chunks).toString('utf-8')))
      response.on('error', () => finish())
    })
    timer = setTimeout(() => {
      request.destroy()
      finish()
    }, PREWARM_TIMEOUT_MS)
    request.on('timeout', () => {
      request.destroy()
      finish()
    })
    request.on('error', () => finish())
  })
}

function firstVariantProxyUrl(playlist: string): string | undefined {
  let afterStreamInf = false
  for (const raw of playlist.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF')) afterStreamInf = true
      continue
    }
    if (afterStreamInf && /^https?:\/\//i.test(line)) return line
    afterStreamInf = false
  }
  return undefined
}

/**
 * 起播前预热：在播放器创建时抢先拉取播放列表并预取起播位置附近的分片。
 * 只允许传入本代理签发的 proxy URL；上游鉴权、LAN grant、重定向仍走代理自身逻辑。
 */
export function prewarmPlayback(proxyUrl: string, positionSeconds: number): Promise<boolean> {
  const target = ownProxyTarget(proxyUrl)
  if (!target || !Number.isFinite(positionSeconds) || positionSeconds < 0) return Promise.resolve(false)
  const key = `${proxyUrl}\n${positionSeconds}`
  if (prewarmCurrent?.key === key) return prewarmCurrent.promise
  cancelPrewarm()
  const seq = prewarmSeq
  const controller = new AbortController()
  const promise = (async (): Promise<boolean> => {
    try {
      let text = await fetchOwnProxyText(proxyUrl, controller.signal)
      if (!text || !text.trimStart().startsWith('#EXTM3U')) return false
      let warmTarget = target
      if (/#EXT-X-STREAM-INF/i.test(text)) {
        const variant = firstVariantProxyUrl(text)
        if (!variant) return false
        const variantTarget = ownProxyTarget(variant)
        if (!variantTarget) return false
        text = await fetchOwnProxyText(variant, controller.signal)
        if (!text || !text.trimStart().startsWith('#EXTM3U')) return false
        warmTarget = variantTarget
      }
      if (controller.signal.aborted) return false
      return warmSeek(warmTarget, positionSeconds, 2)
    } catch {
      return false
    } finally {
      if (prewarmSeq === seq) prewarmCurrent = undefined
    }
  })()
  prewarmCurrent = { key, controller, promise }
  return promise
}

export async function startProxy(): Promise<ProxyInfo> {
  if (info) return info
  if (starting) return starting

  starting = (async (): Promise<ProxyInfo> => {
    const token = randomBytes(16).toString('hex')

    server = http.createServer((req, res) => {
      handleRequest(req, res, token).catch((err) => {
        if (!res.headersSent) res.writeHead(502, corsHeaders())
        res.end(String(err?.message ?? err))
      })
    })

    server.on('connection', (socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('代理端口获取失败')
    info = { base: `http://127.0.0.1:${address.port}`, token }
    return info
  })()

  try {
    return await starting
  } finally {
    starting = null
  }
}

/** 渲染进程/主进程通用：生成带参数的代理地址 */
export function buildProxyUrl(target: string, opts: ProxyUrlOptions = {}): string {
  getProxyInfo()
  const grant = issueLocalNetworkGrant(target, opts.localNetworkOrigin)
  return proxyUrlForContext(target, { ...opts, provenance: randomBytes(16).toString('hex') }, grant)
}

function proxySignature(params: URLSearchParams): string {
  const unsigned = new URLSearchParams(params)
  unsigned.delete('sig')
  unsigned.sort()
  return createHmac('sha256', proxySigningKey).update(unsigned.toString()).digest('hex')
}

function validProxySignature(params: URLSearchParams): boolean {
  const signature = params.get('sig')
  const provenance = params.get('pv')
  if (!signature || !/^[a-f0-9]{64}$/.test(signature) || !provenance || !/^[a-f0-9]{32}$/.test(provenance)) return false
  if ([...params.keys()].some((key) => params.getAll(key).length !== 1)) return false
  return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(proxySignature(params), 'hex'))
}

/** 播放列表子项只沿用现有 grant，绝不能通过内部改写重新签发权限。 */
function proxyUrlForContext(target: string, opts: ProxyUrlOptions, grant?: string): string {
  const { base, token } = getProxyInfo()
  const params = new URLSearchParams()
  params.set('url', target)
  if (opts.referer) params.set('ref', opts.referer)
  if (opts.userAgent) params.set('ua', opts.userAgent)
  if (opts.adFilter) params.set('ad', '1')
  if (opts.provenance) params.set('pv', opts.provenance)
  if (grantForUrl(grant, target)) params.set('lan', grant!)
  if (opts.provenance) params.set('sig', proxySignature(params))
  return `${base}/p/${token}?${params.toString()}`
}

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS, HEAD',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers':
      'Content-Length, Content-Range, Accept-Ranges, Content-Type',
    'Cache-Control': 'no-store'
  }
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  token: string
): Promise<void> {
  const url = new URL(req.url ?? '/', `http://127.0.0.1`)
  const prefix = `/p/${token}`
  if (!url.pathname.startsWith(prefix)) {
    res.writeHead(404, corsHeaders())
    res.end('Not found')
    return
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders())
    res.end()
    return
  }

  const target = url.searchParams.get('url')
  if (!target) {
    res.writeHead(400, corsHeaders())
    res.end('missing url')
    return
  }

  const referer = url.searchParams.get('ref') ?? undefined
  const userAgent = url.searchParams.get('ua') ?? undefined
  const adFilter = url.searchParams.get('ad') === '1'

  const lifetime = new AbortController()
  const onClose = (): void => lifetime.abort(new Error('客户端已断开'))
  const onFinish = (): void => {
    res.removeListener('close', onClose)
    clientCleanup()
  }
  const clientCleanup = (): void => {
    req.removeListener('aborted', onClose)
  }
  res.once('close', onClose)
  res.once('finish', onFinish)
  req.once('aborted', onClose)
  const localNetworkGrant = url.searchParams.get('lan') ?? undefined
  const provenance = validProxySignature(url.searchParams) ? url.searchParams.get('pv') ?? undefined : undefined
  const targetRequest = retarget({ url: target, referer, userAgent, localNetworkGrant, provenance, adFilter }, target)
  // Grant 在一次播放链内被丢弃后不能恢复；撤销同时取消整个正在服务的客户端请求。
  const grant = grantForUrl(targetRequest.localNetworkGrant, target)
  const signal = grant ? AbortSignal.any([lifetime.signal, grant.controller.signal]) : lifetime.signal
  const onRevoke = (): void => {
    lifetime.abort(new Error('局域网授权已失效'))
    finishProxyError(res, new Error('局域网授权已失效'))
  }
  const detachGrant = (): void => grant?.controller.signal.removeEventListener('abort', onRevoke)
  grant?.controller.signal.addEventListener('abort', onRevoke, { once: true })
  res.once('finish', detachGrant)
  res.once('close', detachGrant)
  try {
    await pipeTarget(targetRequest, req, res, { adFilter, signal })
  } catch (error) {
    finishProxyError(res, error)
  }
}

interface PipeOptions {
  adFilter: boolean
  redirects?: number
  attempt?: number
  signal: AbortSignal
  /** 本次请求最初指向的播放列表地址，用于记录重定向别名 */
  playlistOrigin?: string
  cacheRoot?: TargetRequest
  cacheSegment?: { url: string; engine: ContinuousSegmentPrefetcher; storage: PrefetchStorage }
}

function finishProxyError(res: http.ServerResponse, error: unknown): void {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(502, corsHeaders())
  res.end(error instanceof Error ? error.message : String(error))
}

async function pipeTarget(
  target: TargetRequest,
  clientReq: http.IncomingMessage,
  res: http.ServerResponse,
  opts: PipeOptions
): Promise<void> {
  const redirects = opts.redirects ?? 0
  const attempt = opts.attempt ?? 0
  // 客户端已断开（如换集/关页）：无需继续请求上游
  if (opts.signal.aborted || res.destroyed || res.writableEnded) return
  target = retarget(target, target.url)
  opts = { ...opts, playlistOrigin: opts.playlistOrigin ?? target.url, cacheRoot: opts.cacheRoot ?? target }
  let parsed: URL
  try {
    parsed = parseHttpUrl(target.url)
  } catch {
    res.writeHead(400, corsHeaders())
    res.end('无效地址：仅支持 http/https')
    return
  }
  const usePrefetch = matchesPrefetchContext(target)
  const requestedUrl = target.url
  const prefetchKey = usePrefetch ? resolvePrefetchKey(requestedUrl) : requestedUrl
  let cachedSegment = false
  // 只有同一 grant 的请求才能读缓存、共享预取或触发已有会话。
  if (usePrefetch && !(prefetcher.isKnownSegment(prefetchKey) &&
      (prefetcher.get(prefetchKey) || prefetcher.waitInflight(prefetchKey)))) {
    prefetcher.onPlayerRequest(prefetchKey)
  }

  // 预取缓存命中：VOD 分片直接内存返回（播放器几乎零等待）
  if (usePrefetch && prefetcher.isKnownSegment(prefetchKey)) {
    const hit = prefetcher.get(prefetchKey)
    if (hit) {
      sendCachedSegment(res, hit, clientReq.headers.range)
      prefetcher.hint(prefetchKey)
      return
    }
    const task = prefetchStreamTasks.get(prefetchKey)
    const sharedStream = !clientReq.headers.range && task ? claimSharedSegmentStream(task) : undefined
    if (sharedStream) {
      streamSharedSegment(sharedStream, clientReq, res, task?.contentType)
      prefetcher.hint(prefetchKey, false)
      return
    }
    const inflight = prefetcher.waitInflight(prefetchKey)
    if (inflight) {
      const adoption = await adoptPrefetchResult(inflight, prefetchKey, opts.signal, !clientReq.headers.range)
      if (opts.signal.aborted || res.destroyed || res.writableEnded || adoption.kind === 'aborted') return
      if (adoption.kind === 'stream' && matchesPrefetchContext(target)) {
        streamSharedSegment(adoption.stream, clientReq, res, task?.contentType)
        prefetcher.hint(prefetchKey, false)
        return
      }
      if (adoption.kind === 'result' && adoption.result && matchesPrefetchContext(target) &&
          (adoption.result.file || adoption.result.body.length > 0)) {
        sendCachedSegment(res, adoption.result, clientReq.headers.range)
        prefetcher.hint(prefetchKey, false)
        return
      }
      if (adoption.kind === 'timeout' && matchesPrefetchContext(target) &&
          prefetchStreamTasks.get(prefetchKey) === task && task && !task.claimed) {
        cancelPrefetchStreamTask(task)
        prefetcher.cancelInflight(prefetchKey)
      } else if (adoption.kind === 'result' || adoption.kind === 'timeout') {
        prefetcher.dropPending(prefetchKey)
      }
    } else {
      prefetcher.dropPending(prefetchKey)
    }
  }

  if (usePrefetch && prefetcher instanceof ContinuousSegmentPrefetcher && !opts.cacheSegment) {
    const storage = prefetcher.storageFor(prefetchKey)
    if (storage) {
      const engine = prefetcher
      opts = { ...opts, cacheSegment: { url: prefetchKey, engine, storage } }
      const finish = (): void => engine.externalFinished(prefetchKey, undefined, storage)
      res.once('finish', finish)
      res.once('close', finish)
    }
  }
  const headers: Record<string, string> = {
    'User-Agent': target.userAgent || DEFAULT_UA,
    Accept: '*/*',
    'Accept-Encoding': 'identity'
  }
  if (target.referer) headers.Referer = target.referer
  if (clientReq.headers.range) headers.Range = clientReq.headers.range

  const grant = grantForUrl(target.localNetworkGrant, target.url)
  const upstreamSignal = grant ? AbortSignal.any([opts.signal, grant.controller.signal]) : opts.signal
  let upRes: http.IncomingMessage
  try {
    upRes = await requestPinned(target.url, {
      headers,
      agent: parsed.protocol === 'https:' ? sharedHttpsAgent : sharedHttpAgent,
      timeout: UPSTREAM_IDLE_TIMEOUT_MS,
      signal: upstreamSignal,
      localNetworkOrigin: grant?.origin
    })
  } catch (error) {
    if (opts.signal.aborted || res.destroyed || res.writableEnded) return
    if (isRetryable(error as NodeJS.ErrnoException) && attempt < MAX_TRIES - 1 && !res.headersSent) {
      scheduleRetry(target, clientReq, res, opts, attempt)
      return
    }
    finishProxyError(res, error)
    return
  }
  if (opts.signal.aborted || res.destroyed || res.writableEnded) {
    upRes.destroy()
    return
  }
  const status = upRes.statusCode ?? 502
  if ([301, 302, 303, 307, 308].includes(status) && upRes.headers.location) {
    upRes.destroy()
    if (redirects >= MAX_REDIRECTS) {
      finishProxyError(res, new Error('重定向次数过多'))
      return
    }
    try {
      const next = parseHttpUrl(upRes.headers.location, target.url).toString()
      if (matchesPrefetchContext(target)) prefetcher.hint(target.url, false)
      await pipeTarget(retarget(target, next), clientReq, res, { ...opts, redirects: redirects + 1 })
    } catch (error) {
      finishProxyError(res, error)
    }
    return
  }

  if (status >= 500 || status === 429) {
    upRes.destroy()
    if (attempt < MAX_TRIES - 1) scheduleRetry(target, clientReq, res, opts, attempt)
    else finishProxyError(res, new Error(`上游 HTTP ${status}`))
    return
  }

  // Error pages at an .m3u8 URL are not playlists. Preserve authentication/expiry failures
  // before content sniffing so the player can refresh details and resolve a new address.
  if (status < 200 || status >= 300) {
    upRes.destroy()
    res.writeHead(status >= 400 ? status : 502, {
      ...corsHeaders(),
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    })
    res.end(`上游 HTTP ${status}，请刷新播放地址或切换线路`)
    return
  }

  const contentType = String(upRes.headers['content-type'] ?? '')
  const contentLength = Number(upRes.headers['content-length'] ?? 0)
  const looksPlaylist = /mpegurl|vnd\.apple/i.test(contentType) || /\.m3u8?$/i.test(parsed.pathname)
  try {
    if (looksPlaylist) {
      await collectAndRewrite(upRes, res, { target, opts })
      return
    }
    if (/text\/html|application\/xhtml/i.test(contentType)) {
      await collectAndFollowHtml(upRes, clientReq, res, { target, opts })
      return
    }
    // 未知文本（含 chunked）也可能是播放列表；收集器始终有实际字节硬上限。
    if (!/video\/|audio\/|application\/octet-stream/i.test(contentType) &&
      (contentLength > 0 || /text\/|json|xml|mpegurl/i.test(contentType))) {
      await collectAndMaybeRewrite(upRes, res, { target, opts })
      return
    }
  } catch (error) {
    upRes.destroy()
    if (opts.signal.aborted || res.destroyed || res.writableEnded) return
    if (!(error instanceof BodyLimitError) && isRetryable(error as NodeJS.ErrnoException) &&
      attempt < MAX_TRIES - 1 && !res.headersSent) {
      scheduleRetry(target, clientReq, res, opts, attempt)
    } else finishProxyError(res, error)
    return
  }

  // 视频/FLV 长连接仅保留空闲超时，不套用短的整体读取时限。
  const respHeaders: Record<string, string> = { ...corsHeaders() }
  for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const value = upRes.headers[key]
    if (value !== undefined) respHeaders[key] = String(value)
  }
  res.writeHead(status, respHeaders)
  const capture = opts.cacheSegment
  if (status === 200 && !clientReq.headers.range && capture && prefetcher === capture.engine &&
      capture.storage.epoch === capture.storage.disk.writeEpoch &&
      capture.engine.storageFor(capture.url)?.key === capture.storage.key) {
    capture.engine.hint(capture.url, false)
    await pipePlayerToDisk(upRes, res, capture, upstreamSignal)
    return
  }
  const cacheable = !(prefetcher instanceof ContinuousSegmentPrefetcher) && status === 200 && matchesPrefetchContext(target) && prefetcher.isKnownSegment(target.url)
  if (cacheable) {
    const chunks: Buffer[] = []
    let size = 0
    let oversized = false
    upRes.on('data', (chunk: Buffer) => {
      if (oversized) return
      if (chunk.length > PLAYLIST_MAX_BYTES - size) {
        oversized = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
      size += chunk.length
    })
    upRes.on('end', () => {
      if (!oversized && matchesPrefetchContext(target) && prefetcher.isKnownSegment(target.url)) {
        prefetcher.put(target.url, Buffer.concat(chunks, size), contentType.split(';')[0])
      }
    })
    prefetcher.hint(target.url, false)
  }
  upRes.on('error', () => res.destroy())
  upRes.on('aborted', () => res.destroy())
  upRes.pipe(res)
}

async function pipePlayerToDisk(
  response: http.IncomingMessage,
  res: http.ServerResponse,
  capture: NonNullable<PipeOptions['cacheSegment']>,
  signal: AbortSignal
): Promise<void> {
  let writer: VideoCacheWriter | undefined
  let cacheError: unknown
  /** 落盘串行链：writer.append 内部已按 serial 保序，这里只累积不 await，使出流不阻塞于写盘；末尾 await 全链保证最终一致。 */
  let appendChain: Promise<void> = Promise.resolve()
  let size = 0
  const declared = response.headers['content-length'] === undefined ? undefined : Number(response.headers['content-length'])
  try {
    if (declared !== undefined && declared > PREFETCH_SEGMENT_MAX_BYTES) throw new BodyLimitError(PREFETCH_SEGMENT_MAX_BYTES)
    writer = await capture.storage.disk.begin(capture.storage.key, signal, declared, capture.storage.epoch)
  } catch (error) { cacheError = error }
  try {
    for await (const value of response) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
      size += chunk.length
      if (writer) {
        if (size > PREFETCH_SEGMENT_MAX_BYTES) {
          cacheError = new BodyLimitError(PREFETCH_SEGMENT_MAX_BYTES)
          await writer.abort(); writer = undefined
        } else {
          // fire-and-forget：错误只计数并丢弃后续捕获，不回压已写出的播放流；
          // commit/abort 仍在 appendChain 之后执行，文件最终一致且顺序不变。
          const current = writer
          appendChain = appendChain.then(() => current.append(chunk)).catch(async (error: unknown) => {
            if (cacheError === undefined) cacheError = error
            await current.abort().catch(() => undefined)
            if (writer === current) writer = undefined
          })
        }
      }
      if (signal.aborted || res.destroyed) throw new Error('播放请求已取消')
      if (!res.write(chunk)) await waitForDrain(res, signal)
    }
    await appendChain
    if (writer && cacheError === undefined) {
      try { await writer.commit(response.headers['content-type'] as string | undefined) }
      catch (error) { cacheError = error; await writer.abort() }
      writer = undefined
    } else if (writer) {
      await writer.abort().catch(() => undefined)
      writer = undefined
    }
    res.end()
  } catch {
    await appendChain.catch(() => undefined)
    await writer?.abort()
    response.destroy()
    res.destroy()
  } finally {
    capture.engine.externalFinished(capture.url, cacheError, capture.storage)
  }
}

function isRetryable(err: NodeJS.ErrnoException): boolean {
  return Boolean(err.code && RETRYABLE_CODES.has(err.code))
}

/** 已创建的 PassThrough 可能已收到字节，直接 pipe 会先回放再跟随实时数据。 */
function streamSharedSegment(stream: PassThrough, _req: http.IncomingMessage, res: http.ServerResponse, contentType = 'video/mp2t'): void {
  if (res.destroyed || res.writableEnded) return
  if (stream.destroyed && !stream.readableEnded) {
    finishProxyError(res, new Error('预取响应已中止'))
    return
  }
  const detach = (): void => {
    stream.unpipe(res)
    stream.removeListener('error', onFailure)
    stream.removeListener('close', onStreamClose)
    stream.removeListener('end', onEnd)
  }
  const onFailure = (): void => {
    detach()
    if (!res.destroyed && !res.writableEnded) res.destroy()
  }
  const onStreamClose = (): void => {
    if (!stream.readableEnded) onFailure()
  }
  const onEnd = (): void => {
    detach()
    if (!res.destroyed && !res.writableEnded) res.end()
  }
  res.once('close', () => { detach(); stream.resume() })
  stream.once('error', onFailure)
  stream.once('close', onStreamClose)
  stream.once('end', onEnd)
  res.writeHead(200, {
    ...corsHeaders(),
    'Content-Type': contentType
  })
  if (stream.readableEnded) onEnd()
  else stream.pipe(res)
}

function sendCachedSegment(res: http.ServerResponse, result: PrefetchResult, rangeHeader?: string): void {
  if (!result.file) { sendBuffered(res, result, rangeHeader); return }
  if (res.destroyed || res.writableEnded || !cacheDisk) return
  const file = result.file
  const range = parseRangeHeader(rangeHeader, file.size)
  if (rangeHeader && !range) {
    res.writeHead(416, { ...corsHeaders(), 'Content-Range': `bytes */${file.size}` })
    res.end()
    return
  }
  const stream = cacheDisk.open(file, range ?? undefined)
  res.writeHead(range ? 206 : 200, {
    ...corsHeaders(),
    'Content-Type': file.contentType || result.contentType || 'application/octet-stream',
    'Content-Length': String(range ? range.end - range.start + 1 : file.size),
    'Accept-Ranges': 'bytes',
    ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${file.size}` } : {})
  })
  stream.once('error', () => res.destroy())
  res.once('close', () => stream.destroy())
  stream.pipe(res)
}

/** 内存分片直接发给客户端（支持 Range 切片） */
function sendBuffered(
  res: http.ServerResponse,
  buffered: { body: Buffer; contentType?: string },
  rangeHeader: string | undefined
): void {
  if (res.destroyed || res.writableEnded) return
  const range = parseRangeHeader(rangeHeader, buffered.body.length)
  const body = range ? buffered.body.subarray(range.start, range.end + 1) : buffered.body
  const headers: Record<string, string> = { ...corsHeaders() }
  if (buffered.contentType) headers['Content-Type'] = buffered.contentType
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${buffered.body.length}`
    headers['Accept-Ranges'] = 'bytes'
  }
  headers['Content-Length'] = String(body.length)
  res.writeHead(range ? 206 : 200, headers)
  res.end(body)
}

/** 延迟重试共享真实客户端的 signal、Range 和递增的 attempt。 */
function scheduleRetry(
  target: TargetRequest,
  clientReq: http.IncomingMessage,
  res: http.ServerResponse,
  opts: PipeOptions,
  attempt: number
): void {
  if (attempt >= MAX_TRIES - 1 || opts.signal.aborted || res.destroyed || res.writableEnded) return
  void retryDelay(250 * (attempt + 1), opts.signal).then(async (ready) => {
    if (!ready || res.headersSent || res.destroyed || res.writableEnded) return
    await pipeTarget(target, clientReq, res, { ...opts, attempt: attempt + 1 })
  }).catch((error) => finishProxyError(res, error))
}

/** 所有文本/预取收集统一逐字节限额，取消和超时会直接销毁上游。 */
async function collectUpstream(
  upRes: http.IncomingMessage,
  signal?: AbortSignal,
  maxBytes = PLAYLIST_MAX_BYTES,
  totalTimeoutMs = COLLECT_TOTAL_TIMEOUT_MS
): Promise<Buffer> {
  try {
    const response = new Response(nodeBodyStream(upRes), {
      headers: upRes.headers['content-length'] ? { 'Content-Length': String(upRes.headers['content-length']) } : {}
    })
    return Buffer.from(await readBoundedBytes(response, {
      signal,
      maxBytes,
      idleTimeoutMs: UPSTREAM_IDLE_TIMEOUT_MS,
      totalTimeoutMs
    }))
  } catch (error) {
    upRes.destroy()
    throw error
  }
}

function sendPlaylist(raw: string, res: http.ServerResponse, ctx: { target: TargetRequest; opts: PipeOptions }): void {
  if (ctx.opts.signal.aborted || res.destroyed || res.writableEnded) return
  if (!/^#EXTM3U[ \t]*(?:\r?\n|$)/.test(raw.replace(/^\uFEFF/, '').trimStart())) {
    throw new Error('上游未返回有效的 HLS 播放列表，播放地址可能已过期，请刷新地址或切换线路')
  }
  const segments: string[] = []
  const durations: number[] = []
  const auxiliary: PrefetchAuxiliary[] = []
  const seenAux = new Set<string>()
  const body = rewritePlaylist(raw, {
    playlistUrl: ctx.target.url,
    adFilter: ctx.opts.adFilter,
    onSegment: (absolute, duration) => {
      segments.push(absolute)
      durations.push(duration)
    },
    onTagUri: (absolute, kind) => {
      if (kind !== 'key' && kind !== 'map') return
      const key = `${kind}:${absolute}`
      if (seenAux.has(key)) return
      seenAux.add(key)
      auxiliary.push({ url: absolute, kind })
    },
    rewrite: (absolute) => proxyUrlForContext(absolute, {
      referer: ctx.target.referer,
      userAgent: ctx.target.userAgent,
      adFilter: ctx.opts.adFilter,
      provenance: ctx.target.provenance
    }, ctx.target.localNetworkGrant)
  })
  const analysis = analyzeCachePlaylist(raw, ctx.target.url, ctx.opts.adFilter)
  if (ctx.target.provenance) {
    const target = { ...ctx.target, adFilter: ctx.opts.adFilter }
    const key = cacheRecordKey(target)
    const record = { target, analysis, observed: ++playlistObservation }
    cachePlaylists.delete(key)
    cachePlaylists.set(key, record)
    if (ctx.opts.cacheRoot) cachePlaylistAliases.set(cacheRecordKey(ctx.opts.cacheRoot), key)
    while (cachePlaylists.size > CACHE_PLAYLIST_RECORD_LIMIT) cachePlaylists.delete(cachePlaylists.keys().next().value!)
    while (cachePlaylistAliases.size > CACHE_PLAYLIST_RECORD_LIMIT) cachePlaylistAliases.delete(cachePlaylistAliases.keys().next().value!)
    if (prefetcher instanceof ContinuousSegmentPrefetcher) {
      prefetcher.registerPlaylist(ctx.target.url, analysis, target)
      if (playbackCache) {
        const records = mediaRecords(playbackCache.target)
        if (records.includes(record)) activateCacheRecord(playbackCache, record)
        else if (playbackCache.mediaUrl === ctx.target.url || cacheRecord(playbackCache.target) === record) {
          prefetcher.stop(playbackCache.id)
          playbackCache.mediaUrl = undefined
        }
      }
    }
  }
  const isVod = /#EXT-X-ENDLIST|#EXT-X-PLAYLIST-TYPE:\s*VOD/i.test(raw)
  if (!(prefetcher instanceof ContinuousSegmentPrefetcher) && isVod && !/#EXT-X-BYTERANGE|BYTERANGE\s*=/i.test(raw) && segments.length > 0) {
    const prefetchContext = retainGrant(ctx.target, ctx.target.url)
    if (prefetchGrant !== prefetchContext.localNetworkGrant) clearPrefetchState()
    prefetchGrant = prefetchContext.localNetworkGrant
    prefetcher.register(ctx.target.url, segments, true, prefetchContext, durations, auxiliary)
  }
  // 切换 grant 会清空预取状态；别名必须在清空之后记录，否则刚建立的映射会丢。
  recordPlaylistRedirect(ctx.opts.playlistOrigin ?? ctx.target.url, ctx.target.url)
  res.writeHead(200, {
    ...corsHeaders(),
    'Content-Type': 'application/vnd.apple.mpegurl',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

async function collectAndRewrite(
  upRes: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: { target: TargetRequest; opts: PipeOptions }
): Promise<void> {
  const body = await collectUpstream(upRes, ctx.opts.signal)
  sendPlaylist(body.toString('utf-8'), res, ctx)
}

/** 嗅探文本也有硬上限，不能信任小的/缺失的 Content-Length。 */
async function collectAndMaybeRewrite(
  upRes: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: { target: TargetRequest; opts: PipeOptions }
): Promise<void> {
  const body = await collectUpstream(upRes, ctx.opts.signal)
  if (ctx.opts.signal.aborted || res.destroyed || res.writableEnded) return
  if (isM3U8Body(body)) {
    sendPlaylist(body.toString('utf-8'), res, ctx)
    return
  }
  res.writeHead(upRes.statusCode ?? 200, {
    ...corsHeaders(),
    ...(upRes.headers['content-type'] ? { 'Content-Type': String(upRes.headers['content-type']) } : {}),
    'Content-Length': body.length
  })
  res.end(body)
}

/** HTML 跟随保留真实客户端、Range、取消信号及 retry budget。 */
async function collectAndFollowHtml(
  upRes: http.IncomingMessage,
  clientReq: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: { target: TargetRequest; opts: PipeOptions }
): Promise<void> {
  const body = await collectUpstream(upRes, ctx.opts.signal)
  if (ctx.opts.signal.aborted || res.destroyed || res.writableEnded) return
  const m3u8 = extractM3U8FromHtml(body.toString('utf-8'), ctx.target.url)
  if (m3u8) {
    const redirects = ctx.opts.redirects ?? 0
    if (redirects >= MAX_REDIRECTS) throw new Error('重定向次数过多')
    const next = parseHttpUrl(m3u8).toString()
    await pipeTarget(retarget(ctx.target, next), clientReq, res, { ...ctx.opts, redirects: redirects + 1 })
    return
  }
  res.writeHead(upRes.statusCode ?? 200, {
    ...corsHeaders(),
    ...(upRes.headers['content-type'] ? { 'Content-Type': String(upRes.headers['content-type']) } : {}),
    'Content-Length': body.length
  })
  res.end(body)
}
