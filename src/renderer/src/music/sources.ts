/**
 * 自定义音源：不执行任何第三方脚本，只读取声明式清单。
 *
 * 支持三种公开格式：
 * - JSON：{ name?, tracks: [{ title, artist?, url, cover?, duration? }] }
 * - M3U / PLS：标准播放列表，适合自建曲库或公共电台清单
 * - RSS / Atom：播客类 feed，读取 enclosure 音频附件
 *
 * 读取优先走桌面 IPC / 安卓 OkHttp 桥，避免浏览器 CORS 限制；
 * 在纯 Web 环境下回退到 fetch。
 */
import type { MusicTrack } from './types'
import { hashString, paletteIndexFor } from './catalog'
import { decodeEntities } from './online'

export type CustomSourceKind = 'json' | 'm3u' | 'rss'
export type CustomSourceKindInput = CustomSourceKind | 'auto'

export interface CustomMusicSource {
  id: string
  name: string
  kind: CustomSourceKind
  url: string
  addedAt: number
  lastSyncAt?: number
  trackCount: number
}

export interface ParsedCustomSource {
  name: string
  tracks: MusicTrack[]
}

export interface CustomSourceInput {
  name?: string
  url: string
  kind?: CustomSourceKindInput
}

export interface CustomSourceResult {
  source: CustomMusicSource
  kind: CustomSourceKind
  tracks: MusicTrack[]
}

const STORAGE_KEY = 'libretv.music.sources.v1'
const MAX_TRACKS = 500

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function sourceHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || '自定义音源'
  } catch {
    return '自定义音源'
  }
}

// ==================== 配置持久化 ====================

function sanitizeSource(raw: unknown): CustomMusicSource | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const url = typeof item.url === 'string' ? item.url.trim() : ''
  const kind =
    item.kind === 'json' || item.kind === 'm3u' || item.kind === 'rss' ? item.kind : null
  if (!id || !url || !kind) return null
  return {
    id,
    url,
    kind,
    name:
      typeof item.name === 'string' && item.name.trim() ? item.name.trim() : sourceHostname(url),
    addedAt: typeof item.addedAt === 'number' ? item.addedAt : Date.now(),
    lastSyncAt: typeof item.lastSyncAt === 'number' ? item.lastSyncAt : undefined,
    trackCount: typeof item.trackCount === 'number' ? Math.max(0, item.trackCount) : 0
  }
}

export function loadCustomSources(): CustomMusicSource[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map(sanitizeSource).filter((item): item is CustomMusicSource => Boolean(item))
  } catch {
    return []
  }
}

export function saveCustomSources(sources: CustomMusicSource[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sources))
  } catch {
    /* 存储空间不足时静默失败，当前会话仍可用 */
  }
}

// ==================== 远程读取 ====================

