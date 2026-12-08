/**
 * 订阅导入：兼容
 * - TVBox 配置 JSON（sites 数组，提取 api 为 http(s) 的采集站，type 1/3 且 api 是 URL）
 * - LibreTV-SourceList JSON（sources/sites/list 数组）
 * - 纯数组 [{name, api}]
 * - M3U/M3U8 直播列表（作为直播源内容直接入库为频道 or 作为直播源 URL 添加）
 */
import { randomUUID } from 'node:crypto'
import type { ImportResult, LiveChannel, LiveSourceConfig, SourceConfig } from '@shared/types'
import { baseApi } from '@shared/vod'
import { parseM3U } from './m3u'

interface RawEntry {
  name?: string
  api?: string
  url?: string
}

export interface ParseImportResult {
  sources: Array<Pick<SourceConfig, 'name' | 'api'>>
  liveUrls: Array<{ name: string; url: string }>
  channels: LiveChannel[]
  skipped: number
}

/** 判断是否像苹果CMS 采集接口 */
export function looksLikeCmsApi(api: unknown): api is string {
  if (typeof api !== 'string') return false
  const a = api.trim()
  if (!/^https?:\/\//i.test(a)) return false
  // 常见形式: http(s)://host/api.php/provide/vod 或包含 api.php
  return /api\.php/i.test(a) || /\/provide\/vod/i.test(a)
}

export function parseSubscription(text: string): ParseImportResult {
  const trimmed = text.replace(/^\uFEFF/, '').trim()

  // M3U 直播列表
  if (trimmed.startsWith('#EXTM3U') || /^#EXTINF/m.test(trimmed)) {
    const parsed = parseM3U(trimmed)
    const channels: LiveChannel[] = parsed.map((c, i) => ({
      id: `import-${i}-${Buffer.from(c.url).toString('base64url').slice(0, 24)}`,
      name: c.name,
      url: c.url,
      group: c.group,
      logo: c.logo,
      tvgId: c.tvgId,
      headers: c.userAgent || c.referrer ? { userAgent: c.userAgent, referer: c.referrer } : undefined
    }))
    return { sources: [], liveUrls: [], channels, skipped: 0 }
  }

  let data: unknown
  try {
    data = JSON.parse(trimmed)
  } catch {
    throw new Error('无法识别的订阅内容（既不是 JSON 也不是 M3U）')
  }

  const result: ParseImportResult = { sources: [], liveUrls: [], channels: [], skipped: 0 }
  const entries = collectEntries(data)
  for (const entry of entries) {
    if (looksLikeCmsApi(entry.api)) {
      result.sources.push({ name: entry.name?.trim() || hostOf(entry.api), api: baseApi(entry.api) })
      continue
    }
    const maybeLive = entry.url ?? (typeof entry.api === 'string' && /\.(m3u8?|txt)(\?|$)/i.test(entry.api) ? entry.api : undefined)
    if (maybeLive && /^https?:\/\//i.test(maybeLive)) {
      result.liveUrls.push({ name: entry.name?.trim() || hostOf(maybeLive), url: maybeLive.trim() })
      continue
    }
    result.skipped++
  }
  return result
}

function collectEntries(data: unknown, depth = 0): RawEntry[] {
  if (depth > 4) return []
  if (Array.isArray(data)) {
    if (data.every((d) => typeof d === 'string')) {
      return (data as string[]).filter((s) => /^https?:\/\//i.test(s)).map((s) => ({ api: s }))
    }
    return data.flatMap((d) => collectEntries(d, depth + 1))
  }
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    // 优先看常见容器键
    const out: RawEntry[] = []
    for (const key of ['sites', 'sources', 'list', 'urls', 'lives', 'livesources', 'livesSources']) {
      if (key in obj) out.push(...collectEntries(obj[key], depth + 1))
    }
    if (out.length > 0) return out
    if (typeof obj.name === 'string' || typeof obj.api === 'string' || typeof obj.url === 'string') {
      return [
        {
          name: typeof obj.name === 'string' ? obj.name : undefined,
          api: typeof obj.api === 'string' ? obj.api : undefined,
          url: typeof obj.url === 'string' ? obj.url : undefined
        }
      ]
    }
  }
  return []
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return '未命名源'
  }
}

export interface ImportContext {
  existingSourceApis: Set<string>
  existingLiveUrls: Set<string>
}

export function buildImport(
  parsed: ParseImportResult,
  ctx: ImportContext
): ImportResult & { newLiveUrls: LiveSourceConfig[]; channels: LiveChannel[] } {
  const addedSources: SourceConfig[] = []
  const addedLiveSources: LiveSourceConfig[] = []
  let skipped = parsed.skipped

  for (const s of parsed.sources) {
    const key = s.api.toLowerCase()
    if (ctx.existingSourceApis.has(key)) {
      skipped++
      continue
    }
    ctx.existingSourceApis.add(key)
    addedSources.push({
      id: randomUUID(),
      name: s.name,
      api: s.api,
      enabled: true,
      createdAt: Date.now()
    })
  }

  for (const l of parsed.liveUrls) {
    const key = l.url.toLowerCase()
    if (ctx.existingLiveUrls.has(key)) {
      skipped++
      continue
    }
    ctx.existingLiveUrls.add(key)
    addedLiveSources.push({
      id: randomUUID(),
      name: l.name,
      url: l.url,
      enabled: true,
      createdAt: Date.now()
    })
  }

  return { addedSources, addedLiveSources, skipped, newLiveUrls: addedLiveSources, channels: parsed.channels }
}
