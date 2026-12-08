/** M3U / M3U8(EXTM3U) IPTV 播放列表解析 —— 纯函数 */

export interface ParsedChannel {
  name: string
  url: string
  group: string
  logo?: string
  tvgId?: string
  userAgent?: string
  referrer?: string
}

const ATTR_RE = /([\w-]+)="([^"]*)"/g

export function parseM3U(text: string): ParsedChannel[] {
  const lines = text.split(/\r?\n/)
  const channels: ParsedChannel[] = []

  let pendingName: string | null = null
  let pendingAttrs: Record<string, string> = {}
  let pendingGroup = ''
  let pendingUa: string | undefined
  let pendingRef: string | undefined

  const reset = (): void => {
    pendingName = null
    pendingAttrs = {}
    pendingGroup = ''
    pendingUa = undefined
    pendingRef = undefined
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('#EXTINF')) {
      pendingAttrs = {}
      let m: RegExpExecArray | null
      ATTR_RE.lastIndex = 0
      while ((m = ATTR_RE.exec(line)) !== null) {
        pendingAttrs[m[1].toLowerCase()] = m[2]
      }
      const comma = line.lastIndexOf(',')
      pendingName = comma >= 0 ? line.slice(comma + 1).trim() : ''
      pendingGroup =
        pendingAttrs['group-title'] || pendingAttrs['group'] || pendingAttrs['tvg-group'] || ''
      continue
    }

    if (line.startsWith('#EXTGRP:')) {
      pendingGroup = line.slice('#EXTGRP:'.length).trim()
      continue
    }

    if (line.startsWith('#EXTVLCOPT:')) {
      const value = line.slice('#EXTVLCOPT:'.length).trim()
      const eq = value.indexOf('=')
      if (eq > 0) {
        const key = value.slice(0, eq).toLowerCase()
        const val = value.slice(eq + 1).trim()
        if (key === 'http-user-agent') pendingUa = val
        if (key === 'http-referrer' || key === 'http-referer') pendingRef = val
      }
      continue
    }

    if (line.startsWith('#')) continue

    // URL 行
    if (pendingName !== null) {
      channels.push({
        name: pendingName || line,
        url: line,
        group: pendingGroup || '未分组',
        logo: pendingAttrs['tvg-logo'] || pendingAttrs['logo'] || undefined,
        tvgId: pendingAttrs['tvg-id'] || undefined,
        userAgent: pendingUa,
        referrer: pendingRef
      })
      reset()
    } else {
      // 没有 EXTINF 头的裸 URL 行（部分 txt 源）
      channels.push({ name: line, url: line, group: '未分组' })
    }
  }

  return channels
}
