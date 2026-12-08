/** LRC 歌词解析与当前行定位（纯函数，便于单测） */

export interface LyricLine {
  /** 秒；-1 表示无时间轴的纯文本行 */
  time: number
  text: string
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g

/**
 * 解析 LRC / 纯文本歌词。
 * - 支持一行多个时间标签、`[offset:xxx]`、常见元信息标签。
 * - 没有时间标签时按普通文本逐行返回，time = -1。
 */
export function parseLrc(raw?: string): LyricLine[] {
  if (!raw) return []
  const text = raw.replace(/\r\n?/g, '\n').trim()
  if (!text) return []

  const offsetMatch = text.match(/\[offset:\s*([+-]?\d+)\s*\]/i)
  const offset = offsetMatch ? Number(offsetMatch[1]) / 1000 : 0

  const lines: LyricLine[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue

    const times: number[] = []
    TIME_TAG.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = TIME_TAG.exec(line)) !== null) {
      const minutes = Number(match[1])
      const seconds = Number(match[2])
      const fractionRaw = match[3] ?? '0'
      const fraction = Number(fractionRaw) / Math.pow(10, fractionRaw.length)
      if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
        times.push(minutes * 60 + seconds + fraction)
      }
    }

    const content = line.replace(TIME_TAG, '').trim()
    if (times.length === 0) {
      // 过滤 [ti:]、[ar:]、[al:]、[by:] 等元信息
      if (/^\[[a-zA-Z#]+:.*\]$/.test(line)) continue
      if (!content) continue
      lines.push({ time: -1, text: content })
      continue
    }
    if (!content) continue
    for (const time of times) {
      lines.push({ time: Math.max(0, time + offset), text: content })
    }
  }

  const synced = lines.filter((l) => l.time >= 0).sort((a, b) => a.time - b.time)
  if (synced.length > 0) return synced
  return lines
}

/** 是否带时间轴 */
export function isSyncedLyrics(lines: LyricLine[]): boolean {
  return lines.some((line) => line.time >= 0)
}

/** 当前播放位置对应的歌词行；无匹配返回 -1 */
export function activeLyricIndex(lines: LyricLine[], position: number): number {
  if (lines.length === 0) return -1
  if (!isSyncedLyrics(lines)) return -1
  let low = 0
  let high = lines.length - 1
  let answer = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (lines[mid].time <= position + 0.15) {
      answer = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return answer
}
