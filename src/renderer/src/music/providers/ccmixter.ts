import { hashString, paletteIndexFor } from '../catalog'
import type { MusicAudioChoice, MusicTrack } from '../types'
import { extFromUrl, normalizeExt, qualityFrom, qualityRank } from './quality'
import { cleanText, parseDuration, throwIfAborted } from './text'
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

const API_URL = 'https://ccmixter.org/api/query'
const ALLOWED_EXTS = new Set(['mp3', 'flac', 'ogg', 'wav', 'm4a'])

export { parseDuration }

export const CCMIXTER_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'ccmixter',
  name: 'ccMixter',
  short: 'ccMixter',
  accent: '#2aa889',
  defaultEnabled: true,
  supportsLossless: true,
  canDownload: true,
  note: 'CC 授权音乐，含 FLAC 直链；注意每首曲目的许可条款',
  homepage: 'https://ccmixter.org'
}

interface PickedFile {
  choice: MusicAudioChoice
  duration: number
}

function parseBitrateHint(info: Record<string, unknown>): number | undefined {
  const raw = info.bitrate ?? info.br ?? info.rate
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 1000 ? Math.round(raw / 1000) : raw
  if (typeof raw === 'string') {
    const num = parseFloat(raw)
    if (Number.isFinite(num) && num > 0) return num > 1000 ? Math.round(num / 1000) : Math.round(num)
  }
  return undefined
}

function pickFiles(rawFiles: unknown): PickedFile[] {
  if (!Array.isArray(rawFiles)) return []
  const files: PickedFile[] = []
  for (const entry of rawFiles) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const url = String(item.download_url || '').trim()
    const info =
      item.file_format_info && typeof item.file_format_info === 'object'
        ? (item.file_format_info as Record<string, unknown>)
        : {}
    let ext = String(info['default-ext'] || '').toLowerCase().replace(/^\./, '')
    if (!ext) {
      const fileName = String(item.file_name || '')
      if (fileName.includes('.')) ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    }
    ext = normalizeExt(ext)
    if (!url.startsWith('http') || !ALLOWED_EXTS.has(ext)) continue

    const rawSize = Number(item.file_rawsize)
    const size = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : undefined
    const bitrateHint = parseBitrateHint(info)
    let quality = qualityFrom(ext, bitrateHint)
    if (quality === 'unknown') {
      quality = ext === 'mp3' ? '320k' : ext === 'flac' ? 'flac' : '192k'
    }
    const bitrate =
      bitrateHint ??
      (ext === 'flac' ? undefined : quality === '320k' ? 320 : quality === '192k' ? 192 : 128)

    files.push({
      choice: {
        url,
        ext,
        quality,
        ...(bitrate ? { bitrate } : {}),
        ...(size ? { size } : {})
      },
      duration: parseDuration(info.ps)
    })
  }
  // 稳定排序：FLAC 优先作为首选
  return files
    .map((file, order) => ({ file, order }))
    .sort((a, b) => {
      const rankA = a.file.choice.ext === 'flac' ? 0 : 1
      const rankB = b.file.choice.ext === 'flac' ? 0 : 1
      return rankA !== rankB ? rankA - rankB : a.order - b.order
    })
    .map((entry) => entry.file)
}

function mapCCMixterItem(item: Record<string, unknown>): MusicTrack | null {
  if (!item || typeof item !== 'object') return null
  const files = pickFiles(item.files)
  if (files.length === 0) return null
  const choices = files.map((f) => f.choice)
  const first = files[0]
  const best = files.reduce(
    (top, cur) => (qualityRank(cur.choice.quality) > qualityRank(top.choice.quality) ? cur : top),
    files[0]
  )
  const uploadIdRaw = item.upload_id
  const providerId =
    uploadIdRaw !== undefined && uploadIdRaw !== null && String(uploadIdRaw).trim() !== ''
      ? String(uploadIdRaw)
      : String(hashString(String(first.choice.url)))
  const id = `ccmixter-${providerId}`
  const hasFlac = choices.some((c) => c.ext === 'flac')

  return {
    id,
    title: cleanText(item.upload_name, '未知曲目'),
    artist: cleanText(item.user_name, 'ccMixter'),
    album: 'ccMixter',
    duration: first.duration,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'ccmixter',
    providerId,
    url: first.choice.url,
    audioChoices: choices,
    downloadable: true,
    externalUrl: item.file_page_url ? String(item.file_page_url) || undefined : undefined,
    license: item.license_name ? String(item.license_name) : undefined,
    licenseUrl: item.license_url ? String(item.license_url) || undefined : undefined,
    quality: best.choice.quality,
    bitrate: best.choice.bitrate,
    tags: hasFlac ? ['FLAC', 'CC'] : ['CC 授权'],
    description: 'CC 授权曲目，请注意对应许可条款',
    builtin: false,
    addedAt: Date.now()
  }
}

function createCCMixterAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: CCMIXTER_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      throwIfAborted(options.signal)
      // 必须传 search 参数（ccMixter 没有 search 时不按关键词过滤）
      const url = appendQueryParams(API_URL, { f: 'json', search: kw, limit })
      const payload = await requestJson<unknown>(
        requester,
        { url, method: 'GET', headers: { Accept: 'application/json' }, timeoutMs: 12_000 },
        { signal: options.signal, timeoutMs: 12_000 }
      )
      if (!Array.isArray(payload)) return []
      const tracks: MusicTrack[] = []
      for (const raw of payload) {
        const track = mapCCMixterItem(raw as Record<string, unknown>)
        if (track) tracks.push(track)
        if (tracks.length >= limit) break
      }
      return tracks
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      throwIfAborted(options.signal)
      let choices = Array.isArray(track.audioChoices) ? track.audioChoices : []
      if (choices.length === 0 && track.url && track.url.startsWith('http')) {
        choices = [
          {
            url: track.url,
            ext: extFromUrl(track.url, 'mp3'),
            quality: track.quality ?? 'unknown'
          }
        ]
      }
      if (choices.length === 0) throw new Error('ccMixter 这首没有可下载文件')

      let chosen = choices.find((c) => c.url === track.url)
      if (options.preferLossless) {
        chosen = choices.find((c) => c.ext === 'flac') ?? chosen
      }
      if (!chosen) {
        chosen = choices.find((c) => c.ext === 'mp3') ?? choices[0]
      }
      return {
        url: chosen.url,
        ext: chosen.ext,
        quality: chosen.quality,
        bitrate: chosen.bitrate,
        size: chosen.size,
        duration: track.duration || undefined,
        cover: track.cover,
        title: track.title,
        headers: { Referer: 'https://ccmixter.org/' }
      }
    }
  }
}

export function createCCMixterSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createCCMixterAdapter(deps)
}
