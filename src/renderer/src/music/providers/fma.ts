import { paletteIndexFor } from '../catalog'
import type { MusicTrack } from '../types'
import { LOSSLESS_EXTS, normalizeExt } from './quality'
import { cleanText, throwIfAborted } from './text'
import { appendQueryParams, createDefaultRequester, decodeHtmlEntities, requestText } from './request'
import type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions,
  SourceRequester
} from './types'

const SEARCH_URL = 'https://freemusicarchive.org/search'
const HOMEPAGE = 'https://freemusicarchive.org'
const REFERER = `${HOMEPAGE}/`

const INFO_ATTR_RE = /data-track-info='((?:[^'\\]|\\[\s\S])*)'/g
const CLOCK_RE = /\b(\d{1,2}):([0-5]\d)\b/
const IMAGE_RE = /src="(https:\/\/freemusicarchive\.org\/image\/\?[^"]+)"/
const ORIGINAL_IMAGE_BASE = 'https://files.freemusicarchive.org/storage-freemusicarchive-org/'

export const FMA_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'fma',
  name: '自由音乐档案',
  short: 'FMA',
  accent: '#2f6f4f',
  defaultEnabled: true,
  supportsLossless: true,
  canDownload: true,
  note: 'CC 授权免费音乐，多为 320K，部分曲目有无损；许可逐首不同，下载前请核对',
  homepage: HOMEPAGE
}

interface MatchSpan {
  jsonText: string
  start: number
  end: number
}

function collectInfoSpans(markup: string): MatchSpan[] {
  const spans: MatchSpan[] = []
  const regex = new RegExp(INFO_ATTR_RE.source, 'g')
  let match: RegExpExecArray | null
  while ((match = regex.exec(markup)) !== null) {
    spans.push({ jsonText: match[1], start: match.index, end: regex.lastIndex })
  }
  return spans
}

function parseInfoJson(raw: string): Record<string, unknown> | null {
  const decoded = decodeHtmlEntities(raw)
  const candidates = [decoded, decoded.replace(/\\'/g, "'")]
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // 继续下一个候选
    }
  }
  return null
}

/** 解析 FMA 搜索页 HTML：data-track-info 属性 + 两条 match 之间的 mm:ss 时长。 */
export function parseFmaSearchPage(markup: string, limit = 12): MusicTrack[] {
  const html = markup || ''
  const safeLimit = Math.max(1, Math.floor(limit))
  const matches = collectInfoSpans(html)
  const tracks: MusicTrack[] = []

  for (let index = 0; index < matches.length; index += 1) {
    if (tracks.length >= safeLimit) break
    const span = matches[index]
    const item = parseInfoJson(span.jsonText)
    if (!item || item.id === undefined || item.id === null || item.id === '' || !item.url) continue

    const tailEnd =
      index + 1 < matches.length ? matches[index + 1].start : span.end + 800
    const clock = CLOCK_RE.exec(html.slice(span.end, tailEnd))
    const duration = clock ? parseInt(clock[1], 10) * 60 + parseInt(clock[2], 10) : 0

    const sourceId = String(item.id)
    const id = `fma-${sourceId}`
    const page = String(item.url)
    const playback = item.playbackUrl ? String(item.playbackUrl) : ''

    tracks.push({
      id,
      title: cleanText(item.title, '未知曲目'),
      artist: cleanText(item.artistName, 'Free Music Archive'),
      duration,
      gradient: paletteIndexFor(id),
      source: 'online',
      provider: 'fma',
      providerId: sourceId,
      downloadable: true,
      externalUrl: page,
      quality: '320k',
      providerMeta: playback ? { page, playback } : { page },
      tags: ['320K', 'CC 授权'],
      description: 'CC 授权曲目，许可条款以曲目页说明为准',
      builtin: false,
      addedAt: Date.now()
    })
  }
  return tracks
}

/** 从曲目页提取对应 source_id 的 data-track-info JSON（找不到时回退第一条含 fileUrl 的记录）。 */
export function extractFmaTrackInfo(
  markup: string,
  sourceId: string
): Record<string, unknown> | null {
  let fallback: Record<string, unknown> | null = null
  for (const span of collectInfoSpans(markup || '')) {
    const item = parseInfoJson(span.jsonText)
    if (!item) continue
    if (String(item.id) === String(sourceId)) return item
    if (!fallback && item.fileUrl) fallback = item
  }
  return fallback
}

export function extractFmaCoverUrl(markup: string): string {
  const match = IMAGE_RE.exec(markup || '')
  if (!match) return ''
  const url = decodeHtmlEntities(match[1])
  try {
    const parsed = new URL(url)
    const file = parsed.searchParams.get('file') || ''
    if (file.startsWith('images/')) return `${ORIGINAL_IMAGE_BASE}${file}`
  } catch {
    // 忽略非法 URL，退回原图接口地址
  }
  return url
}

export function buildFmaTargetFromInfo(info: Record<string, unknown> | null): ResolvedAudio {
  const url = String(info?.fileUrl || '')
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Free Music Archive 这首没有公开下载文件')
  }
  const path = url.split('?')[0]
  const ext = path.includes('.') ? normalizeExt(path.slice(path.lastIndexOf('.') + 1)) : 'mp3'
  let quality: ResolvedAudio['quality']
  let bitrate: number
  if (LOSSLESS_EXTS.has(ext)) {
    quality = 'flac'
    bitrate = 900
  } else if (ext === 'mp3') {
    quality = '320k'
    bitrate = 320
  } else {
    quality = '192k'
    bitrate = 192
  }
  return { url, ext, quality, bitrate, headers: { Referer: REFERER } }
}

const FMA_HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'

function createFmaAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: FMA_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const url = appendQueryParams(SEARCH_URL, {
        quicksearch: kw,
        pageSize: Math.min(50, Math.max(20, limit)),
        page: 1
      })
      const html = await requestText(
        requester,
        { url, method: 'GET', headers: { Referer: REFERER, Accept: FMA_HTML_ACCEPT }, timeoutMs: 15_000 },
        { signal: options.signal, timeoutMs: 15_000 }
      )
      throwIfAborted(options.signal)
      return parseFmaSearchPage(html, limit)
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      const page = String(track.providerMeta?.page || track.externalUrl || '')
      if (!/^https?:\/\//i.test(page)) {
        throw new Error('Free Music Archive 缺少曲目页地址')
      }
      const html = await requestText(
        requester,
        { url: page, method: 'GET', headers: { Referer: REFERER, Accept: FMA_HTML_ACCEPT }, timeoutMs: 15_000 },
        { signal: options.signal, timeoutMs: 15_000 }
      )
      const sourceId = String(track.providerId || track.id.replace(/^fma-/, ''))
      const info = extractFmaTrackInfo(html, sourceId)
      const target = buildFmaTargetFromInfo(info)
      const cover = extractFmaCoverUrl(html)
      return {
        ...target,
        duration: track.duration || undefined,
        cover: track.cover || cover || undefined,
        title: track.title
      }
    }
  }
}

export function createFmaSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createFmaAdapter(deps)
}