export async function fetchSourceText(url: string): Promise<string> {
  const target = url.trim()
  if (!/^https?:\/\//i.test(target)) throw new Error('请填写 http/https 音源地址')

  const bridge =
    typeof window === 'undefined'
      ? undefined
      : (
          window as unknown as {
            libretv?: { music?: { fetchText?: (url: string) => Promise<string> } }
          }
        ).libretv
  if (bridge?.music?.fetchText) {
    try {
      return String(await bridge.music.fetchText(target))
    } catch (error) {
      throw new Error(`音源读取失败：${messageOf(error)}`)
    }
  }

  try {
    const response = await fetch(target, {
      headers: { Accept: 'application/json, text/plain, */*' }
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } catch (error) {
    throw new Error(`音源读取失败：${messageOf(error)}（源站可能未开放跨域）`)
  }
}

// ==================== 通用工具 ====================

function resolveHttpUrl(value: string, baseUrl: string): string | null {
  const text = value.trim()
  if (!text) return null
  try {
    const url = new URL(text, baseUrl)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function fileNameTitle(url: string): string {
  try {
    const name = new URL(url).pathname.split('/').filter(Boolean).pop() ?? ''
    const decoded = decodeURIComponent(name).replace(/\.[a-z0-9]{2,5}$/i, '')
    return decoded.replace(/[_-]+/g, ' ').trim() || '未命名曲目'
  } catch {
    return '未命名曲目'
  }
}

function splitArtistTitle(value: string): { artist: string; title: string } {
  const text = value.trim()
  const index = text.indexOf(' - ')
  if (index > 0 && index < text.length - 3) {
    return { artist: text.slice(0, index).trim(), title: text.slice(index + 3).trim() }
  }
  return { artist: '', title: text }
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

export function parseDurationValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // 超过 10000 视为毫秒（常见 JSON API 习惯）
    return value > 10000 ? value / 1000 : value
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return 0
    if (/^\d+(\.\d+)?$/.test(text)) return parseDurationValue(Number(text))
    const parts = text.split(':').map((part) => Number(part))
    if (parts.length >= 2 && parts.every((part) => Number.isFinite(part))) {
      return parts.reduce((total, part) => total * 60 + part, 0)
    }
  }
  return 0
}

function dedupeTracks(tracks: MusicTrack[]): MusicTrack[] {
  const seen = new Set<string>()
  return tracks.filter((track) => {
    if (seen.has(track.id)) return false
    seen.add(track.id)
    return true
  })
}

function makeTrack(args: {
  sourceId: string
  sourceName: string
  url: string
  title: string
  artist?: string
  album?: string
  duration?: number
  cover?: string
  lyrics?: string
  description?: string
}): MusicTrack {
  const id = `custom-${args.sourceId}-${hashString(args.url)}`
  return {
    id,
    title: args.title.trim() || '未命名曲目',
    artist: args.artist?.trim() || '未知歌手',
    album: args.album?.trim() || args.sourceName,
    duration: Math.max(0, args.duration ?? 0),
    cover: args.cover?.trim() || undefined,
    gradient: paletteIndexFor(id),
    source: 'url',
    url: args.url,
    lyrics: args.lyrics,
    description: args.description || `来自自定义音源「${args.sourceName}」`,
    tags: args.sourceName ? [args.sourceName] : undefined,
    customSourceId: args.sourceId,
    builtin: false,
    addedAt: Date.now()
  }
}

export function detectSourceKind(url: string, text: string): CustomSourceKind {
  const sample = text.trimStart().slice(0, 8000)
  if (/<rss\b|<feed\b|<channel\b/i.test(sample)) return 'rss'
  // PLS 也以 [ 开头，必须先于 JSON 数组判断
  if (/EXTM3U|EXTINF|^\s*\[playlist\]|^\s*File\d+\s*=/im.test(sample)) return 'm3u'
  if (/\.(m3u8?|pls)(\?|$)/i.test(url)) return 'm3u'
  if (sample.startsWith('{') || sample.startsWith('[')) return 'json'
  return 'json'
}

// ==================== JSON 清单 ====================

export function parseJsonSource(
  text: string,
  sourceUrl: string,
  fallbackName: string,
  sourceId: string
): ParsedCustomSource {
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error('JSON 格式不正确')
  }

  const root =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : undefined
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(root.tracks)
      ? root.tracks
      : Array.isArray(root.songs)
        ? root.songs
        : Array.isArray(root.data)
          ? root.data
          : Array.isArray(data?.tracks)
            ? data.tracks
            : Array.isArray(data?.songs)
              ? data.songs
              : Array.isArray(root.list)
                ? root.list
                : []

  if (list.length === 0) throw new Error('JSON 中没有找到 tracks / songs / data 数组')
  const name = firstString(root.name, root.title, data?.name, fallbackName) || fallbackName

  const tracks: MusicTrack[] = []
  for (const raw of list.slice(0, MAX_TRACKS)) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const url = resolveHttpUrl(
      firstString(item.url, item.src, item.audio, item.stream, item.file),
      sourceUrl
    )
    if (!url) continue

    const title = firstString(item.title, item.name, item.song) || fileNameTitle(url)
    const artist = firstString(item.artist, item.author, item.singer, item.creator)
    const album = firstString(item.album, item.collection)
    const cover =
      resolveHttpUrl(
        firstString(item.cover, item.pic, item.artwork, item.image),
        sourceUrl
      ) || undefined
    const duration = parseDurationValue(item.duration ?? item.length)
    const lyrics = firstString(item.lyrics, item.lrc) || undefined

    tracks.push(
      makeTrack({
        sourceId,
        sourceName: name,
        url,
        title,
        artist,
        album,
        duration,
        cover,
        lyrics
      })
    )
  }

  if (tracks.length === 0) throw new Error('JSON 中没有可播放的曲目（需要 title + http(s) url）')
  return { name, tracks: dedupeTracks(tracks) }
}

// ==================== M3U / PLS ====================

export function parseM3uSource(
  text: string,
  sourceUrl: string,
  fallbackName: string,
  sourceId: string
): ParsedCustomSource {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  let name = fallbackName
  let pending: { duration: number; title: string } | null = null
  const tracks: MusicTrack[] = []

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (/^#PLAYLIST:/i.test(line)) {
      name = line.slice(line.indexOf(':') + 1).trim() || name
      continue
    }
    if (/^#EXTINF:/i.test(line)) {
      const body = line.slice(line.indexOf(':') + 1)
      const comma = body.indexOf(',')
      pending = {
        duration: parseDurationValue(comma >= 0 ? body.slice(0, comma) : body),
        title: comma >= 0 ? body.slice(comma + 1).trim() : ''
      }
      continue
    }
    if (line.startsWith('#')) continue

    const url = resolveHttpUrl(line, sourceUrl)
    if (!url) continue
    const display = pending?.title || fileNameTitle(url)
    const { artist, title } = splitArtistTitle(display)
    tracks.push(
      makeTrack({
        sourceId,
        sourceName: name,
        url,
        title,
        artist,
        duration: pending?.duration ?? 0
      })
    )
    pending = null
  }

  if (tracks.length === 0) throw new Error('播放列表中没有可播放的音频地址')
  return { name, tracks: dedupeTracks(tracks) }
}

export function parsePlsSource(
  text: string,
  sourceUrl: string,
  fallbackName: string,
  sourceId: string
): ParsedCustomSource {
  const entries = new Map<number, { file?: string; title?: string; length?: number }>()
  for (const raw of text.split(/\r?\n/)) {
    const match = /^(File|Title|Length)(\d+)\s*=\s*(.*)$/i.exec(raw.trim())
    if (!match) continue
    const index = Number(match[2])
    const entry = entries.get(index) ?? {}
    const key = match[1].toLowerCase()
    if (key === 'file') entry.file = match[3].trim()
    else if (key === 'title') entry.title = match[3].trim()
    else entry.length = parseDurationValue(match[3].trim())
    entries.set(index, entry)
  }

  const tracks: MusicTrack[] = []
  for (const [, entry] of [...entries.entries()].sort((a, b) => a[0] - b[0])) {
    const url = resolveHttpUrl(entry.file ?? '', sourceUrl)
    if (!url) continue
    const display = entry.title || fileNameTitle(url)
    const { artist, title } = splitArtistTitle(display)
    tracks.push(
      makeTrack({
        sourceId,
        sourceName: fallbackName,
        url,
        title,
        artist,
        duration: entry.length ?? 0
      })
    )
  }

  if (tracks.length === 0) throw new Error('PLS 播放列表中没有可播放的音频地址')
  return { name: fallbackName, tracks: dedupeTracks(tracks) }
}

export function parsePlaylistSource(
  text: string,
  sourceUrl: string,
  fallbackName: string,
  sourceId: string
): ParsedCustomSource {
  const isPls = /^\s*\[playlist\]/i.test(text) || /^\s*File\d+\s*=/im.test(text)
  return isPls
    ? parsePlsSource(text, sourceUrl, fallbackName, sourceId)
    : parseM3uSource(text, sourceUrl, fallbackName, sourceId)
}

// ==================== RSS / Atom ====================

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function xmlBlocks(text: string, tag: string): string[] {
  const escaped = escapeRegExp(tag)
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, 'gi')
  return [...text.matchAll(re)].map((match) => match[1])
}

