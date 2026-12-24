import type {
  MusicBridgeProbeRequest,
  MusicBridgeProbeResponse,
  MusicBridgeRequest,
  MusicBridgeTextResponse
} from '@shared/musicBridge'
import { fetchBoundedText, readBoundedBridgeText, throwIfAborted } from '../onlineRequest'
import type { SourceRequester } from './types'

export type { SourceRequester } from './types'

/** 局部桥接口类型：不依赖 preload 类型是否已同步更新。 */
type BridgeApi = {
  request?: (req: MusicBridgeRequest) => Promise<MusicBridgeTextResponse>
  probeAudio?: (req: MusicBridgeProbeRequest) => Promise<MusicBridgeProbeResponse>
  fetchText?: (url: string) => Promise<string>
  postForm?: (
    url: string,
    form: Record<string, string | number | undefined>
  ) => Promise<string>
}

function getBridgeApi(): BridgeApi | undefined {
  return (globalThis as any).window?.libretv?.music as BridgeApi | undefined
}

const DEFAULT_TIMEOUT_MS = 12_000
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

export function appendQueryParams(
  url: string,
  params?: Record<string, string | number | undefined>
): string {
  const entries = Object.entries(params ?? {}).filter(
    (entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== null
  )
  if (entries.length === 0) return url
  const search = new URLSearchParams()
  for (const [key, value] of entries) search.append(key, String(value))
  return `${url}${url.includes('?') ? '&' : '?'}${search.toString()}`
}

function encodeFormBody(form?: Record<string, string | number | undefined>): string {
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(form ?? {})) {
    if (value !== undefined && value !== null) body.append(key, String(value))
  }
  return body.toString()
}

/** 浏览器 fetch 静默忽略的禁用请求头，避免部分运行时抛错。 */
const FORBIDDEN_FETCH_HEADERS = new Set(['referer', 'origin', 'user-agent', 'cookie', 'authorization'])

function fetchSafeHeaders(headers?: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (!FORBIDDEN_FETCH_HEADERS.has(key.toLowerCase())) result[key] = value
  }
  return result
}

/**
 * 生产默认请求器：优先使用 window.libretv.music.request 原生桥；
 * 桥缺少 request 时退化到 postForm/fetchText，最后退化到带超时/字节上限的 fetch。
 * 每次调用动态读取 window，便于桥稍后注入或测试替换。
 */
export function createDefaultRequester(): SourceRequester {
  let bridgeRequestSupported = true
  return async (req: MusicBridgeRequest): Promise<MusicBridgeTextResponse> => {
    const timeoutMs = req.timeoutMs ?? 15_000
    const maxBytes = req.maxBytes ?? DEFAULT_MAX_BYTES
    const method = req.method === 'POST' ? 'POST' : 'GET'
    const bridge = getBridgeApi()

    if (bridge?.request && bridgeRequestSupported) {
      try {
        return await bridge.request({ ...req, method, timeoutMs, maxBytes })
      } catch (error) {
        const message = String((error as Error | undefined)?.message ?? error)
        // 仅当宿主未注册该 IPC 方法（如旧宿主或离线 UI mock）时降级；
        // 真实的网络策略拦截、超时或上游错误必须直接抛出，绝不绕过重试。
        if (/no handler registered|error invoking remote method.*not found|未注册|未知方法|unknown method/i.test(message)) {
          bridgeRequestSupported = false
        } else {
          throw error
        }
      }
    }
    if (method === 'POST' && bridge?.postForm) {
      const text = await bridge.postForm(req.url, req.form ?? {})
      return { text, status: 200 }
    }
    if (method === 'GET' && bridge?.fetchText) {
      const text = await bridge.fetchText(appendQueryParams(req.url, req.form))
      return { text, status: 200 }
    }

    const url = method === 'GET' ? appendQueryParams(req.url, req.form) : req.url
    const headers = fetchSafeHeaders(req.headers)
    let body: string | undefined
    if (method === 'POST') {
      body = encodeFormBody(req.form)
      const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')
      if (!hasContentType) headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
    }
    const text = await fetchBoundedText(url, {
      method,
      headers,
      body,
      credentials: 'omit',
      timeoutMs,
      maxBytes
    })
    return { text, status: 200 }
  }
}

