import type { MusicTrack } from './types'

/**
 * 在线曲目下载到本地音乐库。
 *
 * 音频 CDN 基本都不返回 CORS 头，渲染层直接 fetch 会被浏览器拦截，
 * 所以字节流统一走桌面主进程 / 安卓原生桥（与自定义音源 fetchText 同一条链路）。
 */

export interface AudioDownload {
  token: string
  bytes: Uint8Array
  size: number
  contentType?: string
  fileName: string
}

export interface DownloadCheck {
  ok: boolean
  reason?: string
}

/** 只允许条款明确允许保存的来源；试听片段与商业曲库不提供下载 */
export function canDownloadTrack(track: MusicTrack): DownloadCheck {
  if (track.source === 'local') return { ok: false, reason: '这首已经在本地音乐库中' }
  if (track.radio) return { ok: false, reason: '直播流不支持保存' }
  if (track.provider === 'netease') {
    return { ok: false, reason: '网易云只提供在线播放，受版权限制不能保存' }
  }
  if (
    track.provider === 'kuwo' ||
    track.provider === 'qq' ||
    track.provider === 'kugou' ||
    track.provider === 'fivesing' ||
    track.provider === 'flac'
  ) {
    return { ok: false, reason: '商业平台曲目仅提供在线试听，不提供下载保存，请通过正版平台支持作者' }
  }
  if (track.provider === 'itunes') {
    return { ok: false, reason: 'Apple 试听片段受版权限制，不能保存' }
  }
  if (track.provider === 'audius' && !track.downloadable) {
    return { ok: false, reason: '艺术家没有在 Audius 上开启下载' }
  }
  if (
    track.provider === 'openverse' ||
    track.provider === 'archive' ||
    track.provider === 'wikimedia' ||
    track.provider === 'ccmixter' ||
    track.provider === 'fma' ||
    track.provider === 'jamendo'
  ) {
    return { ok: true }
  }
  if (track.provider === 'audius') return { ok: true }
  // 自定义音源 / 用户自己添加的直链：由用户确认是否有权保存
  if (track.customSourceId || track.source === 'url') return { ok: true }
  return { ok: false, reason: '该来源不支持下载' }
}

function extensionFor(url: string, contentType?: string): string {
  const type = (contentType ?? '').toLowerCase()
  if (type.includes('mpeg') || type.includes('mp3')) return 'mp3'
  if (type.includes('flac')) return 'flac'
  if (type.includes('ogg') || type.includes('opus')) return 'ogg'
  if (type.includes('mp4') || type.includes('m4a') || type.includes('aac')) return 'm4a'
  if (type.includes('wav')) return 'wav'
  const match = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url)
  return match ? match[1].toLowerCase() : 'mp3'
}

export function suggestFileName(track: MusicTrack, url: string, contentType?: string): string {
  const base = `${track.artist || '未知歌手'} - ${track.title || '未命名'}`
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return `${base || 'audio'}.${extensionFor(url, contentType)}`
}

function concatBytes(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    out[index] = binary.charCodeAt(index)
  }
  return out
}

export type DownloadProgress = (ratio: number) => void

/** 通过原生桥（桌面 IPC / 安卓 OkHttp）拉取音频字节 */
export async function fetchTrackAudio(
  track: MusicTrack,
  url: string,
  onProgress?: DownloadProgress,
  headers?: Record<string, string>
): Promise<AudioDownload> {
  const music = window.libretv?.music
  const suggested = suggestFileName(track, url)

  if (music?.fetchAudio) {
    onProgress?.(0.05)
    const result = await music.fetchAudio({ url, fileName: suggested, headers })
    const bytes =
      result.bytes instanceof Uint8Array
        ? result.bytes
        : result.data
          ? base64ToBytes(result.data)
          : new Uint8Array()
    if (bytes.length === 0) throw new Error('下载失败：音频内容为空')
    onProgress?.(1)
    return {
      token: result.token,
      bytes,
      size: result.size || bytes.length,
      contentType: result.contentType,
      fileName: result.fileName || suggested
    }
  }

  // 兜底：没有原生桥时直接 fetch（仅适用于带 CORS 的音频地址）
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`)
  const contentType = response.headers.get('content-type') ?? undefined
  const declared = Number(response.headers.get('content-length') ?? 0)
  const reader = response.body?.getReader()
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    onProgress?.(1)
    return {
      token: '',
      bytes,
      size: bytes.length,
      contentType,
      fileName: suggestFileName(track, url, contentType)
    }
  }
  const parts: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      parts.push(value)
      received += value.length
      if (declared > 0) onProgress?.(Math.min(0.99, received / declared))
    }
  }
  onProgress?.(1)
  return {
    token: '',
    bytes: concatBytes(parts, received),
    size: received,
    contentType,
    fileName: suggestFileName(track, url, contentType)
  }
}

/** 把已下载的音频另存为系统文件（桌面弹保存框，安卓写入下载目录） */
export async function saveAudioFile(download: AudioDownload, fileName?: string): Promise<string | null> {
  const music = window.libretv?.music
  if (!music?.saveAudio || !download.token) return null
  const result = await music.saveAudio({
    token: download.token,
    fileName: fileName ?? download.fileName
  })
  return result?.path ?? null
}

export function releaseAudioDownload(download: AudioDownload | null): void {
  if (!download?.token) return
  const release = window.libretv?.music?.releaseAudio
  if (!release) return
  void release(download.token).catch(() => undefined)
}

export { base64ToBytes }
