/**
 * 音乐数据持久化：
 * - localStorage：歌单、收藏、最近播放、音量等小体积元数据
 * - IndexedDB：本地导入的音频与封面 Blob
 *
 * 桌面 Electron 与安卓 WebView 都支持这两套 API，因此无需原生改动。
 */
import type {
  MusicPlaylist,
  MusicRecent,
  MusicSession,
  MusicTrack,
  PersistedMusic,
  RepeatMode
} from './types'
import { isLazyResolveProvider, isOnlineProvider } from './types'

const STORAGE_KEY = 'libretv.music.v1'
/** 播放位置小键：仅会话（曲目/队列/进度），高频节流写入，避免每 5 秒重序列化含歌词的曲库主包 */
const SESSION_KEY = 'libretv.music.session.v1'
const DB_NAME = 'libretv-music'
const STORE_NAME = 'assets'
const DB_VERSION = 1
const MAX_ONLINE_TRACKS = 500

export const DEFAULT_PERSISTED: PersistedMusic = {
  version: 1,
  userTracks: [],
  onlineTracks: [],
  playlists: [],
  favorites: [],
  recents: [],
  volume: 0.82,
  rate: 1,
  repeat: 'all',
  shuffle: false,
  session: null,
  seeded: false
}

// ==================== localStorage ====================

/** 小键会话的 updatedAt 用于与主包 session 做新旧择一，避免旧主包覆盖更新进度 */
function loadSessionKey(): MusicSession | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    return sanitizeSession(JSON.parse(raw))
  } catch {
    return null
  }
}

/** 仅写播放位置小键（同步、体积极小）；调用方已做节流，这里不另加防抖 */
export function savePlaybackSession(session: MusicSession): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        currentId: session.currentId,
        queue: session.queue.slice(0, 500),
        position: session.position,
        updatedAt: session.updatedAt
      })
    )
  } catch {
    /* 配额不足时忽略：主包 session 兜底 */
  }
}

export function loadPersisted(): PersistedMusic {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_PERSISTED }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const value = raw ? sanitize(JSON.parse(raw)) : { ...DEFAULT_PERSISTED }
    const keySession = loadSessionKey()
    // 小键比主包 session 新时以小键为准；旧版本（无小键）行为不变
    if (keySession && (!value.session || keySession.updatedAt >= value.session.updatedAt)) {
      value.session = keySession
      value.onlineTracks = limitOnlineTracks(value)
    }
    return value
  } catch {
    return { ...DEFAULT_PERSISTED }
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pending: PersistedMusic | null = null

/** 250ms 防抖写入，避免拖动进度条时频繁序列化 */
export function schedulePersist(value: PersistedMusic): void {
  pending = value
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    flushPersist()
  }, 250)
}

export function flushPersist(): void {
  if (!pending) return
  const value = pending
  pending = null
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...value, onlineTracks: limitOnlineTracks(value) })
    )
    // 主包落盘时把其 session 同步进小键并对齐时间戳，避免合并逻辑误判小键更新
    if (value.session) savePlaybackSession({ ...value.session, updatedAt: Date.now() })
  } catch {
    /* 配额不足时静默失败：音频本身在 IndexedDB，元数据丢失影响有限 */
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushPersist)
}

// ==================== 校验 ====================

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function sanitizeFlacMeta(raw: unknown): MusicTrack['flacMeta'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const item = raw as Record<string, unknown>
  const meta: NonNullable<MusicTrack['flacMeta']> = {
    time:
      typeof item.time === 'number' && Number.isFinite(item.time)
        ? item.time
        : asString(item.time),
    sign: asString(item.sign),
    bitrate: asString(item.bitrate),
    format: asString(item.format)
  }
  if (Array.isArray(item.minfo)) {
    meta.minfo = []
    for (const rawEntry of item.minfo) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue
      const entry = rawEntry as Record<string, unknown>
      const level = asString(entry.level)
      const bitrate = asString(entry.bitrate)
      const format = asString(entry.format)
      if (!level || !bitrate || !format) continue
      meta.minfo.push({ level, bitrate, format, size: asString(entry.size) })
    }
  }
  return Object.values(meta).some((value) => value !== undefined) ? meta : undefined
}

function sanitizeProviderMeta(raw: unknown): MusicTrack['providerMeta'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 24)) {
    if (!key || key.length > 48) continue
    if (typeof value === 'string' && value.length <= 1024) out[key] = value
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
  }
  return Object.keys(out).length ? out : undefined
}