const defaultRequester = createDefaultRequester()

export interface RequestRunOptions {
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
}

/** 执行一次桥/请求器调用：统一处理超时 deadline、父 signal 中止与 UTF-8 字节上限。 */
export function requestText(
  requester: SourceRequester,
  req: MusicBridgeRequest,
  options: RequestRunOptions = {}
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? req.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? req.maxBytes ?? DEFAULT_MAX_BYTES
  throwIfAborted(options.signal)
  return readBoundedBridgeText(
    async () => {
      const response = await requester({ ...req, timeoutMs, maxBytes })
      if (!response || typeof response.text !== 'string') {
        throw new Error('音源接口返回为空')
      }
      if (typeof response.status === 'number' && (response.status < 200 || response.status >= 400)) {
        if (response.status !== 0) throw new Error(`请求失败（HTTP ${response.status}）`)
      }
      return response.text
    },
    { signal: options.signal, timeoutMs, maxBytes }
  )
}

export async function requestJson<T = unknown>(
  requester: SourceRequester,
  req: MusicBridgeRequest,
  options: RequestRunOptions = {}
): Promise<T> {
  const text = await requestText(requester, req, options)
  try {
    return parseLooseJson(text) as T
  } catch {
    throw new Error('音源接口返回了无法解析的数据')
  }
}

/** 默认请求器直接发起的 JSON 请求（适配器内部优先用注入的 requester，此函数备用）。 */
export function defaultRequestJson<T = unknown>(
  req: MusicBridgeRequest,
  options: RequestRunOptions = {}
): Promise<T> {
  return requestJson<T>(defaultRequester, req, options)
}

// ==================== HTML 实体解码（纯 TS，无 DOM 依赖） ====================

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  sbquo: '‚',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  lsaquo: '‹',
  rsaquo: '›',
  middot: '·',
  bull: '•',
  sect: '§',
  para: '¶',
  deg: '°',
  plusmn: '±',
  times: '×',
  divide: '÷',
  minus: '−',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  sup2: '²',
  sup3: '³',
  sup1: '¹',
  micro: 'µ',
  cent: '¢',
  pound: '£',
  yen: '¥',
  euro: '€',
  curren: '¤',
  brvbar: '¦',
  uml: '¨',
  macr: '¯',
  acute: '´',
  cedil: '¸',
  ordf: 'ª',
  ordm: 'º',
  not: '¬',
  shy: '­',
  iexcl: '¡',
  iquest: '¿',
  szlig: 'ß',
  agrave: 'à',
  aacute: 'á',
  acirc: 'â',
  atilde: 'ã',
  auml: 'ä',
  aring: 'å',
  aelig: 'æ',
  ccedil: 'ç',
  egrave: 'è',
  eacute: 'é',
  ecirc: 'ê',
  euml: 'ë',
  igrave: 'ì',
  iacute: 'í',
  icirc: 'î',
  iuml: 'ï',
  eth: 'ð',
  ntilde: 'ñ',
  ograve: 'ò',
  oacute: 'ó',
  ocirc: 'ô',
  otilde: 'õ',
  ouml: 'ö',
  oslash: 'ø',
  ugrave: 'ù',
  uacute: 'ú',
  ucirc: 'û',
  uuml: 'ü',
  yacute: 'ý',
  yuml: 'ÿ',
  thorn: 'þ',
  Agrave: 'À',
  Aacute: 'Á',
  Acirc: 'Â',
  Atilde: 'Ã',
  Auml: 'Ä',
  Aring: 'Å',
  AElig: 'Æ',
  Ccedil: 'Ç',
  Egrave: 'È',
  Eacute: 'É',
  Ecirc: 'Ê',
  Euml: 'Ë',
  Igrave: 'Ì',
  Iacute: 'Í',
  Icirc: 'Î',
  Iuml: 'Ï',
  ETH: 'Ð',
  Ntilde: 'Ñ',
  Ograve: 'Ò',
  Oacute: 'Ó',
  Ocirc: 'Ô',
  Otilde: 'Õ',
  Ouml: 'Ö',
  Oslash: 'Ø',
  Ugrave: 'Ù',
  Uacute: 'Ú',
  Ucirc: 'Û',
  Uuml: 'Ü',
  Yacute: 'Ý',
  THORN: 'Þ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwj: '‍',
  zwnj: '‌',
  lrm: '‎',
  rlm: '‏'
}

