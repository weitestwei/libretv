import { paletteIndexFor } from '../catalog'
import type { MusicQuality, MusicTrack } from '../types'
import {
  extFromUrl,
  normalizeExt,
  qualityFrom,
  qualityTags
} from './quality'
import { cleanText, errorMessage, formatLrcTimestamp, isAbortError, throwIfAborted } from './text'
import { appendQueryParams, createDefaultRequester, parseLooseJson, requestText } from './request'
import type {
  LyricOptions,
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions,
  SourceRequester
} from './types'

const SEARCH_URL = 'https://search.kuwo.cn/r.s'
const CONVERT_URL = 'https://mobi.kuwo.cn/mobi.s'
const LYRIC_URL = 'https://m.kuwo.cn/newh5/singles/songinfoandlrc'
const SOURCE_APP = 'kwplayer_ar_5.1.0.0_B_jiakong_vh.apk'
const STANDARD_FORMATS = new Set(['mp3', 'flac', 'm4a', 'aac', 'ogg', 'wav', 'wma'])

export const KUWO_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'kuwo',
  name: '酷我音乐',
  short: '酷我',
  accent: '#f0a03c',
  defaultEnabled: true,
  supportsLossless: false,
  canDownload: false,
  note: '320K 直连稳定，FLAC 视曲库；带歌词',
  homepage: 'https://www.kuwo.cn'
}

/** 酷我文本偶发字面量 \\u0026、\\&、\\/ 与 HTML 实体。 */
export function kuwoText(value: unknown, fallback = ''): string {
  const text = value === null || value === undefined ? '' : String(value)
  const unescaped = text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/\\&/g, '&')
    .replace(/\\\//g, '/')
  return cleanText(unescaped, fallback)
}

function ridOf(track: MusicTrack): string {
  const raw = String(
    track.providerId || track.providerMeta?.rid || track.id.replace(/^kuwo-/, '')
  )
  return raw.replace(/^MUSIC_/, '').trim()
}

function kuwoQualityFromFormats(formats: string): MusicQuality {
  if (formats.toUpperCase().includes('FLAC')) return 'flac'
  if (
    formats.includes('MUS3') ||
    formats.includes('MP3H') ||
    formats.includes('MP3320') ||
    formats.toUpperCase().includes('320')
  ) {
    return '320k'
  }
  return '128k'
}

function mapKuwoItem(item: Record<string, unknown>): MusicTrack | null {
  if (!item || typeof item !== 'object') return null
  const rid = String(item.DC_TARGETID ?? item.MUSICRID ?? '').replace(/^MUSIC_/, '').trim()
  if (!rid) return null
  const formats = String(item.FORMATS ?? '')
  const quality = kuwoQualityFromFormats(formats)
  let pic = String(item.web_albumpic_short || item.PICPATH || '').trim()
  if (pic && !pic.startsWith('http')) {
    pic = `https://img1.kuwo.cn/star/albumcover/${pic.replace(/^\/+/, '')}`
  } else if (pic.startsWith('http://')) {
    pic = `https://${pic.slice(7)}`
  }
  const id = `kuwo-${rid}`
  return {
    id,
    title: kuwoText(item.SONGNAME ?? item.NAME, '未知曲目'),
    artist: kuwoText(item.ARTIST, '未知艺术家'),
    album: kuwoText(item.ALBUM, '') || undefined,
    duration: Math.max(0, Math.floor(Number(item.DURATION) || 0)),
    cover: pic || undefined,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'kuwo',
    providerId: rid,
    downloadable: false,
    externalUrl: `https://www.kuwo.cn/play_detail/${encodeURIComponent(rid)}`,
    quality,
    bitrate: quality === '320k' ? 320 : quality === '128k' ? 128 : undefined,
    providerMeta: { rid, formats },
    tags: [...qualityTags(quality), '酷我'],
    builtin: false,
    addedAt: Date.now()
  }
}

export function parseKuwoSearchText(text: string): MusicTrack[] {
  const payload = parseLooseJson(text) as {
    abslist?: unknown
    musiclist?: unknown
  } | null
  const rawList = Array.isArray(payload?.abslist)
    ? payload.abslist
    : Array.isArray(payload?.musiclist)
      ? payload.musiclist
      : []
  return rawList
    .map((item) => mapKuwoItem(item as Record<string, unknown>))
    .filter((track): track is MusicTrack => Boolean(track))
}

