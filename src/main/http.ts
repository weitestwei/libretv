import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import type { SourceHeaders } from '@shared/types'

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const DEFAULT_BODY_MAX_BYTES = 16 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 10000
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const responseNetworkOrigins = new WeakMap<Response, string>()

// 桌面主进程共享 keep-alive 连接池：元数据请求与视频代理共用同一池，避免两套池把连接数翻倍。
// Agent 只按 host:port 复用 socket，不保存证书/Host 状态；每请求仍钉已校验 IP 并保留原 Host/SNI/校验。
export const sharedHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30000 })
export const sharedHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30000 })

/** 只有整个请求链仍在授权 origin 中时返回；供持久化列表来源使用。 */
export function responseLocalNetworkOrigin(response: Response): string | undefined {
  return responseNetworkOrigins.get(response)
}

export interface BodyReadOptions {
  signal?: AbortSignal | null
  maxBytes?: number
  idleTimeoutMs?: number
  totalTimeoutMs?: number
}

export interface FetchOptions extends RequestInit {
  /** 总时限覆盖 DNS、响应头和整个响应体。 */
  timeoutMs?: number
  idleTimeoutMs?: number
  maxBytes?: number
  /** 用户明确授权的源 origin；只放行该 origin 的 RFC1918 / ULA 地址。 */
  localNetworkOrigin?: string
}

export class BodyLimitError extends Error {
  constructor(maxBytes: number) {
    super(`响应体超过 ${maxBytes} 字节限制`)
    this.name = 'BodyLimitError'
  }
}

export class BodyTimeoutError extends Error {
  constructor(message = '响应体读取超时') {
    super(message)
    this.name = 'BodyTimeoutError'
  }
}

export class NetworkPolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NetworkPolicyError'
  }
}

const blockedV4 = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]
] as const) blockedV4.addSubnet(address, prefix, 'ipv4')

// 只接受全球单播 IPv6，排除可嵌入 IPv4 / 私网目的地址的过渡机制及保留段。
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const blockedV6 = new BlockList()
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]
] as const) blockedV6.addSubnet(address, prefix, 'ipv6')

const localV4 = new BlockList()
for (const [address, prefix] of [
  ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]
] as const) localV4.addSubnet(address, prefix, 'ipv4')
const localV6 = new BlockList()
localV6.addSubnet('fc00::', 7, 'ipv6')

export function parseHttpUrl(value: string, base?: string): URL {
  if (typeof value !== 'string' || value.length > 8192) throw new NetworkPolicyError('URL 无效或超过 8192 字符限制')
  const parsed = new URL(value, base)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new NetworkPolicyError('仅支持 http/https 地址')
  }
  if (parsed.username || parsed.password) throw new NetworkPolicyError('不允许 URL 内嵌凭据')
  return parsed
}

export function isPublicAddress(address: string, family: number): boolean {
  if (isIP(address) !== family) return false
  if (family === 4) return !blockedV4.check(address, 'ipv4')
  return family === 6 && globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6')
}

function isLocalNetworkAddress(address: string, family: number): boolean {
  if (isIP(address) !== family) return false
  return family === 4 ? localV4.check(address, 'ipv4') : family === 6 && localV6.check(address, 'ipv6')
}

/** 授权绑定配置中的 origin；不接受播放列表中的权限声明。 */
export function sourceLocalNetworkOrigin(source: {
  allowLocalNetwork?: boolean
  api?: string
  url?: string
}): string | undefined {
  if (source.allowLocalNetwork !== true) return undefined
  try { return parseHttpUrl(source.api ?? source.url ?? '').origin } catch { return undefined }
}

function matchesLocalNetworkOrigin(target: URL, allowed?: string): boolean {
  if (!allowed) return false
  try { return target.origin === parseHttpUrl(allowed).origin } catch { return false }
}

function abortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  const error = new Error(typeof signal.reason === 'string' ? signal.reason : '请求已取消')
  error.name = 'AbortError'
  return error
}