function codePointOrNull(code: number): string | null {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return null
  if (code >= 0xd800 && code <= 0xdfff) return null
  try {
    return String.fromCodePoint(code)
  } catch {
    return null
  }
}

const ENTITY_RE = /&(?:#(\d+);?|#[xX]([0-9a-fA-F]+);?|([a-zA-Z][a-zA-Z0-9]{1,31});|(amp|lt|gt|quot|nbsp)(?![a-zA-Z0-9;]))/g

/** 单遍解码数值实体（&#123; / &#x1F600;）与常见命名实体，不会重复展开 &amp;lt;。 */
export function decodeHtmlEntities(text: string): string {
  if (!text || !text.includes('&')) return text ?? ''
  return text.replace(ENTITY_RE, (match, dec, hex, named, legacy) => {
    if (dec !== undefined && dec !== '') return codePointOrNull(Number(dec)) ?? match
    if (hex) return codePointOrNull(parseInt(hex, 16)) ?? match
    const key = named || legacy
    if (key) return NAMED_ENTITIES[key] ?? NAMED_ENTITIES[key.toLowerCase()] ?? match
    return match
  })
}

// ==================== 宽松 JSON / 单引号伪 JSON 状态机解析 ====================

const HEX4_RE = /^[0-9a-fA-F]{4}$/

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 0x80 || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36
}

function isIdentChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    isIdentStart(ch) ||
    (code >= 48 && code <= 57) ||
    code === 46 ||
    code === 45
  )
}

function convertSingleQuoted(input: string, start: number): { text: string; next: number } {
  let out = '"'
  let i = start + 1
  while (i < input.length) {
    const ch = input[i]
    if (ch === "'") {
      out += '"'
      return { text: out, next: i + 1 }
    }
    if (ch === '\\') {
      const next = input[i + 1]
      if (next === undefined) {
        out += '\\\\'
        i += 1
      } else if (next === "'") {
        out += "'"
        i += 2
      } else if (next === '"') {
        out += '\\"'
        i += 2
      } else if (next === 'u' && HEX4_RE.test(input.slice(i + 2, i + 6))) {
        out += '\\u' + input.slice(i + 2, i + 6)
        i += 6
      } else if ('"\\/bfnrt'.includes(next)) {
        out += '\\' + next
        i += 2
      } else if (next === '\n' || next === '\r') {
        i += 2
      } else {
        // 非标准转义（如 \&）保留可读字符并保证合法 JSON 字符串
        out += next
        i += 2
      }
      continue
    }
    if (ch === '"') {
      out += '\\"'
    } else if (ch.charCodeAt(0) < 0x20) {
      out += '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
    } else {
      out += ch
    }
    i += 1
  }
  // 未闭合字符串兜底闭合
  out += '"'
  return { text: out, next: i }
}

function convertDoubleQuoted(input: string, start: number): { text: string; next: number } {
  let out = '"'
  let i = start + 1
  while (i < input.length) {
    const ch = input[i]
    if (ch === '"') {
      out += '"'
      return { text: out, next: i + 1 }
    }
    if (ch === '\\') {
      const next = input[i + 1]
      if (next === undefined) {
        out += '\\\\'
        i += 1
      } else if (next === "'") {
        out += "'"
        i += 2
      } else if (next === 'u' && HEX4_RE.test(input.slice(i + 2, i + 6))) {
        out += '\\u' + input.slice(i + 2, i + 6)
        i += 6
      } else if ('"\\/bfnrt'.includes(next)) {
        out += '\\' + next
        i += 2
      } else if (next === '\n' || next === '\r') {
        i += 2
      } else {
        out += next
        i += 2
      }
      continue
    }
    if (ch.charCodeAt(0) < 0x20) {
      out += '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
    } else {
      out += ch
    }
    i += 1
  }
  out += '"'
  return { text: out, next: i }
}

