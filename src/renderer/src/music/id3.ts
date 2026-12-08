/**
 * 轻量音频元数据读取：ID3v2（MP3）/ Vorbis Comment（FLAC）/
 * 封面、内嵌歌词与时长探测。没有引入额外依赖，桌面与安卓 WebView 通用。
 */

export interface AudioTags {
  title?: string
  artist?: string
  album?: string
  cover?: Blob
  lyrics?: string
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = ''
  for (let i = 0; i < length; i += 1) {
    const code = bytes[start + i]
    if (code === undefined || code === 0) break
    out += String.fromCharCode(code)
  }
  return out
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  ) >>> 0
}

function uint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)
  ) >>> 0
}

function uint24(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 16) | ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset + 2] ?? 0)
}

/** ID3v2.4 的 syncsafe 整数 */
function syncsafe(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) & 0x7f) << 21) |
    (((bytes[offset + 1] ?? 0) & 0x7f) << 14) |
    (((bytes[offset + 2] ?? 0) & 0x7f) << 7) |
    ((bytes[offset + 3] ?? 0) & 0x7f)
  )
}

function decodeText(bytes: Uint8Array, encoding: number): string {
  let view = bytes
  // 去掉文本末尾的 \0
  while (view.length > 0 && view[view.length - 1] === 0) view = view.subarray(0, view.length - 1)
  try {
    if (encoding === 1) {
      if (view[0] === 0xff && view[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(view.subarray(2))
      }
      if (view[0] === 0xfe && view[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(view.subarray(2))
      }
      return new TextDecoder('utf-16le').decode(view)
    }
    if (encoding === 2) return new TextDecoder('utf-16be').decode(view)
    if (encoding === 3) return new TextDecoder('utf-8').decode(view)
    return new TextDecoder('iso-8859-1').decode(view)
  } catch {
    return ''
  }
}

/** 读取以 0 结尾的字符串，返回文本与下一段起点 */
function readTerminated(
  bytes: Uint8Array,
  start: number,
  encoding: number
): { text: string; next: number } {
  if (encoding === 1 || encoding === 2) {
    let index = start
    while (index + 1 < bytes.length) {
      if (bytes[index] === 0 && bytes[index + 1] === 0) {
        return { text: decodeText(bytes.subarray(start, index), encoding), next: index + 2 }
      }
      index += 2
    }
    return { text: decodeText(bytes.subarray(start), encoding), next: bytes.length }
  }
  let index = start
  while (index < bytes.length && bytes[index] !== 0) index += 1
  return { text: decodeText(bytes.subarray(start, index), encoding), next: index + 1 }
}

function inferImageType(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) return 'image/png'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return 'image/webp'
  }
  return 'image/jpeg'
}

function parseApic(body: Uint8Array, version: number): Blob | undefined {
  if (body.length < 6) return undefined
  const encoding = body[0]
  let offset = 1
  let mime = ''
  if (version === 2) {
    const format = ascii(body, offset, 3).toLowerCase()
    offset += 3
    mime = format === 'png' ? 'image/png' : format === 'gif' ? 'image/gif' : 'image/jpeg'
  } else {
    let end = offset
    while (end < body.length && body[end] !== 0) end += 1
    mime = ascii(body, offset, end - offset).toLowerCase()
    offset = end + 1
  }
  offset += 1 // picture type
  const description = readTerminated(body, offset, encoding)
  offset = description.next
  if (offset >= body.length) return undefined
  const image = body.subarray(offset)
  if (image.length < 16) return undefined
  const type = mime.startsWith('image/') ? mime : inferImageType(image)
  return new Blob([image.slice()], { type })
}

function parseId3(bytes: Uint8Array): AudioTags {
  const tags: AudioTags = {}
  const version = bytes[3] ?? 0
  const flags = bytes[5] ?? 0
  const tagSize = syncsafe(bytes, 6)
  let offset = 10
  const end = Math.min(bytes.length, 10 + tagSize)

  // 扩展头
  if (flags & 0x40 && offset + 4 <= end) {
    const extendedSize = version === 4 ? syncsafe(bytes, offset) : uint32(bytes, offset)
    offset += version === 4 ? extendedSize : extendedSize + 4
  }

  while (offset + 6 <= end) {
    let id: string
    let size: number
    let headerSize: number
    if (version === 2) {
      id = ascii(bytes, offset, 3)
      size = uint24(bytes, offset + 3)
      headerSize = 6
    } else {
      id = ascii(bytes, offset, 4)
      size = version === 4 ? syncsafe(bytes, offset + 4) : uint32(bytes, offset + 4)
      headerSize = 10
    }
    if (!/^[A-Z0-9]{3,4}$/.test(id) || size <= 0) break
    const start = offset + headerSize
    const frameEnd = Math.min(start + size, end)
    if (start >= frameEnd) break
    const body = bytes.subarray(start, frameEnd)

    if (id === 'TIT2' || id === 'TT2') {
      tags.title = decodeText(body.subarray(1), body[0] ?? 0).trim() || undefined
    } else if (id === 'TPE1' || id === 'TP1') {
      tags.artist = decodeText(body.subarray(1), body[0] ?? 0).trim() || undefined
    } else if (id === 'TALB' || id === 'TAL') {
      tags.album = decodeText(body.subarray(1), body[0] ?? 0).trim() || undefined
    } else if (id === 'USLT' || id === 'ULT') {
      if (body.length > 4) {
        const encoding = body[0] ?? 0
        const descriptor = readTerminated(body, 4, encoding)
        tags.lyrics = decodeText(body.subarray(descriptor.next), encoding).trim() || undefined
      }
    } else if (id === 'APIC' || id === 'PIC') {
      tags.cover = parseApic(body, version)
    }

    offset = frameEnd
  }
  return tags
}

