import type { MusicTrack, OnlineProvider } from '../types'
import { isAbortError, throwIfAborted } from '../onlineRequest'
import { errorMessage, normalizeForMatch } from './text'
import type { MusicSourceAdapter, SourceRequester } from './types'
import { getMusicSourceAdapter, DEFAULT_MUSIC_SOURCE_KEYS } from './index'

export interface SourceSearchOutcome {
  source: string
  tracks: MusicTrack[]
  count: number
  ms: number
  error: string | null
  tracksResult: MusicTrack[]
}

export interface SearchAllSourcesOptions {
  sourceKeys?: OnlineProvider[]
  limit?: number
  signal?: AbortSignal
  onSourceResult?: (outcome: SourceSearchOutcome) => void
  /** 单源超时毫秒数，默认 12000（测试可传更短值或用 fake timers）。 */
  timeoutMs?: number
  /** 可选：覆盖单个源的适配器，便于注入测试替身。 */
  adapters?: Partial<Record<OnlineProvider, MusicSourceAdapter>>
  /** 可选：传给默认适配器的请求器 DI。 */
  requester?: SourceRequester
}

export interface SearchAllSourcesResult {
  keyword: string
  sources: Record<string, SourceSearchOutcome>
  total: number
}

const LOW_PRIORITY_WORDS = ['伴奏', '翻唱', 'cover', 'karaoke', 'ktv', '纯音乐'] as const

type ScoreTuple = [number, number, number, number, number, number]

function compareScoreDesc(a: ScoreTuple, b: ScoreTuple): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return b[i] - a[i]
  }
  return 0
}

/**
 * 移植 MusicDock search.py 的 _rerank（稳定排序）：
 * (exact, -penalty, all_tokens, title_hits, matched, lossless)。
 * 无空格中文 query 保持整词 token（不按单字切碎），整词直接参与 exact / title_hits / matched。
 */
export function rerankTracks(tracks: MusicTrack[], keyword: string): MusicTrack[] {
  const target = normalizeForMatch(keyword)
  if (!target) return tracks.slice()

  const spaceTokens = keyword
    .split(/\s+/)
    .map((part) => normalizeForMatch(part))
    .filter(Boolean)
  // 无空格（如纯中文歌名）时保留整词；有空格时按词切分并附加上下文整词匹配在 haystack 中体现
  const tokens = spaceTokens.length > 0 ? spaceTokens : [target]

  const scored = tracks.map((track, index) => {
    const title = normalizeForMatch(track.title)
    const artists = normalizeForMatch(track.artist)
    const haystack = `${title}${artists}`
    const matched = tokens.reduce(
      (count, token) => count + (token && haystack.includes(token) ? 1 : 0),
      0
    )
    const titleHits = tokens.reduce(
      (count, token) => count + (token && title.includes(token) ? 1 : 0),
      0
    )
    // 无空格整词匹配 / 标题与关键词完全一致（也兼容“歌名 歌手”连写时标题完全等于其中一段核心词）
    const exact = title === target || (tokens.length === 1 && title === tokens[0]) ? 1 : 0
    const allTokens = tokens.length > 0 && matched === tokens.length ? 1 : 0
    const penalty = LOW_PRIORITY_WORDS.some((word) => title.includes(word)) ? 1 : 0
    const lossless =
      track.quality === 'flac' ||
      (track.quality === undefined && (track.tags ?? []).some((tag) => /flac/i.test(tag)))
        ? 1
        : 0
    const score: ScoreTuple = [exact, -penalty, allTokens, titleHits, matched, lossless]
    return { track, index, score }
  })

  scored.sort((a, b) => {
    const cmp = compareScoreDesc(a.score, b.score)
    return cmp !== 0 ? cmp : a.index - b.index
  })
  return scored.map((entry) => entry.track)
}