function sanitizeAudioChoices(raw: unknown): MusicTrack['audioChoices'] {
  if (!Array.isArray(raw)) return undefined
  const out: NonNullable<MusicTrack['audioChoices']> = []
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const url = asString(entry.url)
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) continue
    const q = entry.quality
    out.push({
      url,
      ext: asString(entry.ext) ?? 'mp3',
      quality: q === 'flac' || q === '320k' || q === '192k' || q === '128k' ? q : 'unknown',
      bitrate: typeof entry.bitrate === 'number' ? entry.bitrate : undefined,
      size: typeof entry.size === 'number' ? entry.size : undefined
    })
  }
  return out.length ? out : undefined
}

function sanitizeTrack(raw: unknown): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = asString(item.id)
  const title = asString(item.title)
  if (!id || !title) return null
  const source =
    item.source === 'local' ||
    item.source === 'url' ||
    item.source === 'radio' ||
    item.source === 'online'
      ? item.source
      : 'url'
  const provider = isOnlineProvider(item.provider) ? item.provider : undefined
  const providerId = asString(item.providerId)
  const url = asString(item.url)
  const blobKey = asString(item.blobKey)
  if (source === 'local' && !blobKey) return null
  // 支持懒解析的音源在首次播放时凭稳定 providerId/providerMeta 恢复地址
  const resolvable = Boolean(
    providerId && (
      provider === 'archive' ||
      provider === 'flac' ||
      isLazyResolveProvider(provider)
    )
  )
  if (source !== 'local' && !url && !resolvable) return null
  return {
    id,
    title,
    artist: asString(item.artist) ?? '未知歌手',
    album: asString(item.album),
    duration: Math.max(0, asNumber(item.duration)),
    cover: asString(item.cover),
    coverKey: asString(item.coverKey),
    gradient: typeof item.gradient === 'number' ? item.gradient : undefined,
    source,
    url,
    blobKey,
    lyrics: typeof item.lyrics === 'string' ? item.lyrics : undefined,
    provider,
    providerId,
    preview: Boolean(item.preview),
    downloadable: Boolean(item.downloadable),
    externalUrl: asString(item.externalUrl),
    license: asString(item.license),
    licenseUrl: asString(item.licenseUrl),
    customSourceId: asString(item.customSourceId),
    radio: Boolean(item.radio),
    description: asString(item.description),
    tags: Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 8)
      : undefined,
    quality:
      item.quality === 'flac' || item.quality === '320k' || item.quality === '192k' ||
      item.quality === '128k' || item.quality === 'unknown'
        ? item.quality
        : undefined,
    bitrate: typeof item.bitrate === 'number' && Number.isFinite(item.bitrate) ? item.bitrate : undefined,
    providerMeta: sanitizeProviderMeta(item.providerMeta),
    audioChoices: sanitizeAudioChoices(item.audioChoices),
    flacMeta: sanitizeFlacMeta(item.flacMeta),
    addedAt: asNumber(item.addedAt, Date.now()),
    fileName: asString(item.fileName),
    fileSize: typeof item.fileSize === 'number' ? item.fileSize : undefined
  }
}

function sanitizePlaylist(raw: unknown): MusicPlaylist | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = asString(item.id)
  const name = asString(item.name)
  if (!id || !name) return null
  return {
    id,
    name,
    description: asString(item.description),
    trackIds: Array.isArray(item.trackIds)
      ? item.trackIds.filter((idValue): idValue is string => typeof idValue === 'string')
      : [],
    gradient: typeof item.gradient === 'number' ? item.gradient : undefined,
    builtin: Boolean(item.builtin),
    createdAt: asNumber(item.createdAt, Date.now()),
    updatedAt: asNumber(item.updatedAt, Date.now())
  }
}

function sanitizeRecents(raw: unknown): MusicRecent[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((value) => {
      if (!value || typeof value !== 'object') return null
      const item = value as Record<string, unknown>
      const trackId = asString(item.trackId)
      if (!trackId) return null
      return {
        trackId,
        playedAt: asNumber(item.playedAt, Date.now()),
        count: Math.max(1, Math.round(asNumber(item.count, 1)))
      }
    })
    .filter((value): value is MusicRecent => Boolean(value))
    .slice(0, 60)
}

function sanitizeSession(raw: unknown): MusicSession | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  return {
    currentId: asString(item.currentId) ?? null,
    queue: Array.isArray(item.queue)
      ? item.queue.filter((id): id is string => typeof id === 'string').slice(0, 500)
      : [],
    position: Math.max(0, asNumber(item.position)),
    updatedAt: asNumber(item.updatedAt, Date.now())
  }
}

