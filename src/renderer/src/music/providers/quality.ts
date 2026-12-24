import type { MusicQuality } from '../types'

/** 音质归一化：对齐 MusicDock quality.py 的四档 + unknown 规则。 */

export const LOSSLESS_EXTS = new Set(['flac', 'wav', 'aiff', 'aif', 'ape', 'alac', 'dsf', 'dff'])
export const MP3_EXTS = new Set(['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wma'])

const RANK: Record<MusicQuality, number> = {
  flac: 4,
  '320k': 3,
  '192k': 2,
  '128k': 1,
  unknown: 0
}

const LABEL: Record<MusicQuality, string> = {
  flac: '无损',
  '320k': '320K',
  '192k': '192K',
  '128k': '128K',
  unknown: '未知'
}

export function normalizeQuality(value: string | number | null | undefined): MusicQuality {
  if (value === null || value === undefined) return 'unknown'
  const text = String(value).trim().toLowerCase()
  if (!text) return 'unknown'
  if (LOSSLESS_EXTS.has(text) || text.includes('flac') || text.includes('lossless') || text.includes('无损')) {
    return 'flac'
  }
  if (Object.prototype.hasOwnProperty.call(RANK, text)) return text as MusicQuality

  for (const [kbps, name] of [
    [320, '320k'],
    [192, '192k'],
    [128, '128k']
  ] as const) {
    if (new RegExp(`(?<!\\d)${kbps}(?!\\d)`).test(text)) return name
  }

  if (/^\d+$/.test(text)) {
    const rate = Number(text)
    if (rate >= 900_000) return 'flac'
    if (rate >= 256_000) return '320k'
    if (rate >= 160_000) return '192k'
    if (rate > 0) return '128k'
  }
  return 'unknown'
}

export function qualityRank(quality: string | null | undefined): number {
  return RANK[normalizeQuality(quality)]
}

export function qualityLabel(quality: string | null | undefined): string {
  return LABEL[normalizeQuality(quality)]
}

export function normalizeExt(ext: string | null | undefined): string {
  const text = (ext ?? '').trim().toLowerCase().replace(/^\.+/, '')
  if (['jpeg', 'jpg', 'png', 'webp', 'gif'].includes(text)) return text
  if (text === 'oga') return 'ogg'
  if (text === 'm4a') return 'm4a'
  return text || 'mp3'
}

export function extFromMime(mime: string | null | undefined, fallback = 'mp3'): string {
  const text = (mime ?? '').toLowerCase()
  if (text.includes('flac')) return 'flac'
  if (text.includes('wav') || text.includes('wave')) return 'wav'
  if (text.includes('aiff')) return 'aiff'
  if (text.includes('ogg') || text.includes('opus')) return 'ogg'
  if (text.includes('mp4') || text.includes('m4a')) return 'm4a'
  if (text.includes('mpeg') || text.includes('mp3')) return 'mp3'
  return fallback
}

export function extFromUrl(url: string | null | undefined, fallback = 'mp3'): string {
  const clean = (url ?? '').split(/[?#]/)[0] ?? ''
  const lastSlash = clean.lastIndexOf('/')
  const segment = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean
  const dot = segment.lastIndexOf('.')
  if (dot < 0 || dot === segment.length - 1) return normalizeExt(fallback)
  const candidate = segment.slice(dot + 1).toLowerCase()
  if (!/^[a-z0-9]{1,5}$/.test(candidate)) return normalizeExt(fallback)
  return normalizeExt(candidate)
}

export function qualityFrom(ext: string | null | undefined, bitrateKbps?: number | null): MusicQuality {
  const normalized = normalizeExt(ext)
  if (LOSSLESS_EXTS.has(normalized)) return 'flac'
  if (bitrateKbps !== null && bitrateKbps !== undefined && Number.isFinite(Number(bitrateKbps))) {
    const rate = Number(bitrateKbps)
    if (rate >= 256) return '320k'
    if (rate >= 160) return '192k'
    if (rate > 0) return '128k'
  }
  return 'unknown'
}

export function isAudioExt(ext: string | null | undefined): boolean {
  if (ext === null || ext === undefined || !String(ext).trim()) return false
  const normalized = normalizeExt(ext)
  return LOSSLESS_EXTS.has(normalized) || MP3_EXTS.has(normalized)
}

/** 商业源音质对应的展示标签（FLAC/SQ、320K/HQ 等）。 */
export function qualityTags(quality: MusicQuality): string[] {
  switch (quality) {
    case 'flac':
      return ['FLAC', 'SQ']
    case '320k':
      return ['320K', 'HQ']
    case '192k':
      return ['192K']
    case '128k':
      return ['128K']
    default:
      return []
  }
}