async function convertKuwoUrl(
  requester: SourceRequester,
  rid: string,
  br: string,
  signal?: AbortSignal
): Promise<ResolvedAudio | null> {
  const url = appendQueryParams(CONVERT_URL, {
    f: 'web',
    source: SOURCE_APP,
    type: 'convert_url_with_sign',
    br,
    rid
  })
  const text = await requestText(
    requester,
    {
      url,
      method: 'GET',
      headers: { 'User-Agent': 'okhttp/3.10.0' },
      timeoutMs: 10_000
    },
    { signal, timeoutMs: 10_000 }
  )
  const payload = parseLooseJson(text) as { data?: Record<string, unknown> } | null
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {}
  const playUrl = String(data.url || '')
  if (!playUrl.startsWith('http')) return null

  const rawFormat = data.format
    ? String(data.format).toLowerCase()
    : extFromUrl(playUrl, 'mp3')
  let ext = rawFormat
  if (!STANDARD_FORMATS.has(ext)) {
    const lowerUrl = playUrl.toLowerCase()
    ext = lowerUrl.includes('flac') ? 'flac' : 'mp3'
  }
  ext = normalizeExt(ext)

  let bitrate = Math.floor(Number(data.bitrate) || 0)
  if (bitrate > 1000) bitrate = ext === 'mp3' ? 320 : 0
  if (bitrate <= 0) {
    bitrate = br === '2000kflac' ? 0 : br === '128kmp3' ? 128 : 320
  }
  let quality = qualityFrom(ext, bitrate)
  if (quality === 'unknown') quality = ext === 'mp3' ? (br === '128kmp3' ? '128k' : '320k') : '128k'

  return {
    url: playUrl,
    ext,
    quality,
    bitrate: bitrate || undefined
  }
}

function createKuwoAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: KUWO_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const url = appendQueryParams(SEARCH_URL, {
        all: kw,
        ft: 'music',
        itemset: 'web_2013',
        client: 'kt',
        pn: 0,
        rn: limit,
        rformat: 'json',
        encoding: 'utf8'
      })
      const text = await requestText(
        requester,
        {
          url,
          method: 'GET',
          headers: { Referer: 'https://www.kuwo.cn/' },
          timeoutMs: 10_000
        },
        { signal: options.signal, timeoutMs: 10_000 }
      )
      return parseKuwoSearchText(text).slice(0, limit)
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      const rid = ridOf(track)
      if (!rid) throw new Error('酷我缺少曲目 ID')
      const signal = options.signal
      const preferLossless = options.preferLossless ?? false
      const attempts = preferLossless
        ? ['2000kflac', '320kmp3', '128kmp3']
        : ['320kmp3', '128kmp3']
      let lastError = ''

      for (const br of attempts) {
        throwIfAborted(signal)
        try {
          const target = await convertKuwoUrl(requester, rid, br, signal)
          if (!target) continue
          if (br === '2000kflac' && target.quality !== 'flac') continue
          return {
            ...target,
            duration: track.duration || undefined,
            cover: track.cover,
            title: track.title,
            headers: { Referer: 'https://www.kuwo.cn/' }
          }
        } catch (error) {
          throwIfAborted(signal)
          if (isAbortError(error)) throw error
          lastError = errorMessage(error)
        }
      }

      throw new Error(lastError || '酷我暂时没有取到可播放的地址')
    },

    async lyrics(track: MusicTrack, options: LyricOptions = {}): Promise<string> {
      const rid = ridOf(track)
      if (!rid) return ''
      try {
        const text = await requestText(
          requester,
          {
            url: appendQueryParams(LYRIC_URL, { musicId: rid }),
            method: 'GET',
            headers: { Referer: `https://m.kuwo.cn/yinyue/${encodeURIComponent(rid)}` },
            timeoutMs: 10_000
          },
          { signal: options.signal, timeoutMs: 10_000 }
        )
        const payload = parseLooseJson(text) as {
          data?: { lrclist?: Array<{ time?: unknown; line?: unknown }> }
        } | null
        const lines = Array.isArray(payload?.data?.lrclist) ? payload.data!.lrclist! : []
        const rendered: string[] = []
        for (const line of lines) {
          if (!line || typeof line !== 'object') continue
          const seconds = Number(line.time)
          if (!Number.isFinite(seconds) || seconds < 0) continue
          const content = String(line.line ?? '').trim()
          rendered.push(`${formatLrcTimestamp(seconds)}${content}`)
        }
        return rendered.join('\n').trim()
      } catch (error) {
        throwIfAborted(options.signal)
        if (isAbortError(error)) throw error
        return ''
      }
    }
  }
}

export function createKuwoSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createKuwoAdapter(deps)
}