/** 引用曲目全部保留，剩余容量留给最新的非引用曲目；引用本身可超过缓存上限。 */
function limitOnlineTracks(value: PersistedMusic): MusicTrack[] {
  const referenced = new Set([
    ...value.favorites,
    ...(value.session?.queue ?? []),
    ...(value.session?.currentId ? [value.session.currentId] : []),
    ...value.recents.map((recent) => recent.trackId),
    ...value.playlists.flatMap((playlist) => playlist.trackIds)
  ])
  const protectedTracks = value.onlineTracks.filter((track) => referenced.has(track.id))
  const remaining = Math.max(0, MAX_ONLINE_TRACKS - protectedTracks.length)
  const cachedTracks = remaining
    ? value.onlineTracks.filter((track) => !referenced.has(track.id)).slice(-remaining)
    : []
  const retainedIds = new Set([...protectedTracks, ...cachedTracks].map((track) => track.id))
  return value.onlineTracks.filter((track) => retainedIds.has(track.id))
}

function sanitize(raw: unknown): PersistedMusic {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PERSISTED }
  const item = raw as Record<string, unknown>
  const repeat: RepeatMode =
    item.repeat === 'off' || item.repeat === 'one' || item.repeat === 'all' ? item.repeat : 'all'
  const value: PersistedMusic = {
    version: 1,
    userTracks: Array.isArray(item.userTracks)
      ? item.userTracks.map(sanitizeTrack).filter((track): track is MusicTrack => Boolean(track))
      : [],
    onlineTracks: Array.isArray(item.onlineTracks)
      ? item.onlineTracks
          .map(sanitizeTrack)
          .filter((track): track is MusicTrack => Boolean(track))
      : [],
    playlists: Array.isArray(item.playlists)
      ? item.playlists
          .map(sanitizePlaylist)
          .filter((playlist): playlist is MusicPlaylist => Boolean(playlist))
      : [],
    favorites: Array.isArray(item.favorites)
      ? item.favorites.filter((id): id is string => typeof id === 'string')
      : [],
    recents: sanitizeRecents(item.recents),
    volume: Math.min(1, Math.max(0, asNumber(item.volume, DEFAULT_PERSISTED.volume))),
    rate: Math.min(2, Math.max(0.5, asNumber(item.rate, 1))),
    repeat,
    shuffle: Boolean(item.shuffle),
    session: sanitizeSession(item.session),
    seeded: Boolean(item.seeded)
  }
  return { ...value, onlineTracks: limitOnlineTracks(value) }
}

/** 在线曲目与 Radio Browser 目录电台会单独持久化，避免混进本地导入列表 */
export function isOnlineTrack(track: MusicTrack): boolean {
  return track.source === 'online' || track.provider === 'radio-browser'
}

// ==================== IndexedDB ====================

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('当前环境不支持本地音乐存储'))
  }
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('打开音乐存储失败'))
    request.onblocked = () => reject(new Error('音乐存储被其他窗口占用'))
  })
  return dbPromise
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('音乐存储操作失败'))
  })
}

export async function putAsset(key: string, blob: Blob): Promise<void> {
  const db = await openDb()
  await requestToPromise(
    db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(blob, key)
  )
}

export async function getAsset(key: string): Promise<Blob | null> {
  const db = await openDb()
  const value = await requestToPromise<Blob | undefined>(
    db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key)
  )
  return value ?? null
}

export async function removeAsset(key: string): Promise<void> {
  releaseAssetUrl(key)
  try {
    const db = await openDb()
    await requestToPromise(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(key))
  } catch {
    /* 删除失败不阻塞 UI */
  }
}

export async function clearAssets(): Promise<void> {
  for (const key of Array.from(assetUrlCache.keys())) releaseAssetUrl(key)
  try {
    const db = await openDb()
    await requestToPromise(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).clear())
  } catch {
    /* ignore */
  }
}

// ==================== Blob → Object URL ====================

const assetUrlCache = new Map<string, string>()
const assetUrlPending = new Map<string, Promise<string | null>>()

/** 同步读取已生成的 Blob URL（用于首帧直接渲染封面） */
export function cachedAssetUrl(key?: string): string | undefined {
  if (!key) return undefined
  return assetUrlCache.get(key)
}

/** 异步获取 Blob URL，同一 key 并发请求会复用 */
export function assetUrl(key?: string): Promise<string | null> {
  if (!key) return Promise.resolve(null)
  const cached = assetUrlCache.get(key)
  if (cached) return Promise.resolve(cached)
  const pendingUrl = assetUrlPending.get(key)
  if (pendingUrl) return pendingUrl
  const task = getAsset(key)
    .then((blob) => {
      if (!blob) return null
      const url = URL.createObjectURL(blob)
      assetUrlCache.set(key, url)
      return url
    })
    .catch(() => null)
    .finally(() => assetUrlPending.delete(key))
  assetUrlPending.set(key, task)
  return task
}

export function releaseAssetUrl(key: string): void {
  const url = assetUrlCache.get(key)
  if (url) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
    assetUrlCache.delete(key)
  }
}
