/** 在线音乐源原生桥共享契约（桌面主进程 / 安卓 OkHttp 桥 / preload 共用） */

export interface MusicBridgeRequest {
  url: string
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  form?: Record<string, string | number | undefined>
  timeoutMs?: number
  maxBytes?: number
}

export interface MusicBridgeTextResponse {
  text: string
  contentType?: string
  status: number
}

export interface MusicBridgeProbeRequest {
  url: string
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface MusicBridgeProbeResponse {
  ok: boolean
  status: number
  contentType?: string
  totalSize: number
  ext: string
}

/** 只允许透传给音乐接口的请求头；Cookie/Authorization 不经渲染层传入（会话 Cookie 由独立原生会话管理） */
const ALLOWED_HEADERS: Record<string, string> = {
  referer: 'Referer',
  origin: 'Origin',
  'user-agent': 'User-Agent',
  accept: 'Accept',
  range: 'Range',
  'x-requested-with': 'X-Requested-With',
  'x-jam-version': 'X-Jam-Version',
  'x-jam-call': 'X-Jam-Call'
}

export const MUSIC_TEXT_MAX_BYTES = 16 * 1024 * 1024
export const MUSIC_AUDIO_MAX_BYTES = 80 * 1024 * 1024

function cleanHeaderValue(value: unknown, maxLength: number): string {
  const text = String(value ?? '').trim()
  if (!text || text.length > maxLength || /[\r\n\0]/.test(text)) {
    throw new Error('音乐源请求头无效')
  }
  return text
}

export function sanitizeMusicBridgeHeaders(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('音乐源请求头无效')
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 12) throw new Error('音乐源请求头数量过多')
  const result: Record<string, string> = {}
  for (const [key, raw] of entries) {
    const canonical = ALLOWED_HEADERS[key.toLowerCase()]
    if (!canonical) throw new Error(`不支持的音乐源请求头：${key.slice(0, 40)}`)
    result[canonical] = cleanHeaderValue(raw, canonical === 'User-Agent' ? 1024 : 2048)
  }
  return result
}

export function sanitizeMusicBridgeRequest(input: MusicBridgeRequest | null | undefined): Required<Pick<MusicBridgeRequest, 'method' | 'timeoutMs' | 'maxBytes'>> & MusicBridgeRequest {
  const url = String(input?.url ?? '').trim()
  if (!/^https?:\/\//i.test(url) || url.length > 8192) throw new Error('音乐源地址无效')
  const parsed = new URL(url)
  if (parsed.username || parsed.password) throw new Error('音乐源地址不允许内嵌凭据')
  const method = input?.method === 'POST' ? 'POST' : 'GET'
  const headers = sanitizeMusicBridgeHeaders(input?.headers)
  const rawTimeout = Number(input?.timeoutMs ?? 15000)
  const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(30_000, Math.max(1000, Math.floor(rawTimeout))) : 15000
  const rawMax = Number(input?.maxBytes ?? 8 * 1024 * 1024)
  const maxBytes = Number.isFinite(rawMax) ? Math.min(MUSIC_TEXT_MAX_BYTES, Math.max(1024, Math.floor(rawMax))) : 8 * 1024 * 1024

  const result: ReturnType<typeof sanitizeMusicBridgeRequest> = { url: parsed.toString(), method, headers, timeoutMs, maxBytes }
  if (method === 'POST') {
    const form = input?.form
    if (form && (typeof form !== 'object' || Array.isArray(form))) throw new Error('表单字段无效')
    const entries = Object.entries(form ?? {})
    if (entries.length > 64) throw new Error('表单字段过多')
    const normalized: Record<string, string | number> = {}
    for (const [key, value] of entries) {
      if (!key || key.length > 128 || /[\r\n\0=&]/.test(key)) throw new Error('表单字段名无效')
      if (value === undefined || value === null) continue
      const str = String(value)
      if (str.length > 8192) throw new Error('表单字段过长')
      normalized[key] = str
    }
    result.form = normalized
  }
  return result
}