// DNS 短缓存：只缓存「全部地址均通过公网策略」的结果，30 秒 TTL、最多 256 条（超限删最旧）。
// 命中缓存后仍走与新鲜解析完全相同的地址校验（见 requestPinned），不得跳过；失败结果从不入缓存。
// LAN 授权上下文不读不写此缓存：该路径每次新鲜解析并复检，避免私网答案被复用、放大 rebinding 窗口。
const DNS_CACHE_TTL_MS = 30000
const DNS_CACHE_MAX_ENTRIES = 256
const dnsCache = new Map<string, { addresses: Array<{ address: string; family: number }>; expiresAt: number }>()

function readDnsCache(hostname: string): Array<{ address: string; family: number }> | undefined {
  const entry = dnsCache.get(hostname)
  if (!entry) return undefined
  if (entry.expiresAt <= Date.now()) {
    dnsCache.delete(hostname)
    return undefined
  }
  // 返回副本：调用方不得原地修改缓存中的地址列表。
  return entry.addresses.map((answer) => ({ ...answer }))
}

/** 仅供测试清理跨用例残留的模块级 DNS 缓存；生产代码不得调用。 */
export function clearDnsCacheForTests(): void {
  dnsCache.clear()
}

function writeDnsCache(hostname: string, addresses: Array<{ address: string; family: number }>): void {
  dnsCache.delete(hostname)
  dnsCache.set(hostname, {
    addresses: addresses.map((answer) => ({ ...answer })),
    expiresAt: Date.now() + DNS_CACHE_TTL_MS
  })
  while (dnsCache.size > DNS_CACHE_MAX_ENTRIES) {
    const oldest = dnsCache.keys().next().value as string | undefined
    if (oldest === undefined) break
    dnsCache.delete(oldest)
  }
}

function throwIfAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw abortReason(signal)
}

function withSignal<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(abortReason(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

interface PinnedRequestOptions {
  method?: string
  headers?: http.OutgoingHttpHeaders
  agent?: http.Agent | https.Agent
  timeout?: number
  signal?: AbortSignal | null
  body?: Buffer
  localNetworkOrigin?: string
}

/**
 * 全部 DNS answers 必须通过策略，随后 lookup 只返回已验证地址。
 * LAN 例外仅接受明确授权的同 origin RFC1918 / ULA；不放行回环或链路本地。
 * 原 hostname 保留给 Host / SNI / 默认 TLS 证书校验，调用方不能覆盖 lookup。
 */
export async function requestPinned(
  value: string,
  options: PinnedRequestOptions = {}
): Promise<http.IncomingMessage> {
  const parsed = parseHttpUrl(value)
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  throwIfAborted(options.signal)
  const allowLocalNetwork = matchesLocalNetworkOrigin(parsed, options.localNetworkOrigin)
  const literalFamily = isIP(hostname)
  let addresses: Array<{ address: string; family: number }>
  if (literalFamily) {
    addresses = [{ address: hostname, family: literalFamily }]
  } else if (allowLocalNetwork) {
    // LAN 授权路径不读不写 DNS 缓存：每次新鲜解析，紧接着按同一策略复检全部答案。
    addresses = await withSignal(lookup(hostname, { all: true, verbatim: true }), options.signal)
  } else {
    // 缓存命中同样经 withSignal 等待，保证 abort 在「解析」阶段即保留调用方 reason 而非落到建连的原生 AbortError。
    addresses = await withSignal(
      (async (): Promise<Array<{ address: string; family: number }>> =>
        readDnsCache(hostname) ?? lookup(hostname, { all: true, verbatim: true }))(),
      options.signal)
    // 在校验之前先丢弃被取消的解析（withSignal 已在中止时 reject）；随后仅当全部答案通过
    // 公网策略时才回写缓存。共享 Promise 的竞态下拒绝覆盖已被并发请求写回的新鲜条目。
    throwIfAborted(options.signal)
    if (addresses.length > 0 && addresses.every(({ address, family }) => isPublicAddress(address, family))) {
      if (!dnsCache.has(hostname)) writeDnsCache(hostname, addresses)
    }
  }
  if (addresses.length === 0 || addresses.some(({ address, family }) =>
    !isPublicAddress(address, family) && !(allowLocalNetwork && isLocalNetworkAddress(address, family)))) {
    throw new NetworkPolicyError('目标地址未获授权，或包含回环、链路本地、保留地址；局域网源请在源编辑中明确授权')
  }
  throwIfAborted(options.signal)
  const selected = addresses[0]
  const pinnedLookup: NonNullable<http.RequestOptions['lookup']> = (_name, lookupOptions, callback) => {
    if (lookupOptions?.all) callback(null, [{ address: selected.address, family: selected.family }])
    else callback(null, selected.address, selected.family)
  }

  return new Promise((resolve, reject) => {
    const request = (parsed.protocol === 'https:' ? https : http).request({
      protocol: parsed.protocol,
      hostname,
      port: parsed.port || undefined,
      path: parsed.pathname + parsed.search,
      method: options.method ?? 'GET',
      headers: { ...options.headers, host: parsed.host },
      // LAN 授权连接不进入共享 keep-alive 池，避免撤销授权或 DNS 改变后复用旧私网 socket。
      // 非 LAN 请求默认按协议使用共享 keep-alive Agent；调用方显式传入的 agent（含 false）优先。
      agent: allowLocalNetwork ? false : options.agent ?? (parsed.protocol === 'https:' ? sharedHttpsAgent : sharedHttpAgent),
      lookup: pinnedLookup,
      family: selected.family,
      timeout: options.timeout,
      signal: options.signal ?? undefined
    }, (response) => {
      // redirect/error body 可能在 reader 接管前被销毁，始终保留 error listener。
      response.on('error', () => undefined)
      const onAbort = (): void => { response.destroy(abortReason(options.signal!)) }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      response.once('close', () => options.signal?.removeEventListener('abort', onAbort))
      if (options.signal?.aborted) onAbort()
      resolve(response)
    })
    request.on('timeout', () => {
      const error = new BodyTimeoutError('上游空闲超时') as NodeJS.ErrnoException
      error.code = 'ETIMEDOUT'
      request.destroy(error)
    })
    request.on('error', reject)
    request.end(options.body)
  })
}

function positiveTimeout(value: number): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError('超时必须是有限非负数')
  return Math.max(1, value)
}

function byteLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('maxBytes 必须是有限非负整数')
  return value
}

