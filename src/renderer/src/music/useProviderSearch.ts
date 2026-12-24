import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MusicTrack, OnlineProvider } from './types'
import { isAbortError } from './onlineRequest'
import {
  dedupeTracks,
  rerankTracks,
  searchAllSources
} from './providers/search'
import { errorMessage } from './providers/text'

export interface ProviderSourceState {
  loading: boolean
  tracks: MusicTrack[]
  error: string
  ms: number
  done: boolean
}

export interface UseProviderSearchOptions {
  sourceKeys: OnlineProvider[]
  limit?: number
  enabled?: boolean
}

export interface UseProviderSearchResult {
  /** 已防抖 350ms 的关键词（trim 后） */
  keyword: string
  /** 已到达源结果合并 + dedupeTracks + rerankTracks(keyword) */
  tracks: MusicTrack[]
  sources: Record<string, ProviderSourceState>
  /** 是否还有未完成的源 */
  loading: boolean
  total: number
  reload: () => void
}

export const PROVIDER_SEARCH_DEBOUNCE_MS = 350
export const MIN_PROVIDER_KEYWORD_LENGTH = 1

/** 纯函数：把各源状态里的 tracks 合并、按 id 去重并按关键词重排。 */
export function combineProviderTracks(
  sources: Record<string, Pick<ProviderSourceState, 'tracks'>>,
  keyword: string
): MusicTrack[] {
  const lists: MusicTrack[][] = []
  for (const key of Object.keys(sources)) {
    const list = sources[key]?.tracks
    if (Array.isArray(list) && list.length > 0) lists.push(list)
  }
  const merged = dedupeTracks(lists.flat())
  return rerankTracks(merged, keyword)
}

/** 别名导出，方便测试与调用方按语义选用。 */
export const mergeProviderTracks = combineProviderTracks

export function buildInitialProviderSources(
  keys: readonly string[],
  loading = true
): Record<string, ProviderSourceState> {
  const result: Record<string, ProviderSourceState> = {}
  for (const key of keys) {
    result[key] = { loading, tracks: [], error: '', ms: 0, done: !loading }
  }
  return result
}

/** 纯函数：把单个源的流式回调结果合并进 sources 状态。 */
export function applyProviderSourceOutcome(
  prev: Record<string, ProviderSourceState>,
  outcome: { source: string; tracks: MusicTrack[]; error?: string | null; ms: number }
): Record<string, ProviderSourceState> {
  const next: Record<string, ProviderSourceState> = { ...prev }
  next[outcome.source] = {
    loading: false,
    tracks: Array.isArray(outcome.tracks) ? outcome.tracks : [],
    error: outcome.error ?? '',
    ms: outcome.ms,
    done: true
  }
  return next
}

function isActiveSearch(keyword: string, sourceKeys: readonly OnlineProvider[], enabled: boolean): boolean {
  return enabled && keyword.trim().length >= MIN_PROVIDER_KEYWORD_LENGTH && sourceKeys.length > 0
}

export function useProviderSearch(
  query: string,
  options: UseProviderSearchOptions
): UseProviderSearchResult {
  const { enabled = true, limit } = options
  const sourceKeys = options.sourceKeys
  const sourceKeysRef = useRef(sourceKeys)
  sourceKeysRef.current = sourceKeys
  const sourceKeysKey = sourceKeys.join(',')

  const [keyword, setKeyword] = useState(() => query.trim())
  const [tick, setTick] = useState(0)
  const [sources, setSources] = useState<Record<string, ProviderSourceState>>(() =>
    isActiveSearch(query.trim(), sourceKeys, enabled)
      ? buildInitialProviderSources(sourceKeys, true)
      : {}
  )

  useEffect(() => {
    const timer = setTimeout(() => {
      setKeyword(query.trim())
    }, PROVIDER_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    const keys = sourceKeysRef.current.filter(
      (key, index, arr) => key && arr.indexOf(key) === index
    )

    if (!isActiveSearch(keyword, keys, enabled)) {
      setSources({})
      return
    }

    const controller = new AbortController()
    let disposed = false
    setSources(buildInitialProviderSources(keys, true))

    void searchAllSources(keyword, {
      sourceKeys: keys,
      limit,
      signal: controller.signal,
      onSourceResult: (outcome) => {
        if (disposed || controller.signal.aborted) return
        setSources((prev) =>
          outcome.source in prev ? applyProviderSourceOutcome(prev, outcome) : prev
        )
      }
    })
      .then(() => {
        if (disposed || controller.signal.aborted) return
        setSources((prev) => {
          let changed = false
          const next: Record<string, ProviderSourceState> = {}
          for (const [key, state] of Object.entries(prev)) {
            if (state.loading || !state.done) {
              changed = true
              next[key] = { ...state, loading: false, done: true }
            } else {
              next[key] = state
            }
          }
          return changed ? next : prev
        })
      })
      .catch((error) => {
        if (disposed) return
        if (isAbortError(error) || controller.signal.aborted) {
          // 外部取消（非 effect 卸载）时不残留 loading=true
          setSources((prev) => {
            let changed = false
            const next: Record<string, ProviderSourceState> = {}
            for (const [key, state] of Object.entries(prev)) {
              if (state.loading) {
                changed = true
                next[key] = { ...state, loading: false, done: true }
              } else {
                next[key] = state
              }
            }
            return changed ? next : prev
          })
          return
        }
        const message = errorMessage(error)
        setSources((prev) => {
          const next: Record<string, ProviderSourceState> = {}
          for (const [key, state] of Object.entries(prev)) {
            next[key] = state.loading
              ? { ...state, loading: false, error: state.error || message, done: true }
              : state
          }
          return next
        })
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [keyword, sourceKeysKey, enabled, limit, tick])

  const reload = useCallback(() => {
    setTick((value) => value + 1)
  }, [])

  const tracks = useMemo(() => combineProviderTracks(sources, keyword), [sources, keyword])
  const loading = useMemo(
    () =>
      isActiveSearch(keyword, sourceKeys, enabled) &&
      Object.values(sources).some((state) => state.loading),
    [sources, keyword, enabled, sourceKeysKey]
  )

  return {
    keyword,
    tracks,
    sources,
    loading,
    total: tracks.length,
    reload
  }
}