function xmlText(block: string, tag: string): string {
  const escaped = escapeRegExp(tag)
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, 'i')
  const match = re.exec(block)
  if (!match) return ''
  return decodeEntities(
    match[1]
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function xmlOpenTag(block: string, tag: string): string {
  const escaped = escapeRegExp(tag)
  const re = new RegExp(`<${escaped}\\b[^>]*>`, 'i')
  return re.exec(block)?.[0] ?? ''
}

function xmlAttr(tag: string, attr: string): string {
  if (!tag) return ''
  const re = new RegExp(`\\b${escapeRegExp(attr)}=["']([^"']*)["']`, 'i')
  const value = re.exec(tag)?.[1]?.trim()
  return value ? decodeEntities(value) : ''
}

function isAudioUrl(url: string): boolean {
  return /\.(mp3|m4a|aac|ogg|oga|opus|flac|wav)(\?|$)/i.test(url)
}

function rssEnclosure(block: string): { url: string; type: string } {
  const enclosure = xmlOpenTag(block, 'enclosure')
  if (enclosure) {
    const url = xmlAttr(enclosure, 'url')
    if (url) return { url, type: xmlAttr(enclosure, 'type') }
  }

  const media = xmlOpenTag(block, 'media:content') || xmlOpenTag(block, 'content')
  if (media) {
    const url = xmlAttr(media, 'url')
    if (url) return { url, type: xmlAttr(media, 'type') }
  }

  for (const link of block.match(/<link\b[^>]*>/gi) ?? []) {
    const href = xmlAttr(link, 'href')
    const rel = xmlAttr(link, 'rel')
    if (href && (!rel || rel === 'enclosure')) {
      return { url: href, type: xmlAttr(link, 'type') }
    }
  }
  return { url: '', type: '' }
}

function rssImage(block: string): string {
  const itunes = xmlOpenTag(block, 'itunes:image')
  const href = xmlAttr(itunes, 'href')
  if (href) return href

  const media = xmlOpenTag(block, 'media:thumbnail')
  const url = xmlAttr(media, 'url')
  if (url) return url

  const image = xmlBlocks(block, 'image')[0]
  return image ? xmlText(image, 'url') : ''
}

export function parseRssSource(
  text: string,
  sourceUrl: string,
  fallbackName: string,
  sourceId: string
): ParsedCustomSource {
  if (!/<rss\b|<feed\b|<channel\b/i.test(text)) {
    throw new Error('不是有效的 RSS / Atom 文档')
  }
  const channel = xmlBlocks(text, 'channel')[0] ?? xmlBlocks(text, 'feed')[0] ?? text
  const name = xmlText(channel, 'title') || fallbackName
  const items = xmlBlocks(text, 'item')
  const entries = items.length > 0 ? items : xmlBlocks(text, 'entry')
  if (entries.length === 0) throw new Error('RSS / Atom 中没有找到条目')

  const tracks: MusicTrack[] = []
  for (const block of entries.slice(0, MAX_TRACKS)) {
    const enclosure = rssEnclosure(block)
    const url = resolveHttpUrl(enclosure.url, sourceUrl)
    if (!url) continue
    if (enclosure.type && !/^audio\//i.test(enclosure.type)) continue
    if (!enclosure.type && !isAudioUrl(url)) continue

    const title = xmlText(block, 'title') || fileNameTitle(url)
    const artist =
      xmlText(block, 'itunes:author') ||
      xmlText(block, 'dc:creator') ||
      xmlText(block, 'author') ||
      name
    const cover = resolveHttpUrl(rssImage(block), sourceUrl) || undefined
    const duration = parseDurationValue(xmlText(block, 'itunes:duration'))
    const description =
      (xmlText(block, 'description') || xmlText(block, 'summary')).slice(0, 220) || undefined

    tracks.push(
      makeTrack({
        sourceId,
        sourceName: name,
        url,
        title,
        artist,
        album: name,
        duration,
        cover,
        description
      })
    )
  }

  if (tracks.length === 0) throw new Error('RSS / Atom 中没有找到音频附件（enclosure）')
  return { name, tracks: dedupeTracks(tracks) }
}

// ==================== 对外入口 ====================

export function parseCustomSource(
  text: string,
  sourceUrl: string,
  fallbackName: string,
  sourceId: string,
  kind: CustomSourceKindInput = 'auto'
): ParsedCustomSource {
  const resolved = kind === 'auto' ? detectSourceKind(sourceUrl, text) : kind
  if (resolved === 'json') return parseJsonSource(text, sourceUrl, fallbackName, sourceId)
  if (resolved === 'rss') return parseRssSource(text, sourceUrl, fallbackName, sourceId)
  return parsePlaylistSource(text, sourceUrl, fallbackName, sourceId)
}

export async function createCustomSource(input: CustomSourceInput): Promise<CustomSourceResult> {
  const url = input.url.trim()
  const text = await fetchSourceText(url)
  const kind: CustomSourceKind =
    input.kind && input.kind !== 'auto' ? input.kind : detectSourceKind(url, text)
  const id = `src-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const fallback = input.name?.trim() || sourceHostname(url)
  const parsed = parseCustomSource(text, url, fallback, id, kind)
  const source: CustomMusicSource = {
    id,
    name: parsed.name || fallback,
    kind,
    url,
    addedAt: Date.now(),
    lastSyncAt: Date.now(),
    trackCount: parsed.tracks.length
  }
  return { source, kind, tracks: parsed.tracks }
}

export async function syncCustomSource(source: CustomMusicSource): Promise<CustomSourceResult> {
  const text = await fetchSourceText(source.url)
  const kind = source.kind || detectSourceKind(source.url, text)
  const parsed = parseCustomSource(text, source.url, source.name, source.id, kind)
  return {
    source: {
      ...source,
      name: parsed.name || source.name,
      kind,
      lastSyncAt: Date.now(),
      trackCount: parsed.tracks.length
    },
    kind,
    tracks: parsed.tracks
  }
}