function createReadScope(options: BodyReadOptions): {
  signal: AbortSignal
  abort: (reason: Error) => void
  progress: () => void
  dispose: () => void
} {
  const totalMs = positiveTimeout(options.totalTimeoutMs ?? DEFAULT_TIMEOUT_MS)
  const idleMs = positiveTimeout(options.idleTimeoutMs ?? DEFAULT_TIMEOUT_MS)
  const controller = new AbortController()
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const abort = (reason: Error): void => {
    if (!controller.signal.aborted) controller.abort(reason)
  }
  const onCallerAbort = (): void => abort(abortReason(options.signal!))
  const progress = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => abort(new BodyTimeoutError('响应体空闲超时')), idleMs)
  }
  const totalTimer = setTimeout(() => abort(new BodyTimeoutError('请求总时限超时')), totalMs)
  options.signal?.addEventListener('abort', onCallerAbort, { once: true })
  if (options.signal?.aborted) onCallerAbort()
  progress()
  return {
    signal: controller.signal,
    abort,
    progress,
    dispose: () => {
      clearTimeout(totalTimer)
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      options.signal?.removeEventListener('abort', onCallerAbort)
    }
  }
}

/** 流式读取；Content-Length 只用于提前拒绝，实际解码后的每个字节仍会计数。 */
export async function readBoundedBytes(response: Response, options: BodyReadOptions = {}): Promise<Uint8Array> {
  const maxBytes = byteLimit(options.maxBytes ?? DEFAULT_BODY_MAX_BYTES)
  const scope = createReadScope(options)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const onAbort = (): void => { void reader?.cancel(abortReason(scope.signal)).catch(() => undefined) }
  try {
    reader = response.body?.getReader()
    scope.signal.addEventListener('abort', onAbort, { once: true })
    throwIfAborted(scope.signal)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > maxBytes) throw new BodyLimitError(maxBytes)
    if (!reader) return new Uint8Array()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { value, done } = await withSignal(reader.read(), scope.signal)
      throwIfAborted(scope.signal)
      if (done) break
      if (value.byteLength > maxBytes - size) throw new BodyLimitError(maxBytes)
      if (value.byteLength > 0) {
        chunks.push(value)
        size += value.byteLength
        scope.progress()
      }
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  } catch (error) {
    scope.abort(error instanceof Error ? error : new Error(String(error)))
    onAbort()
    throw abortReason(scope.signal)
  } finally {
    scope.signal.removeEventListener('abort', onAbort)
    scope.dispose()
    // cancel() 可能尚未完成，不能为释放锁而继续等一个已超时的上游。
    try { reader?.releaseLock() } catch { /* pending read 已由 cancel 处理 */ }
  }
}

