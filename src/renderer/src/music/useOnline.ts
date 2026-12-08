import { useCallback, useEffect, useRef, useState } from 'react'
import type { MusicTrack } from './types'
import {
  fetchAudiusTrending,
  fetchFullTracks,
  fetchNeteasePlaylist,
  fetchRadioStations,
  searchArchive,
  searchAudius,
  searchFlac,
  searchFullTracks,
  searchItunes,
  searchNetease,
  searchOpenverse,
  searchWikimedia,
  type ArchiveCollectionId,
  type AudiusTime,
  type ItunesStore
} from './online'

export interface OnlineListState {
  tracks: MusicTrack[]
  loading: boolean
  error: string
  reload: () => void
}

export interface RadioListState extends OnlineListState {
  page: number
  hasMore: boolean
  nextPage: () => void
}

export interface PagedOnlineState extends OnlineListState {
  page: number
  hasMore: boolean
  nextPage: () => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbort(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError'
}

export function useDebouncedValue<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function useAudiusTrending(
  genre: string,
  time: AudiusTime,
  limit = 12
): OnlineListState {
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    setTracks([])
    const force = forceRef.current
    forceRef.current = false

    void fetchAudiusTrending({ genre, time, limit, signal: controller.signal, force })
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [genre, time, limit, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((value) => value + 1)
  }, [])

  return { tracks, loading, error, reload }
}

export function useAudiusSearch(query: string, limit = 25): OnlineListState {
  const keyword = useDebouncedValue(query, 380).trim()
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    if (keyword.length < 2) {
      setTracks([])
      setLoading(false)
      setError('')
      return
    }
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    setTracks([])
    const force = forceRef.current
    forceRef.current = false

    void searchAudius(keyword, { limit, signal: controller.signal, force })
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [keyword, limit, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((value) => value + 1)
  }, [])

  return { tracks, loading, error, reload }
}

/** 整曲推荐：空关键词混排 Audius / CC / 现场档案；有关键词时并行搜索 Audius 与 CC */
export function useFullTracks(query: string, enabled = true): OnlineListState {
  const keyword = useDebouncedValue(query, 420).trim()
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    setTracks([])
    const force = forceRef.current
    forceRef.current = false
    const load =
      keyword.length >= 2
        ? searchFullTracks(keyword, { signal: controller.signal, force })
        : fetchFullTracks({ signal: controller.signal, force })

    void load
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [keyword, tick, enabled])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((value) => value + 1)
  }, [])

  return { tracks, loading, error, reload }
}

export function useItunesSearch(
  query: string,
  store: ItunesStore,
  limit = 25
): OnlineListState {
  const keyword = useDebouncedValue(query, 380).trim()
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    if (!keyword) {
      setTracks([])
      setLoading(false)
      setError('')
      return
    }
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    setTracks([])
    const force = forceRef.current
    forceRef.current = false

    void searchItunes(keyword, { store, limit, signal: controller.signal, force })
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [keyword, store, limit, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((value) => value + 1)
  }, [])

  return { tracks, loading, error, reload }
}

export function useRadioStations(options: {
  country: string
  tag: string
  name: string
  limit?: number
}): RadioListState {
  const { country, tag, name, limit = 60 } = options
  const keyword = useDebouncedValue(name, 420).trim()
  const filterKey = `${country}:${tag}:${keyword}`
  const [appliedFilter, setAppliedFilter] = useState(filterKey)
  const [page, setPage] = useState(0)
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    // 筛选条件变化时先归零，避免用旧页码请求新条件
    if (appliedFilter !== filterKey) {
      setAppliedFilter(filterKey)
      setPage(0)
      return
    }

    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    setTracks([])
    const force = forceRef.current
    forceRef.current = false

    void fetchRadioStations({
      country,
      tag,
      name: keyword,
      limit,
      offset: page * limit,
      signal: controller.signal,
      force
    })
      .then((result) => {
        if (disposed || controller.signal.aborted) return
        setTracks(result.tracks)
        setHasMore(result.rawCount >= limit)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [appliedFilter, filterKey, country, tag, keyword, limit, page, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((value) => value + 1)
  }, [])

  const nextPage = useCallback(() => {
    setPage((value) => (hasMore ? value + 1 : 0))
  }, [hasMore])

  return { tracks, loading, error, reload, page, hasMore, nextPage }
}

/**
 * 带“换一批”的分页在线源。key 变化时自动回到第一页；
 * enabled 用于避免未打开的分页提前消耗 Openverse 等匿名额度。
 */
function usePagedTracks(
  key: string,
  enabled: boolean,
  load: (page: number, signal: AbortSignal, force: boolean) => Promise<MusicTrack[]>,
  limit: number
): PagedOnlineState {
  const loadRef = useRef(load)
  loadRef.current = load
  const [appliedKey, setAppliedKey] = useState(key)
  const [page, setPage] = useState(0)
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    if (appliedKey !== key) {
      setAppliedKey(key)
      setPage(0)
      return
    }

    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    setTracks([])
    const force = forceRef.current
    forceRef.current = false

    void loadRef
      .current(page, controller.signal, force)
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setHasMore(list.length >= limit)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [appliedKey, key, enabled, page, limit, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((value) => value + 1)
  }, [])

  const nextPage = useCallback(() => {
    setPage((value) => (hasMore ? value + 1 : 0))
  }, [hasMore])

  return { tracks, loading, error, reload, page, hasMore, nextPage }
}

