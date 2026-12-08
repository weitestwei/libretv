/**
 * HLS (m3u8) 播放列表解析与改写 —— 纯函数，方便单测。
 *
 * 职责：
 * 1. 把播放列表内的所有 URI（子列表 / 分片 / EXT-X-KEY / EXT-X-MAP / EXT-X-MEDIA）
 *    改写为本地代理地址，从而绕过防盗链与 CORS。
 * 2. 可选的保守广告分片过滤（默认关闭）。
 */

export interface RewriteOptions {
  /** 播放列表自身的绝对地址，用于解析相对路径 */
  playlistUrl: string
  /** 将绝对地址改写为本地代理地址 */
  rewrite: (absoluteUrl: string) => string
  /** 过滤疑似广告分片（保守匹配） */
  adFilter?: boolean
  /** 每个正常分片（含被广告过滤掉之前）的绝对地址回调，用于登记预取 */
  onSegment?: (absoluteUrl: string, durationSeconds: number) => void
  /** 标签行 URI（EXT-X-KEY / EXT-X-MAP 等）的绝对地址回调，用于辅助资源预取 */
  onTagUri?: (absoluteUrl: string, kind: TagUriKind) => void
}

export type TagUriKind = 'key' | 'map' | 'other'

export interface HlsCacheDependency { url: string; kind: 'key' | 'map' }
export interface HlsCacheSegment {
  url: string
  duration: number
  dependencies: HlsCacheDependency[]
}
export interface HlsCachePlaylist {
  supported: boolean
  endList: boolean
  variants: string[]
  segments: HlsCacheSegment[]
}

/** 保守分析普通、完整的 HLS 点播；不把 BYTERANGE/LL-HLS/嵌套媒体当成整文件缓存。 */
export function analyzeCachePlaylist(text: string, playlistUrl: string, adFilter = false): HlsCachePlaylist {
  const result: HlsCachePlaylist = { supported: true, endList: false, variants: [], segments: [] }
  let duration: number | undefined
  let variant = false
  let key: HlsCacheDependency | undefined
  let map: HlsCacheDependency[] = []
  const absolute = (uri: string): string | undefined => {
    try {
      const parsed = new URL(uri, playlistUrl)
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || /\{\$/.test(uri)) return undefined
      return parsed.toString()
    } catch { return undefined }
  }
  const attrs = (line: string): Map<string, string> => {
    const values = new Map<string, string>()
    for (const match of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/gi)) {
      values.set(match[1].toUpperCase(), match[2] ?? match[3])
    }
    return values
  }
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines[0] !== '#EXTM3U') result.supported = false
  for (const line of lines) {
    if (line.startsWith('#EXT-X-ENDLIST')) result.endList = true
    if (/^#EXT-X-(?:BYTERANGE|PART(?::|-INF)|PRELOAD-HINT|SKIP|GAP|DEFINE|I-FRAMES-ONLY|SESSION-KEY|CONTENT-STEERING)/i.test(line)) {
      result.supported = false
    }
    if (line.startsWith('#EXTINF:')) {
      if (duration !== undefined) result.supported = false
      duration = Number(line.slice(8).split(',')[0])
      if (!Number.isFinite(duration) || duration <= 0) result.supported = false
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      variant = true
    } else if (line.startsWith('#EXT-X-MEDIA:') && attrs(line).has('URI')) {
      // 独立音轨/字幕需要多条时间轴；目前只缓存单条普通媒体列表。
      result.supported = false
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const values = attrs(line)
      if (values.get('METHOD') === 'NONE') key = undefined
      else {
        const url = absolute(values.get('URI') ?? '')
        if (values.get('METHOD') !== 'AES-128' || !values.get('URI') || !url ||
            (values.has('KEYFORMAT') && values.get('KEYFORMAT') !== 'identity')) result.supported = false
        key = url ? { url, kind: 'key' } : undefined
      }
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const values = attrs(line)
      const url = absolute(values.get('URI') ?? '')
      if (!values.get('URI') || !url || values.has('BYTERANGE')) result.supported = false
      map = [...(key ? [key] : []), ...(url ? [{ url, kind: 'map' as const }] : [])]
    } else if (!line.startsWith('#')) {
      const url = absolute(line)
      if (!url) { result.supported = false; continue }
      if (variant) {
        result.variants.push(url)
        variant = false
      } else if (duration !== undefined) {
        if (/\.m3u8?$/i.test(new URL(url).pathname)) result.supported = false
        if (!adFilter || !isAdUri(url)) {
          const dependencies = [...new Map([...map, ...(key ? [key] : [])].map((item) => [item.url, item])).values()]
          result.segments.push({ url, duration, dependencies })
        }
        duration = undefined
      } else result.supported = false
    }
  }
  if (variant || duration !== undefined || result.segments.length > 100000 ||
      (result.variants.length > 0 && result.segments.length > 0)) result.supported = false
  if (result.variants.length === 0 && (!result.endList || result.segments.length === 0)) result.supported = false
  return result
}


const AD_PATTERNS: RegExp[] = [
  /\/ads?\//i,
  /\/advert/i,
  /(^|\/)(ad|ads|advert|guanggao)[-_]?\d*\./i,
  /\/guanggao\d*/i,
  /\/sponsor\d*\//i,
  /\/dianshi\d*\//i
]

