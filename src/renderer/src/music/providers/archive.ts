import { resolveArchiveTrack, searchArchive } from '../online'
import type { MusicTrack } from '../types'
import { extFromUrl, LOSSLESS_EXTS, qualityFrom } from './quality'
import { throwIfAborted } from './text'
import type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions
} from './types'

export const ARCHIVE_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'archive',
  name: '互联网档案馆',
  short: 'Archive.org',
  accent: '#ff7a5c',
  defaultEnabled: false,
  supportsLossless: true,
  canDownload: true,
  note: '公共版权 / 独立厂牌 / 现场录音，常有 FLAC；需能访问 archive.org',
  homepage: 'https://archive.org'
}

function createArchiveAdapter(_deps: ProviderDeps = {}): MusicSourceAdapter {
  return {
    descriptor: ARCHIVE_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const tracks = await searchArchive('netlabels', kw, { limit, signal: options.signal })
      throwIfAborted(options.signal)
      return (Array.isArray(tracks) ? tracks : [])
        .slice(0, limit)
        .map((track) => {
          const providerId = String(track.providerId || track.id.replace(/^archive-/, ''))
          return {
            ...track,
            id: track.id.startsWith('archive-') ? track.id : `archive-${providerId}`,
            provider: 'archive' as const,
            providerId,
            downloadable: true,
            quality: track.quality ?? 'unknown'
          }
        })
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      throwIfAborted(options.signal)
      const resolved = await resolveArchiveTrack(
        { provider: 'archive', providerId: track.providerId || track.id.replace(/^archive-/, '') },
        { signal: options.signal }
      )
      throwIfAborted(options.signal)
      if (!resolved?.url || !resolved.url.startsWith('http')) {
        throw new Error('互联网档案馆未能找到可播放的音频文件')
      }
      const ext = extFromUrl(resolved.url, 'mp3')
      let quality = track.quality
      if (!quality || quality === 'unknown') {
        quality = LOSSLESS_EXTS.has(ext) ? 'flac' : qualityFrom(ext, 192)
      }
      return {
        url: resolved.url,
        ext,
        quality,
        bitrate: quality === 'flac' ? 900 : quality === '320k' ? 320 : 192,
        duration: resolved.duration || track.duration || undefined,
        cover: track.cover,
        title: resolved.title || track.title
      }
    }
  }
}

export function createArchiveSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createArchiveAdapter(deps)
}
