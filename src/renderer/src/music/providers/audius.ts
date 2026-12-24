import { searchAudius } from '../online'
import type { MusicTrack } from '../types'
import { extFromUrl } from './quality'
import { throwIfAborted } from './text'
import type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions
} from './types'

const AUDIUS_STREAM_BASE = 'https://api.audius.co'

export const AUDIUS_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'audius',
  name: 'Audius',
  short: 'Audius',
  accent: '#7f5af0',
  defaultEnabled: true,
  supportsLossless: false,
  canDownload: true, // 逐首由 track.downloadable（艺术家是否开启下载）决定
  note: '免费独立音乐，公开 API；下载取决于艺术家是否开启下载',
  homepage: 'https://audius.co'
}

function createAudiusAdapter(_deps: ProviderDeps = {}): MusicSourceAdapter {
  return {
    descriptor: AUDIUS_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const tracks = await searchAudius(kw, { limit, signal: options.signal })
      throwIfAborted(options.signal)
      return (Array.isArray(tracks) ? tracks : [])
        .slice(0, limit)
        .map((track) => {
          const providerId = String(track.providerId || track.id.replace(/^audius-/, ''))
          return {
            ...track,
            id: track.id.startsWith('audius-') ? track.id : `audius-${providerId}`,
            provider: 'audius' as const,
            providerId,
            // 尊重艺术家是否开启下载
            downloadable: Boolean(track.downloadable),
            quality: track.quality ?? '320k',
            bitrate: track.bitrate ?? 320
          }
        })
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      throwIfAborted(options.signal)
      const providerId = String(track.providerId || track.id.replace(/^audius-/, ''))
      const url =
        track.url && track.url.startsWith('http')
          ? track.url
          : `${AUDIUS_STREAM_BASE}/v1/tracks/${encodeURIComponent(providerId)}/stream?app_name=LibreTV`
      const ext = extFromUrl(url, 'mp3')
      return {
        url,
        ext: ext === 'mp3' || ext === 'm4a' || ext === 'ogg' ? ext : 'mp3',
        quality: track.quality ?? '320k',
        bitrate: track.bitrate ?? 320,
        duration: track.duration || undefined,
        cover: track.cover,
        title: track.title
      }
    }
  }
}

export function createAudiusSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createAudiusAdapter(deps)
}