export function isAdUri(uri: string): boolean {
  return AD_PATTERNS.some((p) => p.test(uri))
}

/** 处理播放列表文本 */
export function rewritePlaylist(text: string, options: RewriteOptions): string {
  const { playlistUrl, rewrite, adFilter = false, onSegment, onTagUri } = options
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  let afterExtinf = false
  /** 当前 #EXTINF 声明的分片时长，用于按时间定位分片（拖动进度条预热） */
  let pendingDuration = 0

  for (const rawLine of lines) {
    const line = rawLine.trimEnd()
    const trimmed = line.trim()

    if (!trimmed) {
      continue
    }

    if (trimmed.startsWith('#')) {
      // #EXTINF 后紧跟的 URI 是媒体分片（中间可能隔 #EXT-X-BYTERANGE 等标签）
      if (trimmed.startsWith('#EXTINF')) {
        afterExtinf = true
        pendingDuration = Number(trimmed.slice(8).split(',')[0]) || 0
      }
      out.push(rewriteTagUri(line, playlistUrl, rewrite, onTagUri))
      continue
    }

    // 普通行 = URI（分片或子播放列表）
    let absolute: string
    try {
      absolute = new URL(trimmed, playlistUrl).toString()
    } catch {
      out.push(line)
      afterExtinf = false
      continue
    }

    // 紧跟在 #EXTINF 后的是媒体分片（主列表的变体 URI 前面是 #EXT-X-STREAM-INF）
    const isSegment = afterExtinf
    afterExtinf = false

    if (adFilter && isAdUri(absolute)) {
      // 连同其紧邻的标签一起丢弃（#EXTINF、#EXT-X-DISCONTINUITY 等）
      while (out.length > 0) {
        const last = out[out.length - 1].trim()
        if (
          last.startsWith('#EXTINF') ||
          last.startsWith('#EXT-X-DISCONTINUITY') ||
          last.startsWith('#EXT-X-PROGRAM-DATE-TIME') ||
          last.startsWith('#EXT-X-CUE') ||
          last.startsWith('#EXT-X-DATERANGE') ||
          last.startsWith('#EXT-X-AD')
        ) {
          out.pop()
        } else {
          break
        }
      }
      continue
    }

    if (isSegment) onSegment?.(absolute, pendingDuration)
    pendingDuration = 0
    out.push(rewrite(absolute))
  }

  return out.join('\n') + '\n'
}

/** 改写标签行里 URI="..." 指向的地址（EXT-X-KEY / EXT-X-MAP / EXT-X-MEDIA 等） */
function rewriteTagUri(
  line: string,
  playlistUrl: string,
  rewrite: (absoluteUrl: string) => string,
  onTagUri?: (absoluteUrl: string, kind: TagUriKind) => void
): string {
  const tag = /^#EXT-X-(KEY|MAP|MEDIA|I-FRAME-STREAM-INF|PART|PRELOAD-HINT|RENDITION-REPORT)/i.exec(line.trim())
  if (!tag) return line
  const name = tag[1].toUpperCase()
  const kind: TagUriKind = name === 'KEY' ? 'key' : name === 'MAP' ? 'map' : 'other'
  return line.replace(/URI="([^"]+)"/gi, (match, uri: string) => {
    try {
      const absolute = new URL(uri, playlistUrl).toString()
      onTagUri?.(absolute, kind)
      return `URI="${rewrite(absolute)}"`
    } catch {
      return match
    }
  })
}

/** 判断响应体开头是否为 m3u8 播放列表 */
export function isM3U8Body(chunk: Uint8Array): boolean {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(chunk.subarray(0, 256))
  return head.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U')
}

/**
 * 从 HTML 播放页中提取嵌入的 m3u8 地址。
 * 兼容常见形式：
 *   const vid = 'https://x.com/a/index.m3u8';
 *   {"url":"https:\/\/x.com\/a.m3u8"}   （JSON 转义斜杠）
 *   src: "//x.com/a.m3u8"               （协议相对）
 *   player.load('/play/hls/abc/index.m3u8')  （相对路径）
 * 返回绝对地址；找不到返回 null。
 */
export function extractM3U8FromHtml(html: string, pageUrl: string): string | null {
  // 先归一化 JSON/JS 字符串里的转义斜杠，再扫描候选
  const normalized = html.replace(/\\\//g, '/')

  // 候选串：引号包裹的片段优先；再兜底匹配未加引号的裸地址
  const quoted = /(["'`])([^"'`\s<>]{4,600}?\.m3u8[^"'`\s<>]*?)\1/gi
  const bare = /([^\s"'`<>()]{4,600}?\.m3u8[^\s"'`<>()]*)/gi

  const seen = new Set<string>()
  const tryExtract = (raw: string): string | null => {
    let candidate = raw.trim()
    if (!candidate || seen.has(candidate)) return null
    seen.add(candidate)
    // 常见干扰缀（如 url= 前缀）
    candidate = candidate.replace(/^(?:url|src|vid|video|source)\s*[:=]\s*/i, '')
    if (!candidate.includes('.m3u8')) return null
    try {
      const abs = new URL(candidate, pageUrl)
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return null
      return abs.toString()
    } catch {
      return null
    }
  }

  for (const re of [quoted, bare]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(normalized)) !== null) {
      const result = tryExtract(m[2] ?? m[1] ?? m[0])
      if (result) return result
    }
  }
  return null
}