export async function readBoundedText(response: Response, options: BodyReadOptions = {}): Promise<string> {
  return new TextDecoder().decode(await readBoundedBytes(response, options))
}

export async function readBoundedJson<T = unknown>(response: Response, options: BodyReadOptions = {}): Promise<T> {
  return JSON.parse(await readBoundedText(response, options)) as T
}

/** Node 流转 Web 流；取消先卸载 data 监听，避免 destroy 与 enqueue 竞态。 */
export function nodeBodyStream(source: Readable): ReadableStream<Uint8Array> {
  let settled = false
  let cleanup = (): void => undefined
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        if (error) controller.error(error)
        else controller.close()
      }
      const onData = (chunk: Buffer): void => {
        if (settled) return
        controller.enqueue(chunk)
        if ((controller.desiredSize ?? 0) <= 0) source.pause()
      }
      const onEnd = (): void => finish()
      const onError = (error: Error): void => finish(error)
      const onClose = (): void => {
        if (!settled) {
          const error = new Error('上游响应提前结束') as NodeJS.ErrnoException
          error.code = 'ERR_STREAM_PREMATURE_CLOSE'
          finish(error)
        }
      }
      cleanup = () => {
        source.removeListener('data', onData)
        source.removeListener('end', onEnd)
        source.removeListener('error', onError)
        source.removeListener('close', onClose)
      }
      source.pause()
      source.on('data', onData)
      source.once('end', onEnd)
      source.once('error', onError)
      source.once('close', onClose)
      if (source.readableEnded) finish()
      else if (source.destroyed) onClose()
    },
    pull() { if (!settled) source.resume() },
    cancel() {
      settled = true
      cleanup()
      source.destroy()
    }
  })
}

function decodedBody(response: http.IncomingMessage): Readable {
  const encoding = String(response.headers['content-encoding'] ?? '').trim().toLowerCase()
  if (!encoding || encoding === 'identity') return response
  const decoder = encoding === 'gzip' ? createGunzip()
    : encoding === 'deflate' ? createInflate()
      : encoding === 'br' ? createBrotliDecompress() : undefined
  if (!decoder) throw new Error(`不支持的 Content-Encoding: ${encoding}`)
  response.on('error', (error) => decoder.destroy(error))
  decoder.once('close', () => response.destroy())
  return response.pipe(decoder)
}

async function requestBody(body: BodyInit | null | undefined, headers: Headers): Promise<Buffer | undefined> {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string') {
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8')
    return Buffer.from(body)
  }
  if (body instanceof URLSearchParams) {
    if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8')
    return Buffer.from(body.toString())
  }
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  if (body instanceof Blob) {
    if (body.type && !headers.has('content-type')) headers.set('content-type', body.type)
    return Buffer.from(await body.arrayBuffer())
  }
  throw new Error('此 pinned 请求接口不支持流式或 FormData 请求体')
}

/**
 * 返回流式 Response，但总/空闲时限与字节上限持续到 body 结束或取消。
 * redirect 手动逐跳重新验证、固定 DNS 地址，绝不交给 fetch 自动跟随。
 */