/**
 * 把单引号伪 JSON 转成合法 JSON 字符串（纯状态机，绝不 eval / new Function）：
 * - 单引号字符串转双引号并处理 \\'、\\\\、\\uXXXX、未转义双引号与控制字符
 * - 未加引号的 key 补双引号；undefined / NaN / Infinity 值转 null；裸标识符值补引号
 * - 去除对象/数组尾逗号与 JS 注释、外层括号
 */
export function toLooseJsonString(input: string): string {
  let src = input.trim()
  if (src.endsWith(';')) src = src.slice(0, -1).trim()
  if (src.startsWith('(') && src.endsWith(')')) src = src.slice(1, -1).trim()

  let out = ''
  let i = 0
  const n = src.length

  const skipWhitespaceAndComments = (from: number): number => {
    let j = from
    while (j < n) {
      if (/\s/.test(src[j])) {
        j += 1
        continue
      }
      if (src[j] === '/' && src[j + 1] === '/') {
        j += 2
        while (j < n && src[j] !== '\n') j += 1
        continue
      }
      if (src[j] === '/' && src[j + 1] === '*') {
        const end = src.indexOf('*/', j + 2)
        j = end < 0 ? n : end + 2
        continue
      }
      break
    }
    return j
  }

  while (i < n) {
    const ch = src[i]
    if (ch === "'" || ch === '"') {
      const res = ch === "'" ? convertSingleQuoted(src, i) : convertDoubleQuoted(src, i)
      out += res.text
      i = res.next
      continue
    }
    if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      i = skipWhitespaceAndComments(i)
      continue
    }
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < n && isIdentChar(src[j])) j += 1
      const word = src.slice(i, j)
      const nextPos = skipWhitespaceAndComments(j)
      if (src[nextPos] === ':') {
        out += JSON.stringify(word)
      } else if (word === 'true' || word === 'false' || word === 'null') {
        out += word
      } else if (word === 'undefined' || word === 'NaN' || word === 'Infinity') {
        out += 'null'
      } else {
        out += JSON.stringify(word)
      }
      i = j
      continue
    }
    if (ch === ',') {
      const nextPos = skipWhitespaceAndComments(i + 1)
      if (src[nextPos] === '}' || src[nextPos] === ']') {
        i += 1
        continue
      }
      out += ','
      i += 1
      continue
    }
    if (ch === '+' && /[0-9]/.test(src[i + 1] ?? '')) {
      // 非法 JSON 前导正号：仅在值位置去掉
      const prev = out.trimEnd().slice(-1)
      if (prev === '[' || prev === ':' || prev === ',' || prev === '') {
        i += 1
        continue
      }
    }
    out += ch
    i += 1
  }
  return out
}

/** 先尝试原生 JSON.parse（最快且完全精确），失败再走宽松状态机。 */
export function parseLooseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    const converted = toLooseJsonString(text)
    try {
      return JSON.parse(converted)
    } catch (lastError) {
      // 兼容 ({...}); 或前导注释包裹的响应：截取首个根 {/[ 到最后一个 }/]
      const objStart = converted.indexOf('{')
      const arrStart = converted.indexOf('[')
      const starts = [objStart, arrStart].filter((idx) => idx >= 0)
      const start = starts.length > 0 ? Math.min(...starts) : -1
      const end = Math.max(converted.lastIndexOf('}'), converted.lastIndexOf(']'))
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(converted.slice(start, end + 1))
        } catch {
          // 抛出下面的标准解析错误
        }
      }
      throw lastError
    }
  }
}
