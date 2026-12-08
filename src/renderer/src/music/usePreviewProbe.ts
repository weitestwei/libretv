import { useEffect, useRef, useState } from 'react'
import type { MusicTrack } from './types'

/**
 * 网易云公共聚合接口无法区分免费曲与 VIP 曲：VIP 曲目的播放地址是
 * 30~45 秒试听片段。这里用 <audio preload="metadata"> 轻量探测真实时长
 * （只读元数据，不整曲下载），把试听曲目标出来，并在列表里优先展示完整曲目。
 */

const CACHE_KEY = 'libretv.music.preview.v1'
/** 一次最多探测多少首（只探测当前列表靠前的曲目） */
const MAX_PROBES = 16
const CONCURRENCY = 4
const PROBE_TIMEOUT = 9000
/** 短于这个时长视为试听片段 */
const PREVIEW_MAX_SECONDS = 65

type DurationMap = Record<string, number>

function loadCache(): DurationMap {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: DurationMap = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && value > 0) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function saveCache(cache: DurationMap): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
  } catch {
    // 存储已满时忽略，探测结果只影响本次展示
  }
}

function probeDuration(url: string, signal: AbortSignal): Promise<number> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(0)
      return
    }
    const audio = new Audio()
    audio.preload = 'metadata'
    let settled = false
    const finish = (value: number): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      audio.onloadedmetadata = null
      audio.onerror = null
      try {
        audio.removeAttribute('src')
        audio.load()
      } catch {
        /* ignore */
      }
      resolve(value)
    }
    const onAbort = (): void => finish(0)
    const timer = window.setTimeout(() => finish(0), PROBE_TIMEOUT)
    signal.addEventListener('abort', onAbort)
    audio.onloadedmetadata = () => {
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0
      finish(duration)
    }
    audio.onerror = () => finish(0)
    try {
      audio.src = url
    } catch {
      finish(0)
    }
  })
}

async function runPool<T>(items: T[], concurrency: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++]
        await task(item)
      }
    })
  )
}

export interface PreviewProbeState {
  /** 已探测到的真实时长（秒） */
  durations: DurationMap
  /** 确认为试听片段的曲目 id */
  previewIds: Set<string>
  /** 探测失败的曲目 id（网络不可达 / 地址失效） */
  failedIds: Set<string>
  /** 连续多首探测失败且无一成功：大概率是音频 CDN 被当前网络拦截 */
  unreachable: boolean
  probing: boolean
}

export function usePreviewProbe(tracks: MusicTrack[], enabled = true): PreviewProbeState {
  const [durations, setDurations] = useState<DurationMap>(() => loadCache())
  const [previewIds, setPreviewIds] = useState<Set<string>>(() => {
    const cache = loadCache()
    return new Set(
      Object.entries(cache)
        .filter(([, duration]) => duration > 0 && duration < PREVIEW_MAX_SECONDS)
        .map(([id]) => id)
    )
  })
  const [probing, setProbing] = useState(false)
  const [failedIds, setFailedIds] = useState<Set<string>>(() => new Set())
  const [unreachable, setUnreachable] = useState(false)
  const cacheRef = useRef<DurationMap>(durations)
  const probingRef = useRef<Set<string>>(new Set())
  const failedRef = useRef<Set<string>>(new Set())
  const successRef = useRef(0)
  const unreachableRef = useRef(false)

  useEffect(() => {
    if (!enabled) return
    const candidates = tracks
      .filter((track) => track.provider === 'netease' && track.url && !track.radio)
      .filter((track) => !cacheRef.current[track.id] && !probingRef.current.has(track.id))
      .slice(0, MAX_PROBES)
    if (candidates.length === 0) return

    const controller = new AbortController()
    let active = true
    setProbing(true)
    failedRef.current = new Set()
    successRef.current = 0
    unreachableRef.current = false
    setFailedIds(new Set())
    setUnreachable(false)
    for (const track of candidates) probingRef.current.add(track.id)

    const markFailed = (trackId: string): void => {
      if (!active || unreachableRef.current) return
      failedRef.current.add(trackId)
      setFailedIds(new Set(failedRef.current))
      // 首批并发全部失败且没有一首成功：基本可以判定 CDN 被网关拦截
      if (failedRef.current.size >= CONCURRENCY && successRef.current === 0) {
        unreachableRef.current = true
        setUnreachable(true)
        controller.abort()
      }
    }

    const apply = (trackId: string, duration: number): void => {
      if (!active) return
      if (duration <= 0) {
        markFailed(trackId)
        return
      }
      successRef.current += 1
      const next = { ...cacheRef.current, [trackId]: duration }
      cacheRef.current = next
      saveCache(next)
      setDurations(next)
      if (duration < PREVIEW_MAX_SECONDS) {
        setPreviewIds((current) => {
          if (current.has(trackId)) return current
          const updated = new Set(current)
          updated.add(trackId)
          return updated
        })
      }
    }

    void runPool(candidates, CONCURRENCY, async (track) => {
      const duration = await probeDuration(track.url as string, controller.signal)
      apply(track.id, duration)
    }).finally(() => {
      for (const track of candidates) probingRef.current.delete(track.id)
      if (active) setProbing(false)
    })

    return () => {
      active = false
      controller.abort()
    }
    // tracks 引用每次渲染都可能变化，按 id 列表判断是否需要重新探测
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tracks.map((track) => track.id).join('|')])

  return { durations, previewIds, failedIds, unreachable, probing }
}
