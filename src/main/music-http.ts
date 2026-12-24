/**
 * 音乐源安全请求桥。
 *
 * 网络策略（与项目既有约束一致，不引入任何局域网授权路径）：
 * - 仅允许 http/https 公网地址，DNS 解析结果必须全部为全球单播地址；
 * - Chromium 通道手动跟随重定向，每一跳重新做公网校验，跨源清理敏感头，最多 5 跳；
 * - 使用独立的内存 Session 管理音乐源会话 Cookie，与用户主会话 Cookie 隔离；
 * - Chromium 请求失败时回退到主进程公网 pinned 直连通道（http.ts fetchWithTimeout）；
 * - 全部响应按字节上限限量读取，禁止无界缓冲。
 */
import { session, type Session } from 'electron'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { MUSIC_AUDIO_MAX_BYTES, sanitizeMusicBridgeHeaders, sanitizeMusicBridgeRequest } from '@shared/musicBridge'
import type {
  MusicBridgeProbeRequest,
  MusicBridgeProbeResponse,
  MusicBridgeRequest,
  MusicBridgeTextResponse
} from '@shared/musicBridge'
import { audioExtFromMime, looksLikeErrorPayload, sniffAudioExt } from '@shared/audioFormat'
import {
  fetchWithTimeout,
  isPublicAddress,
  NetworkPolicyError,
  parseHttpUrl
} from './http'

const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const PROBE_BYTES = 2048
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface FetchedPayload {
  status: number
  headers: Record<string, string>
  bytes: Uint8Array
}

interface RequestState {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
  timeoutMs: number
  signal?: AbortSignal
  dnsChecked: Map<string, Promise<void>>
}

let providerSession: Session | null = null

function getProviderSession(): Session {
  if (!providerSession) {
    // 无 persist: 前缀 => 纯内存分区，不写入默认用户配置，也不共享主窗口登录 Cookie
    providerSession = session.fromPartition('libretv-music-providers')
    providerSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  }
  return providerSession
}

export async function assertPublicMusicUrl(value: string, cache?: Map<string, Promise<void>>): Promise<URL> {
  const parsed = parseHttpUrl(value)
  if (cache) {
    const existing = cache.get(parsed.hostname)
    if (existing) {
      await existing
      return parsed
    }
  }
  const task = (async () => {
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
    const literal = isIP(hostname)
    let addresses: Array<{ address: string; family: number }>
    if (literal) {
      addresses = [{ address: hostname, family: literal }]
    } else {
      addresses = await Promise.race([
        lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`域名解析超时：${hostname}`)), 6000)
          timer.unref?.()
        })
      ])
    }
    if (!addresses.length || addresses.some(({ address, family }) => !isPublicAddress(address, family))) {
      throw new NetworkPolicyError('音乐源地址未获公网访问授权')
    }
  })()
  if (cache) {
    cache.set(parsed.hostname, task)
    try {
      await task
    } catch (error) {
      cache.delete(parsed.hostname)
      throw error
    }
  } else {
    await task
  }
  return parsed
}

function timeoutSignal(parent?: AbortSignal, timeoutMs = 15000): { signal: AbortSignal; done: () => void; abortError: () => unknown } {
  const controller = new AbortController()
  let abortedByParent = false
  const onAbort = (): void => {
    abortedByParent = true
    controller.abort(parent?.reason)
  }
  if (parent) {
    if (parent.aborted) onAbort()
    else parent.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) controller.abort(new Error('音乐源请求超时'))
  }, timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
    },
    abortError: () => (abortedByParent ? parent?.reason ?? controller.signal.reason : controller.signal.reason)
  }
}

function isAbortLike(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error as { name?: string } | null)?.name === 'AbortError'
}

function formBody(form: Record<string, string | number | undefined> | undefined): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(form ?? {})) {
    if (value != null) params.append(key, String(value))
  }
  return params.toString()
}

async function readBody(response: Response, maxBytes: number, stopAt?: number): Promise<Uint8Array> {
  const body = response.body
  if (!body) return new Uint8Array()
  const reader = body.getReader()
  const parts: Buffer[] = []
  let received = 0
  let complete = false
  const limit = stopAt ? Math.min(maxBytes, stopAt) : maxBytes
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        complete = true
        break
      }
      if (!value || value.byteLength === 0) continue
      received += value.byteLength
      if (!stopAt && received > maxBytes) throw new Error(`音乐源响应过大（超过 ${maxBytes} 字节）`)
      if (stopAt && received > stopAt + 65536) {
        parts.push(Buffer.from(value))
        break
      }
      parts.push(Buffer.from(value))
      if (stopAt && received >= stopAt) break
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const merged = Buffer.concat(parts, parts.reduce((sum, part) => sum + part.length, 0))
  return new Uint8Array(stopAt && merged.byteLength > stopAt ? merged.subarray(0, stopAt) : merged)
}