function parseVorbisComment(body: Uint8Array, tags: AudioTags): void {
  if (body.length < 8) return
  let offset = 0
  const vendorLength = uint32LE(body, offset)
  offset += 4 + vendorLength
  if (offset + 4 > body.length) return
  const count = uint32LE(body, offset)
  offset += 4
  for (let i = 0; i < count && offset + 4 <= body.length; i += 1) {
    const length = uint32LE(body, offset)
    offset += 4
    if (offset + length > body.length) break
    const entry = new TextDecoder('utf-8').decode(body.subarray(offset, offset + length))
    offset += length
    const separator = entry.indexOf('=')
    if (separator === -1) continue
    const key = entry.slice(0, separator).toUpperCase()
    const value = entry.slice(separator + 1).trim()
    if (!value) continue
    if (key === 'TITLE') tags.title = value
    else if (key === 'ARTIST') tags.artist = value
    else if (key === 'ALBUM') tags.album = value
    else if (key === 'LYRICS' || key === 'UNSYNCEDLYRICS') tags.lyrics = value
  }
}

function parseFlacPicture(body: Uint8Array, tags: AudioTags): void {
  if (body.length < 32) return
  let offset = 4 // picture type
  const mimeLength = uint32(body, offset)
  offset += 4
  const mime = ascii(body, offset, mimeLength).toLowerCase()
  offset += mimeLength
  const descriptionLength = uint32(body, offset)
  offset += 4 + descriptionLength
  offset += 16 // width / height / depth / colors
  if (offset + 4 > body.length) return
  const dataLength = uint32(body, offset)
  offset += 4
  if (offset + dataLength > body.length || dataLength < 16) return
  const image = body.subarray(offset, offset + dataLength)
  tags.cover = new Blob([image.slice()], { type: mime.startsWith('image/') ? mime : inferImageType(image) })
}

function parseFlac(bytes: Uint8Array): AudioTags {
  const tags: AudioTags = {}
  let offset = 4
  while (offset + 4 <= bytes.length) {
    const header = bytes[offset]
    const last = (header & 0x80) !== 0
    const type = header & 0x7f
    const length = uint24(bytes, offset + 1)
    const start = offset + 4
    const end = Math.min(bytes.length, start + length)
    if (end <= start) break
    if (type === 4) parseVorbisComment(bytes.subarray(start, end), tags)
    else if (type === 6) parseFlacPicture(bytes.subarray(start, end), tags)
    if (last) break
    offset = end
  }
  return tags
}

/** 读取文件头部的标签信息（最多读取 4MB，避免大文件占内存） */
export async function readAudioTags(file: File): Promise<AudioTags> {
  try {
    const head = await file.slice(0, Math.min(file.size, 4 * 1024 * 1024)).arrayBuffer()
    const bytes = new Uint8Array(head)
    if (ascii(bytes, 0, 3) === 'ID3') return parseId3(bytes)
    if (ascii(bytes, 0, 4) === 'fLaC') return parseFlac(bytes)
    return {}
  } catch {
    return {}
  }
}

/** 把封面压缩到 640px 以内，减少 IndexedDB 占用 */
export async function optimizeCover(blob: Blob): Promise<Blob> {
  if (typeof document === 'undefined' || !blob.type.startsWith('image/')) return blob
  try {
    const bitmap = await createImageBitmap(blob)
    const maxSide = Math.max(bitmap.width, bitmap.height)
    const scale = Math.min(1, 640 / Math.max(1, maxSide))
    if (scale > 0.95 && blob.size < 220 * 1024) {
      bitmap.close?.()
      return blob
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) {
      bitmap.close?.()
      return blob
    }
    context.fillStyle = '#0b0f1b'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close?.()
    const output = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.86)
    )
    return output ?? blob
  } catch {
    return blob
  }
}

/** 通过 <audio> 探测时长；失败返回 0 */
export function probeDuration(file: File): Promise<number> {
  if (typeof Audio === 'undefined') return Promise.resolve(0)
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const audio = new Audio()
    let settled = false
    const finish = (value: number): void => {
      if (settled) return
      settled = true
      audio.onloadedmetadata = null
      audio.onerror = null
      audio.removeAttribute('src')
      try {
        URL.revokeObjectURL(url)
      } catch {
        /* ignore */
      }
      resolve(Number.isFinite(value) && value > 0 ? value : 0)
    }
    audio.preload = 'metadata'
    audio.onloadedmetadata = () => finish(audio.duration)
    audio.onerror = () => finish(0)
    window.setTimeout(() => finish(0), 8000)
    audio.src = url
  })
}

export interface ParsedFileName {
  title: string
  artist?: string
}

/** 从文件名推断「歌手 - 歌名」 */
export function parseFileName(fileName: string): ParsedFileName {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/^\s*\d{1,3}[.\-_、\s]+/, '')
    .trim()
  const match = base.match(/^(.{1,48}?)\s*[-–—]\s*(.+)$/)
  if (match) {
    return { artist: match[1].trim(), title: match[2].trim() || base }
  }
  return { title: base || fileName }
}

/** 常见音频扩展名 */
export const AUDIO_EXTENSIONS = /\.(mp3|flac|m4a|aac|wav|ogg|oga|opus|wma|aiff|aif|ape)$/i

export function isAudioFile(file: File): boolean {
  if (file.type.startsWith('audio/')) return true
  return AUDIO_EXTENSIONS.test(file.name)
}