export function useOpenverse(
  query: string,
  options: { limit?: number; enabled?: boolean } = {}
): PagedOnlineState {
  const { limit = 20, enabled = true } = options
  const keyword = useDebouncedValue(query, 600).trim()
  return usePagedTracks(
    `openverse:${keyword}`,
    enabled,
    (page, signal, force) => searchOpenverse(keyword, { page: page + 1, limit, signal, force }),
    limit
  )
}

export function useArchive(
  collection: ArchiveCollectionId,
  query: string,
  options: { limit?: number; enabled?: boolean } = {}
): PagedOnlineState {
  const { limit = 24, enabled = true } = options
  const keyword = useDebouncedValue(query, 450).trim()
  return usePagedTracks(
    `archive:${collection}:${keyword}`,
    enabled,
    (page, signal, force) =>
      searchArchive(collection, keyword, { page: page + 1, limit, signal, force }),
    limit
  )
}

export function useWikimedia(
  query: string,
  options: { limit?: number; enabled?: boolean } = {}
): PagedOnlineState {
  const { limit = 24, enabled = true } = options
  const keyword = useDebouncedValue(query, 500).trim()
  return usePagedTracks(
    `commons:${keyword}`,
    enabled,
    (page, signal, force) => searchWikimedia(keyword, { page: page + 1, limit, signal, force }),
    limit
  )
}

export function useNeteasePlaylist(
  boardId: string,
  options: { enabled?: boolean } = {}
): OnlineListState {
  const { enabled = true } = options
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    if (!enabled || !boardId) return
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    const force = forceRef.current
    forceRef.current = false

    void fetchNeteasePlaylist(boardId, { signal: controller.signal, force })
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [boardId, enabled, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((prev) => prev + 1)
  }, [])

  return { tracks, loading, error, reload }
}

export function useNeteaseSearch(
  query: string,
  options: { enabled?: boolean } = {}
): OnlineListState {
  const { enabled = true } = options
  const keyword = useDebouncedValue(query, 400).trim()
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    if (!enabled || !keyword) {
      setTracks([])
      setLoading(false)
      setError('')
      return
    }
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    const force = forceRef.current
    forceRef.current = false

    void searchNetease(keyword, { signal: controller.signal, force })
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [keyword, enabled, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((prev) => prev + 1)
  }, [])

  return { tracks, loading, error, reload }
}

export function useFlacSearch(
  query: string,
  options: { enabled?: boolean } = {}
): OnlineListState {
  const { enabled = true } = options
  const keyword = useDebouncedValue(query, 400).trim()
  const [tracks, setTracks] = useState<MusicTrack[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const forceRef = useRef(false)

  useEffect(() => {
    if (!enabled || !keyword) {
      setTracks([])
      setLoading(false)
      setError('')
      return
    }
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError('')
    const force = forceRef.current
    forceRef.current = false

    void searchFlac(keyword, { signal: controller.signal, force })
      .then((list) => {
        if (disposed || controller.signal.aborted) return
        setTracks(list)
        setError('')
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted || isAbort(reason)) return
        setError(messageOf(reason))
      })
      .finally(() => {
        if (!disposed && !controller.signal.aborted) setLoading(false)
      })

    return () => {
      disposed = true
      controller.abort()
    }
  }, [keyword, enabled, tick])

  const reload = useCallback(() => {
    forceRef.current = true
    setTick((prev) => prev + 1)
  }, [])

  return { tracks, loading, error, reload }
}