function mergeResponseHeaders(response: Response): Record<string, string> {
  const out: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    out[key.toLowerCase()] = value
  })
  return out
}

async function fetchViaChromium(state: RequestState, maxBytes: number, stopAt?: number): Promise<FetchedPayload> {
  const ses = getProviderSession()
  const scope = timeoutSignal(state.signal, state.timeoutMs)
  let current = state.url
  let method = state.method
  let body = state.body
  let currentHeaders: Record<string, string> = { ...state.headers }
  try {
    for (let redirects = 0; ; redirects++) {
      await assertPublicMusicUrl(current, state.dnsChecked)
      const headers: Record<string, string> = { ...currentHeaders }
      if (!Object.keys(headers).some((key) => key.toLowerCase() === 'accept')) {
        headers.Accept = '*/*'
      }
      if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
      const response = (await ses.fetch(current, {
        method,
        headers,
        body: method === 'GET' ? undefined : body,
        redirect: 'manual',
        credentials: 'include',
        signal: scope.signal
      })) as unknown as Response
      const status = response.status
      const location = response.headers.get('location')
      if (REDIRECT_STATUSES.has(status) && location) {
        void response.body?.cancel().catch(() => undefined)
        if (redirects >= MAX_REDIRECTS) throw new Error('音乐源重定向次数过多')
        const nextUrl = new URL(location, current)
        if (nextUrl.origin !== new URL(current).origin) {
          // Cookie 由 session 按域隔离；跨源跳 CDN 时移除站点专属 Referer/Origin/自定义签名头
          const nextHeaders = { ...currentHeaders }
          delete nextHeaders.Referer
          delete nextHeaders.Origin
          delete nextHeaders['X-Jam-Call']
          delete nextHeaders['X-Jam-Version']
          currentHeaders = nextHeaders
        }
        if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
          method = 'GET'
          body = undefined
          delete currentHeaders['Content-Type']
        }
        current = nextUrl.toString()
        continue
      }
      const headersOut = mergeResponseHeaders(response)
      const bytes = await readBody(response, maxBytes, stopAt)
      return { status, headers: headersOut, bytes }
    }
  } finally {
    scope.done()
  }
}

async function fetchViaDirect(state: RequestState, maxBytes: number, stopAt?: number): Promise<FetchedPayload> {
  await assertPublicMusicUrl(state.url, state.dnsChecked)
  const scope = timeoutSignal(state.signal, state.timeoutMs)
  const headers: Record<string, string> = { ...state.headers }
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'accept')) {
    headers.Accept = '*/*'
  }
  if (state.body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
  try {
    const response = await fetchWithTimeout(
      state.url,
      {
        method: state.method,
        headers,
        body: state.method === 'POST' ? state.body : undefined,
        redirect: 'follow',
        timeoutMs: state.timeoutMs,
        maxBytes,
        signal: scope.signal
      },
      state.timeoutMs
    )
    const bytes = await readBody(response, maxBytes, stopAt)
    return { status: response.status, headers: mergeResponseHeaders(response), bytes }
  } finally {
    scope.done()
  }
}

async function performFetch(
  input: MusicBridgeRequest,
  options: { maxBytes: number; stopAt?: number; timeoutMs?: number }
): Promise<FetchedPayload> {
  const sanitized = sanitizeMusicBridgeRequest(input)
  const headers = { 'User-Agent': DEFAULT_UA, ...sanitized.headers }
  const state: RequestState = {
    url: sanitized.url,
    method: sanitized.method,
    headers,
    body: sanitized.method === 'POST' ? formBody(sanitized.form) : undefined,
    timeoutMs: options.timeoutMs ?? sanitized.timeoutMs,
    dnsChecked: new Map()
  }

  try {
    return await fetchViaChromium(state, options.maxBytes, options.stopAt)
  } catch (error) {
    // 用户主动取消立即退出；Chromium 网络栈超时/失败仍尝试公网 pinned 直连兜底
    if (state.signal?.aborted) throw state.signal.reason ?? error
  }

  try {
    return await fetchViaDirect(state, options.maxBytes, options.stopAt)
  } catch (error) {
    throw error
  }
}

