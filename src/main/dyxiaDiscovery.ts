import { createDecipheriv } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { TextDecoder } from 'node:util'
import type { DiscoveredRoute, RouteDiscoveryResult } from '@shared/types'
import {
  DYXIA_HTTP_BOOTSTRAPS, DYXIA_TXT_DOMAINS, MAX_DISCOVERED_ROUTES,
  parseDiscoveredRoute, parseTxtData
} from '@shared/dyxia'
import { fetchWithTimeout, readBoundedText } from './http'

const MAX_BOOTSTRAP_BYTES = 256 * 1024
const MAX_RECORDS = 256
// libjake.so ARM64 data offsets 0x21d0 + 0x2170, IV 0x2140; APK 3.5.0.
// These are discovery-obfuscation constants, not proof of response authenticity.
const KEY = Buffer.from('6630633962623732396339333961333530623565353630343966643536326663', 'hex')
const IV = Buffer.from('64393662323132333338656337373563', 'hex')

export function decodeRouteRecord(token: string): DiscoveredRoute {
  if (token.length > 4096) throw new Error('线路密文过长')
  const encoded = token.replace(/\s+/g, '')
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('线路密文不是有效 Base64')
  }
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length === 0 || bytes.length % 16 !== 0 || bytes.toString('base64') !== encoded) {
    throw new Error('线路密文长度无效')
  }
  const decipher = createDecipheriv('aes-256-cbc', KEY, IV)
  const decoded = Buffer.concat([decipher.update(bytes), decipher.final()])
  return parseDiscoveredRoute(new TextDecoder('utf-8', { fatal: true }).decode(decoded))
}

interface DiscoveryTransport {
  txt(domain: string, signal: AbortSignal, timeoutMs: number): Promise<string[][]>
  json(url: string, signal: AbortSignal, timeoutMs: number): Promise<unknown>
}

const transport: DiscoveryTransport = {
  async txt(domain, signal, timeoutMs) {
    const resolver = new Resolver({ timeout: Math.min(5000, timeoutMs), tries: 1 })
    const cancel = (): void => resolver.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      return await resolver.resolveTxt(domain)
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  },
  async json(url, signal, timeoutMs) {
    const response = await fetchWithTimeout(url, {
      signal, timeoutMs, idleTimeoutMs: timeoutMs, maxBytes: MAX_BOOTSTRAP_BYTES,
      headers: { Accept: 'application/dns-json, application/json' }
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      throw new Error(`HTTP ${response.status}`)
    }
    return JSON.parse(await readBoundedText(response, {
      signal, maxBytes: MAX_BOOTSTRAP_BYTES, totalTimeoutMs: timeoutMs, idleTimeoutMs: timeoutMs
    })) as unknown
  }
}

function dohRecords(value: unknown): string[][] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('引导响应无效')
  const data = value as { Status?: unknown; Answer?: unknown }
  if (data.Status !== 0 || !Array.isArray(data.Answer) || data.Answer.length > MAX_RECORDS) {
    throw new Error('引导响应状态或记录数量无效')
  }
  return data.Answer.filter((record) => record && typeof record === 'object' && record.type === 16)
    .map((record) => parseTxtData(record.data))
}

function decodeRecords(records: string[][]): { routes: DiscoveredRoute[]; rejected: number } {
  if (!Array.isArray(records) || records.length > MAX_RECORDS) throw new Error('TXT 记录过多')
  const routes: DiscoveredRoute[] = []
  let rejected = 0
  let totalBytes = 0
  let recordCount = 0
  for (const chunks of records) {
    if (!Array.isArray(chunks) || chunks.length > 64) throw new Error('TXT 片段过多')
    const before = routes.length
    let fragments = 0
    for (const chunk of chunks) {
      if (typeof chunk !== 'string') throw new Error('TXT 片段无效')
      totalBytes += Buffer.byteLength(chunk)
      if (totalBytes > MAX_BOOTSTRAP_BYTES) throw new Error('TXT 响应超限')
      // APK TXT parsing also accepts space-separated ciphertext records.
      for (const token of chunk.trim().split(/\s+/)) {
        if (++recordCount > MAX_RECORDS) throw new Error('TXT 响应超限')
        fragments++
        try { routes.push(decodeRouteRecord(token)) } catch { rejected++ }
      }
    }
    // Some resolvers split one TXT value into several character-strings.
    if (routes.length === before && fragments > 1) {
      try {
        routes.push(decodeRouteRecord(chunks.join('')))
        rejected -= fragments
      } catch { /* Malformed data never becomes a usable route. */ }
    }
  }
  return { routes, rejected }
}

/** Explicit metadata discovery only: never contacts the returned logic/cache hosts. */
export async function discoverDyxiaRoutes(
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
  io: DiscoveryTransport = transport
): Promise<RouteDiscoveryResult> {
  const timeoutMs = Math.min(15_000, Math.max(1, options.timeoutMs ?? 10_000))
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  signal.throwIfAborted()
  const jobs = [
    ...DYXIA_TXT_DOMAINS.map((domain) => ({ source: domain, run: () => io.txt(domain, signal, timeoutMs) })),
    ...DYXIA_HTTP_BOOTSTRAPS.map((url) => ({ source: url, run: async () => dohRecords(await io.json(url, signal, timeoutMs)) }))
  ]
  const results = await Promise.all(jobs.map(async (job) => {
    try {
      const records = await abortable(job.run(), signal)
      return { source: job.source, ...decodeRecords(records) }
    } catch (error) {
      return { source: job.source, routes: [], rejected: 0, error: safeError(error) }
    }
  }))
  if (options.signal?.aborted) options.signal.throwIfAborted()
  const routes = new Map<string, DiscoveredRoute>()
  const errors: RouteDiscoveryResult['errors'] = []
  for (const result of results) {
    if ('error' in result && result.error) errors.push({ source: result.source, error: result.error })
    if (result.rejected) errors.push({ source: result.source, error: `${result.rejected} 条线路记录校验失败` })
    for (const route of result.routes) {
      const previous = routes.get(route.id)
      if (previous && (previous.name !== route.name || previous.logic !== route.logic || previous.cache !== route.cache)) {
        throw new Error('引导源返回同 ID 的冲突线路，请稍后重新获取')
      }
      routes.set(route.id, route)
      if (routes.size > MAX_DISCOVERED_ROUTES) throw new Error('发现线路数量超限')
    }
    if (!result.routes.length && !('error' in result) && !result.rejected) {
      errors.push({ source: result.source, error: '未返回线路' })
    }
  }
  return { routes: [...routes.values()], fetchedAt: Date.now(), errors }
}

function safeError(error: unknown): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || /timeout|超时/i.test(error.message))) return '引导请求超时'
  // Do not expose payloads, certificate dumps or arbitrary remote text in diagnostics.
  return '引导请求失败（网络、证书或响应格式错误）'
}

async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const cancel = (): void => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
    if (signal.aborted) cancel()
  })
}