/** 同一 id 去重；不同 provider 的 id 前缀不同，跨源结果都会保留。 */
export function dedupeTracks(tracks: MusicTrack[]): MusicTrack[] {
  const seen = new Set<string>()
  const result: MusicTrack[] = []
  for (const track of tracks) {
    if (!track) continue
    const key = track.id || `${track.provider ?? ''}:${track.providerId ?? ''}:${track.title}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(track)
  }
  return result
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('请求已取消', 'AbortError')
  const error = new Error('请求已取消')
  error.name = 'AbortError'
  return error
}

/**
 * 多源并发聚合搜索（逐源流式回调）：
 * - 单源 12s 超时（内部 AbortController），父 signal abort 立即中止所有源并让整体 reject AbortError；
 * - 单源失败/超时只记录到该源 outcome，绝不 reject 整体；
 * - 每完成一个源立刻调用 onSourceResult。
 */
export async function searchAllSources(
  keyword: string,
  options: SearchAllSourcesOptions = {}
): Promise<SearchAllSourcesResult> {
  const signal = options.signal
  throwIfAborted(signal)

  const rawKeys = options.sourceKeys
  const candidateKeys: OnlineProvider[] =
    rawKeys === undefined ? [...DEFAULT_MUSIC_SOURCE_KEYS] : Array.from(new Set(rawKeys))

  const limit = Math.max(1, Math.min(30, Math.floor(Number(options.limit) || 12)))
  const timeoutMs = Math.max(1, Math.floor(Number(options.timeoutMs) || 12_000))

  const resolvedEntries = candidateKeys
    .map((key) => {
      const override = options.adapters?.[key]
      const adapter =
        override ??
        (options.requester
          ? getMusicSourceAdapter(key, { requester: options.requester })
          : getMusicSourceAdapter(key))
      return adapter ? { key: String(key), adapter } : null
    })
    .filter((entry): entry is { key: string; adapter: MusicSourceAdapter } => Boolean(entry))

  const outcomes: Record<string, SourceSearchOutcome> = {}
  if (resolvedEntries.length === 0) {
    return { keyword, sources: outcomes, total: 0 }
  }

  const runOne = async (
    sourceKey: string,
    adapter: MusicSourceAdapter
  ): Promise<SourceSearchOutcome> => {
    const started = Date.now()
    const sourceController = new AbortController()
    let timedOut = false

    const onParentAbort = (): void => {
      try {
        sourceController.abort(signal?.reason)
      } catch {
        sourceController.abort()
      }
    }
    if (signal) {
      if (signal.aborted) onParentAbort()
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }

    const timeoutReason = new Error('搜索超时')
    timeoutReason.name = 'TimeoutError'
    const timer = setTimeout(() => {
      timedOut = true
      sourceController.abort(timeoutReason)
    }, timeoutMs)

    let rejectOnSourceAbort!: (reason: unknown) => void
    const sourceAborted = new Promise<never>((_resolve, reject) => {
      rejectOnSourceAbort = reject
    })
    const onSourceAbort = (): void => {
      rejectOnSourceAbort(sourceController.signal.reason ?? timeoutReason)
    }
    sourceController.signal.addEventListener('abort', onSourceAbort, { once: true })

    try {
      throwIfAborted(signal)
      if (sourceController.signal.aborted) throw sourceController.signal.reason
      const rawTracks = await Promise.race([
        Promise.resolve().then(() =>
          adapter.search(keyword, { signal: sourceController.signal, limit })
        ),
        sourceAborted
      ])
      throwIfAborted(signal)
      const unique = dedupeTracks(Array.isArray(rawTracks) ? rawTracks : [])
      const ranked = rerankTracks(unique, keyword).slice(0, limit)
      const ms = Date.now() - started
      return {
        source: sourceKey,
        tracks: ranked,
        count: ranked.length,
        ms,
        error: null,
        tracksResult: ranked
      }
    } catch (error) {
      // 外部 signal abort 时整体抛 AbortError，不当成单源 error
      if (signal?.aborted) {
        if (signal.reason !== undefined && isAbortError(signal.reason)) throw signal.reason
        throw createAbortError()
      }
      const ms = timedOut ? Math.max(0, Date.now() - started) : Date.now() - started
      const message = timedOut ? '搜索超时' : errorMessage(error)
      return {
        source: sourceKey,
        tracks: [],
        count: 0,
        ms,
        error: message,
        tracksResult: []
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onParentAbort)
      sourceController.signal.removeEventListener('abort', onSourceAbort)
    }
  }

  const tasks = resolvedEntries.map(({ key, adapter }) =>
    runOne(key, adapter).then((outcome) => {
      if (signal?.aborted) return
      outcomes[key] = outcome
      try {
        options.onSourceResult?.(outcome)
      } catch {
        // 回调方异常不能影响搜索聚合
      }
    })
  )

  await Promise.all(tasks)
  throwIfAborted(signal)
  const total = Object.values(outcomes).reduce((sum, item) => sum + item.count, 0)
  return { keyword, sources: outcomes, total }
}