function decodeText(bytes: Uint8Array, contentType?: string): string {
  const match = /charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i.exec(contentType ?? '')
  const label = (match?.[1] ?? 'utf-8').toLowerCase()
  try {
    return new TextDecoder(label === 'gb2312' ? 'gb18030' : label).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

export async function requestMusicText(input: MusicBridgeRequest): Promise<MusicBridgeTextResponse> {
  const maxBytes = input?.maxBytes ?? 8 * 1024 * 1024
  const fetched = await performFetch({ ...input, maxBytes }, { maxBytes })
  if (fetched.status >= 400) {
    const detail = fetched.bytes.byteLength > 0 ? `：${decodeText(fetched.bytes.subarray(0, 512), fetched.headers['content-type']).replace(/\s+/g, ' ').slice(0, 120)}` : ''
    throw new Error(`音源返回 HTTP ${fetched.status}${detail}`)
  }
  const contentType = fetched.headers['content-type']
  return { text: decodeText(fetched.bytes, contentType), contentType, status: fetched.status }
}

export async function probeMusicAudio(input: MusicBridgeProbeRequest): Promise<MusicBridgeProbeResponse> {
  const headers = sanitizeMusicBridgeHeaders(input?.headers)
  headers.Range = headers.Range ?? 'bytes=0-2047'
  const fetched = await performFetch(
    {
      url: input?.url ?? '',
      method: 'GET',
      headers,
      timeoutMs: input?.timeoutMs ?? 12000,
      maxBytes: PROBE_BYTES
    },
    { maxBytes: PROBE_BYTES, stopAt: PROBE_BYTES }
  )
  const contentType = fetched.headers['content-type']
  const contentRange = fetched.headers['content-range'] ?? ''
  const rangeMatch = /\/(\d+)\s*$/.exec(contentRange)
  const totalSize = rangeMatch
    ? Number(rangeMatch[1])
    : Number(fetched.headers['content-length'] ?? 0) || fetched.bytes.byteLength
  const magic = sniffAudioExt(fetched.bytes)
  const ext = magic || audioExtFromMime(contentType)
  const isHtml = (contentType ?? '').toLowerCase().startsWith('text/html')
  const ok =
    fetched.status >= 200 &&
    fetched.status < 400 &&
    fetched.bytes.byteLength > 0 &&
    (Boolean(magic) || !isHtml)
  return { ok, status: fetched.status, contentType, totalSize, ext }
}

export async function fetchMusicAudio(payload: {
  url?: string
  fileName?: string
  headers?: Record<string, string>
  timeoutMs?: number
}): Promise<{ bytes: Uint8Array; contentType?: string }> {
  const url = String(payload?.url ?? '').trim()
  const fetched = await performFetch(
    {
      url,
      method: 'GET',
      headers: {
        ...payload?.headers,
        Accept: payload?.headers?.Accept ?? 'audio/*,*/*;q=0.8'
      },
      timeoutMs: payload?.timeoutMs ?? 120_000,
      maxBytes: MUSIC_AUDIO_MAX_BYTES
    },
    {
      maxBytes: MUSIC_AUDIO_MAX_BYTES,
      timeoutMs: Math.min(180_000, Math.max(15_000, Number(payload?.timeoutMs) || 120_000))
    }
  )
  if (fetched.status >= 400) throw new Error(`下载失败 HTTP ${fetched.status}`)
  if (fetched.bytes.byteLength === 0) throw new Error('音频文件为空')
  if (looksLikeErrorPayload(fetched.headers['content-type'], fetched.bytes)) {
    throw new Error('音源返回的不是音频文件（链接可能已失效）')
  }
  return { bytes: fetched.bytes, contentType: fetched.headers['content-type'] }
}

/** 根据真实音频魔数修正下载文件名后缀，避免无后缀 CDN 链接存成错误格式 */
export function ensureAudioFileExtension(fileName: string, bytes: Uint8Array, contentType?: string): string {
  const clean = fileName.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || 'audio'
  const ext = sniffAudioExt(bytes) || (contentType ? audioExtFromMime(contentType, '') : '')
  if (!ext) return /\.(mp3|m4a|flac|ogg|wav|aac)$/i.test(clean) ? clean : `${clean}.mp3`
  const base = clean.replace(/\.[a-z0-9]{2,5}$/i, '') || 'audio'
  return `${base}.${ext}`
}
