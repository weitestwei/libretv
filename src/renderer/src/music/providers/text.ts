import { decodeHtmlEntities } from './request'

const TAG_RE = /<[^>]+>/g
const WS_RE = /\s+/g
const MATCH_STRIP_RE = /[\s\-_·.,，。!！?？()（）\[\]【】'"“”‘’]+/g

export function stripTags(text: string): string {
  return (text ?? '').replace(TAG_RE, '')
}

/** 对齐 MusicDock textutils.clean_text：去标签 -> HTML 实体解码 -> NFKC -> 空白折叠。 */
export function cleanText(value: unknown, fallback = ''): string {
  const raw = value === null || value === undefined ? '' : String(value)
  const unescaped = decodeHtmlEntities(stripTags(raw)).normalize('NFKC')
  const collapsed = unescaped.replace(WS_RE, ' ').trim()
  return collapsed || fallback
}

/** 对齐 MusicDock normalize_for_match：去标点/空白并小写。 */
export function normalizeForMatch(text: string | null | undefined): string {
  return cleanText(text).toLowerCase().replace(MATCH_STRIP_RE, '')
}

/** 移植 MusicDock http.parse_duration：支持 251、'251'、'04:11'、'1:02:03'、毫秒（>100000）。 */
export function parseDuration(value: unknown): number {
  if (value === null || value === undefined) return 0
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0
    const seconds = value > 100_000 ? value / 1000 : value
    return Math.max(0, Math.trunc(seconds))
  }
  const text = String(value).trim()
  if (!text) return 0
  if (text.includes(':')) {
    const parts = text.match(/\d+/g) ?? []
    let total = 0
    for (const part of parts) total = total * 60 + parseInt(part, 10)
    return total
  }
  const digits = text.replace(/[^\d.]/g, '')
  if (!digits) return 0
  let number = Number(digits)
  if (!Number.isFinite(number)) return 0
  if (number > 100_000) number /= 1000
  return Math.max(0, Math.trunc(number))
}

/** 把秒数格式化为 LRC [mm:ss.xx] 时间标签。 */
export function formatLrcTimestamp(secondsInput: number): string {
  const totalCs = Math.max(0, Math.round((Number(secondsInput) || 0) * 100))
  const minutes = Math.floor(totalCs / 6000)
  const secCs = totalCs - minutes * 6000
  const secText = (secCs / 100).toFixed(2).padStart(5, '0')
  return `[${String(minutes).padStart(2, '0')}:${secText}]`
}

export function errorMessage(error: unknown, fallback = '音源异常'): string {
  if (error instanceof Error && error.message) return error.message
  const text = String(error ?? '').trim()
  return text || fallback
}

export { throwIfAborted, isAbortError } from '../onlineRequest'
