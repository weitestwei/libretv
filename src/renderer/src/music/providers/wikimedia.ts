import { searchWikimedia } from '../online'
import type { MusicTrack } from '../types'
import { extFromUrl, LOSSLESS_EXTS } from './quality'
import { throwIfAborted } from './text'
import type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions
} from './types'

export const WIKIMEDIA_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'wikimedia',
  name: '维基共享资源',
  short: 'Wikimedia',
  accent: '#6b7d8f',
  defaultEnabled: true,
  supportsLossless: true,
  canDownload: true,
  note: '公有领域与 CC 授权音频，含 FLAC/OGG 原文件',
  homepage: 'https://commons.wikimedia.org'
}

function qualityForExt(ext: string): ResolvedAudio['quality'] {
  if (LOSSLESS_EXTS.has(ext)) return 'flac'
  if (ext === 'mp3' || ext === 'm4a') return '320k'
  return '128k'
}

function createWikimediaAdapter(_deps: ProviderDeps = {}): MusicSourceAdapter {
  return {
    descriptor: WIKIMEDIA_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const tracks = await searchWikimedia(kw, { limit, signal: options.signal })
      throwIfAborted(options.signal)
      return (Array.isArray(tracks) ? tracks : [])
        .slice(0, limit)
        .map((track) => {
          const providerId = String(track.providerId || track.id.replace(/^wikimedia-/, ''))
          const ext = extFromUrl(track.url, 'ogg')
          return {
            ...track,
            id: track.id.startsWith('wikimedia-') ? track.id : `wikimedia-${providerId}`,
            provider: 'wikimedia' as const,
            providerId,
            downloadable: true,
            quality: track.quality ?? qualityForExt(ext)
          }
        })
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      throwIfAborted(options.signal)
      const url = track.url || ''
      if (!url.startsWith('http')) throw new Error('维基共享资源没有可用直链')
      const ext = extFromUrl(url, 'ogg')
      const quality = track.quality && track.quality !== 'unknown' ? track.quality : qualityForExt(ext)
      return {
        url,
        ext,
        quality,
        bitrate: track.bitrate ?? (quality === 'flac' ? 900 : quality === '320k' ? 320 : 128),
        duration: track.duration || undefined,
        cover: track.cover,
        title: track.title
      }
    }
  }
}

export function createWikimediaSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createWikimediaAdapter(deps)
}
