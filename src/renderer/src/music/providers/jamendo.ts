import { hashString, paletteIndexFor } from '../catalog'
import type { MusicTrack } from '../types'
import { extFromUrl } from './quality'
import { cleanText, throwIfAborted } from './text'
import { appendQueryParams, createDefaultRequester, requestJson } from './request'
import type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions,
  SourceRequester
} from './types'

const OPENVERSE_AUDIO_URL = 'https://api.openverse.org/v1/audio/'

export const JAMENDO_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'jamendo',
  name: 'Jamendo',
  short: 'Jamendo',
  accent: '#f5a524',
  defaultEnabled: true,
  supportsLossless: false,
  canDownload: true,
  note: 'CC 授权独立音乐（经 Openverse source=jamendo 检索），可播放整曲与下载',
  homepage: 'https://www.jamendo.com'
}

interface OpenverseJamendoRaw {
  id?: string | number
  title?: string
  creator?: string
  url?: string
  duration?: number
  thumbnail?: string
  license?: string
  license_version?: string
  license_url?: string
  foreign_landing_url?: string
  provider?: string
  audio_set?: { title?: string | null } | null
  genres?: string[]
}

function fallbackSourceId(item: OpenverseJamendoRaw, url: string, pageUrl?: string): string {
  if (item.id !== undefined && item.id !== null && String(item.id).trim()) {
    return String(item.id).trim()
  }
  const landing = (pageUrl || '').trim()
  if (landing) {
    const clean = landing.split(/[?#]/)[0].replace(/\/+$/, '')
    const last = clean.slice(clean.lastIndexOf('/') + 1)
    if (last && /^[A-Za-z0-9_-]{2,40}$/.test(last)) return last
  }
  return String(hashString(`${url}|${landing}`))
}

export function mapOpenverseJamendoItem(raw: unknown): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as OpenverseJamendoRaw
  const url = String(item.url || '').trim()
  const title = cleanText(item.title, '')
  if (!url || !/^https?:\/\//i.test(url) || !title) return null

  const sourceId = fallbackSourceId(item, url, item.foreign_landing_url)
  const id = `jamendo-${sourceId}`
  const licenseRaw = item.license ? String(item.license).trim() : ''
  const licenseVersion = item.license_version ? String(item.license_version).trim() : ''
  const licenseLabel = licenseRaw
    ? licenseRaw.toUpperCase().startsWith('CC')
      ? licenseRaw
      : `CC ${licenseRaw.toUpperCase()}${licenseVersion ? ` ${licenseVersion}` : ''}`
    : undefined
  const licenseValue = licenseRaw
    ? licenseRaw
    : undefined
  // MusicTrack.license 在 online.ts 中展示用 'CC BY 4.0'，这里优先保留 Openverse 原始 license 字符串，
  // 若界面期望带 CC 前缀则用描述字段补充；遵循 prompt：“license 填 Openverse 返回的 license”。
  const durationMs = Number(item.duration)
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : 0
  const ext = extFromUrl(url, 'mp3')

  return {
    id,
    title,
    artist: cleanText(item.creator, 'Jamendo 音乐人'),
    album: cleanText(item.audio_set?.title, '') || 'Jamendo',
    duration,
    cover: item.thumbnail ? String(item.thumbnail).trim() || undefined : undefined,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'jamendo',
    providerId: sourceId,
    url,
    downloadable: true,
    externalUrl: item.foreign_landing_url ? String(item.foreign_landing_url).trim() || undefined : undefined,
    license: licenseValue,
    licenseUrl: item.license_url ? String(item.license_url).trim() || undefined : undefined,
    quality: ext === 'flac' ? 'flac' : '128k',
    bitrate: ext === 'flac' ? undefined : 160,
    tags: Array.from(new Set([...(licenseLabel ? [licenseLabel] : []), 'Jamendo'])).slice(0, 4),
    builtin: false,
    addedAt: Date.now()
  }
}

function createJamendoAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: JAMENDO_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      throwIfAborted(options.signal)
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      // Openverse 匿名请求 page_size 超过 20 会返回 401
      const pageSize = Math.min(20, limit)
      const url = appendQueryParams(OPENVERSE_AUDIO_URL, {
        q: kw,
        page_size: pageSize,
        source: 'jamendo',
        page: 1
      })
      const payload = await requestJson<{ results?: unknown[] }>(
        requester,
        {
          url,
          method: 'GET',
          headers: { Accept: 'application/json' },
          timeoutMs: 15_000
        },
        { signal: options.signal, timeoutMs: 15_000 }
      )
      throwIfAborted(options.signal)
      const results = Array.isArray(payload?.results) ? payload.results : []
      const seen = new Set<string>()
      const tracks: MusicTrack[] = []
      for (const item of results) {
        const track = mapOpenverseJamendoItem(item)
        if (!track || !track.url || seen.has(track.url)) continue
        seen.add(track.url)
        tracks.push(track)
        if (tracks.length >= limit) break
      }
      return tracks
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      throwIfAborted(options.signal)
      const url =
        track.url && track.url.startsWith('http')
          ? track.url
          : track.audioChoices?.find((choice) => choice.url.startsWith('http'))?.url
      if (!url) throw new Error('Jamendo 这首没有可用的公开播放地址')
      const ext = track.audioChoices?.find((choice) => choice.url === url)?.ext || extFromUrl(url, 'mp3')
      return {
        url,
        ext,
        quality: track.quality ?? (ext === 'flac' ? 'flac' : '128k'),
        bitrate: track.bitrate ?? (ext === 'flac' ? undefined : 160),
        duration: track.duration || undefined,
        cover: track.cover,
        title: track.title,
        headers: { Referer: 'https://www.jamendo.com/' }
      }
    }
  }
}

export function createJamendoSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createJamendoAdapter(deps)
}