export async function fetchWithTimeout(
  value: string,
  options: FetchOptions = {},
  defaultTimeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
  const maxBytes = byteLimit(options.maxBytes ?? DEFAULT_BODY_MAX_BYTES)
  const scope = createReadScope({
    signal: options.signal,
    totalTimeoutMs: timeoutMs,
    idleTimeoutMs: options.idleTimeoutMs ?? timeoutMs
  })
  let upstream: http.IncomingMessage | undefined
  try {
    let current = parseHttpUrl(value)
    let localNetworkOrigin = matchesLocalNetworkOrigin(current, options.localNetworkOrigin)
      ? current.origin : undefined
    let method = (options.method ?? 'GET').toUpperCase()
    const headers = new Headers(options.headers)
    if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'identity')
    let body = await withSignal(requestBody(options.body, headers), scope.signal)
    let redirects = 0
    for (;;) {
      throwIfAborted(scope.signal)
      upstream = await requestPinned(current.toString(), {
        method, headers: Object.fromEntries(headers), body, signal: scope.signal, localNetworkOrigin
      })
      scope.progress()
      const status = upstream.statusCode ?? 502
      const location = upstream.headers.location
      if (!REDIRECT_STATUSES.has(status) || !location || options.redirect === 'manual') break
      upstream.destroy()
      if (options.redirect === 'error') throw new NetworkPolicyError('不允许重定向')
      if (redirects++ >= MAX_REDIRECTS) throw new Error('重定向次数过多')
      const next = parseHttpUrl(location, current.toString())
      if (next.origin !== current.origin) {
        localNetworkOrigin = undefined
        headers.delete('authorization')
        headers.delete('cookie')
        headers.delete('proxy-authorization')
      }
      if ((status === 303 && method !== 'HEAD') || ([301, 302].includes(status) && method === 'POST')) {
        method = 'GET'
        body = undefined
        headers.delete('content-type')
        headers.delete('content-length')
      }
      current = next
    }

    const responseHeaders = new Headers()
    for (const [key, value] of Object.entries(upstream.headers)) {
      if (value !== undefined) {
        for (const part of Array.isArray(value) ? value : [String(value)]) responseHeaders.append(key, part)
      }
    }
    const status = upstream.statusCode ?? 502
    const noBody = method === 'HEAD' || [204, 205, 304].includes(status)
    if (noBody) {
      upstream.destroy()
      scope.dispose()
      return new Response(null, { status, headers: responseHeaders })
    }
    const declared = Number(responseHeaders.get('content-length') ?? 0)
    if (declared > maxBytes) throw new BodyLimitError(maxBytes)
    const source = decodedBody(upstream)
    if (source !== upstream) {
      responseHeaders.delete('content-encoding')
      responseHeaders.delete('content-length')
    }
    const reader = nodeBodyStream(source).getReader()
    let size = 0
    let finished = false
    let streamController: ReadableStreamDefaultController<Uint8Array>
    const cleanup = (): void => {
      scope.signal.removeEventListener('abort', onAbort)
      scope.dispose()
    }
    const onAbort = (): void => {
      if (finished) return
      finished = true
      const error = abortReason(scope.signal)
      streamController.error(error)
      void reader.cancel(error).catch(() => undefined)
      source.destroy(error)
      cleanup()
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        scope.signal.addEventListener('abort', onAbort, { once: true })
        if (scope.signal.aborted) onAbort()
      },
      async pull(controller) {
        try {
          const { value, done } = await withSignal(reader.read(), scope.signal)
          if (finished) return
          if (done) {
            finished = true
            cleanup()
            controller.close()
          } else {
            if (value.byteLength > maxBytes - size) throw new BodyLimitError(maxBytes)
            size += value.byteLength
            if (value.byteLength > 0) scope.progress()
            controller.enqueue(value)
          }
        } catch (error) {
          scope.abort(error instanceof Error ? error : new Error(String(error)))
        }
      },
      cancel(reason) {
        finished = true
        scope.abort(reason instanceof Error ? reason : new Error('响应体已取消'))
        cleanup()
        void reader.cancel(reason).catch(() => undefined)
        source.destroy()
      }
    })
    const response = new Response(stream, { status, headers: responseHeaders })
    Object.defineProperties(response, {
      url: { value: current.toString() },
      redirected: { value: redirects > 0 }
    })
    if (localNetworkOrigin) responseNetworkOrigins.set(response, localNetworkOrigin)
    return response
  } catch (error) {
    scope.abort(error instanceof Error ? error : new Error(String(error)))
    upstream?.destroy()
    scope.dispose()
    throw abortReason(scope.signal)
  }
}

/** 根据源配置生成请求头 */
export function buildHeaders(
  sourceHeaders?: SourceHeaders,
  defaultUa: string = DEFAULT_UA
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': sourceHeaders?.userAgent || defaultUa,
    Accept: 'application/json, text/plain, */*'
  }
  if (sourceHeaders?.referer) headers.Referer = sourceHeaders.referer
  return headers
}
