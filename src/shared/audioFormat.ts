/** 音频容器魔数嗅探与错误页判定（主进程 / 渲染层共享） */

const CONTAINER_EXTS = new Set(['flac', 'mp3', 'ogg', 'wav', 'm4a', 'aiff', 'aac', 'webm', 'opus'])

export function sniffAudioExt(head: Uint8Array): string {
  if (head.byteLength >= 4) {
    if (head[0] === 0x66 && head[1] === 0x4c && head[2] === 0x61 && head[3] === 0x43) return 'flac' // fLaC
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return 'mp3' // ID3
    if (head[0] === 0x4f && head[1] === 0x67 && head[2] === 0x67 && head[3] === 0x53) return 'ogg' // OggS
    if (head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46) return 'wav' // RIFF (WAVE)
    if (head[0] === 0x46 && head[1] === 0x4f && head[2] === 0x52 && head[3] === 0x4d) return 'aiff' // FORM
    if (
      head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
    ) {
      return 'webm'
    }
  }
  if (head.byteLength >= 8 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) {
    return 'm4a'
  }
  if (head.byteLength >= 2 && head[0] === 0xff) {
    if ((head[1] & 0xe0) === 0xe0) return 'mp3'
  }
  return ''
}

export function audioExtFromMime(mime?: string, fallback = 'mp3'): string {
  const value = (mime ?? '').toLowerCase()
  if (value.includes('flac')) return 'flac'
  if (value.includes('wav') || value.includes('wave')) return 'wav'
  if (value.includes('aiff')) return 'aiff'
  if (value.includes('ogg') || value.includes('opus')) return 'ogg'
  if (value.includes('webm')) return 'webm'
  if (value.includes('mp4') || value.includes('m4a')) return 'm4a'
  if (value.includes('aac')) return 'aac'
  if (value.includes('mpeg') || value.includes('mp3')) return 'mp3'
  return fallback
}

export function isKnownAudioExt(ext: string): boolean {
  return CONTAINER_EXTS.has(ext)
}

/**
 * 判断响应是否是伪装的 HTML/JSON 错误页。
 * 只要嗅探到真实音频容器魔数就放行（有些 CC 站点把 MP3 标成 text/html）。
 */
export function looksLikeErrorPayload(contentType: string | undefined, bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return true
  if (sniffAudioExt(bytes)) return false
  const mime = (contentType ?? '').toLowerCase()
  if (mime.startsWith('text/html') || mime.includes('application/json')) return true
  let index = 0
  while (index < bytes.length && (bytes[index] === 0x20 || bytes[index] === 0x09 || bytes[index] === 0x0a || bytes[index] === 0x0d)) index++
  const first = bytes[index]
  return first === 0x3c || first === 0x7b || first === 0x5b // < { [
}
