/**
 * 在线音乐资源客户端。
 *
 * 只接入公开、可合法访问的接口：
 * - Audius：艺术家自主上传的独立音乐，公开 Discovery API，可完整播放
 * - iTunes Search：Apple 官方 30 秒试听片段
 * - Radio Browser：社区维护的公共电台目录
 * - Openverse：聚合 Jamendo 等 CC 授权曲库的公开音频 API
 * - Internet Archive：Live Music Archive / Netlabels / 78 RPM 公共档案
 * - Wikimedia Commons：公有领域与 CC 授权的历史/社区录音
 * - 网易云搜索/榜单与 FLAC：由第三方 Meting/无损聚合节点提供，客户端无法验证上传权或授权
 *
 * 第三方聚合结果不等于官方平台接口或授权声明；使用者应自行核验内容权利与当地规则。
 */
import { isLazyResolveProvider, type MusicTrack, type OnlineProvider } from './types'
import { hashString, paletteIndexFor } from './catalog'
import {
  fetchBoundedText,
  isAbortError,
  readBoundedBridgeText,
  throwIfAborted,
  type BoundedTextOptions
} from './onlineRequest'

export type AudiusTime = 'week' | 'month'
export type ItunesStore = 'TW' | 'US' | 'JP'

export interface RadioQuery {
  country?: string
  tag?: string
  name?: string
  limit?: number
  offset?: number
}

export interface RadioResult {
  tracks: MusicTrack[]
  /** 过滤 HLS / 失效流之前的原始条数，用于判断是否还有下一页 */
  rawCount: number
}

export const PROVIDER_LABEL: Record<OnlineProvider, string> = {
  audius: 'Audius',
  itunes: 'Apple 试听',
  'radio-browser': 'Radio Browser',
  openverse: 'Openverse CC',
  archive: 'Internet Archive',
  wikimedia: 'Wikimedia Commons',
  netease: '网易云流行',
  kuwo: '酷我音乐',
  qq: 'QQ 音乐',
  kugou: '酷狗音乐',
  fivesing: '5sing 原创',
  jamendo: 'Jamendo CC',
  ccmixter: 'ccMixter CC',
  fma: '自由音乐档案',
  flac: '无损高品质'
}

const PROVIDER_BADGE: Partial<Record<OnlineProvider, string>> = {
  audius: 'AUDIUS',
  openverse: 'CC',
  archive: 'ARCHIVE',
  wikimedia: 'WIKI',
  netease: '网易云',
  kuwo: 'KUWO',
  qq: 'QQ',
  kugou: 'KUGOU',
  fivesing: '5SING',
  jamendo: 'JAMENDO',
  ccmixter: 'CCMIX',
  fma: 'FMA',
  flac: 'FLAC'
}

export function onlineBadgeLabel(track: Pick<MusicTrack, 'preview' | 'provider'>): string {
  if (track.preview) return '30S 试听'
  return (track.provider && PROVIDER_BADGE[track.provider]) || '在线'
}

/** 可整曲播放的公开曲库（用于“整曲推荐”与界面提示） */
export function isFullLengthProvider(provider?: OnlineProvider): boolean {
  return (
    provider === 'audius' ||
    provider === 'openverse' ||
    provider === 'archive' ||
    provider === 'wikimedia' ||
    provider === 'flac'
  )
}

export const AUDIUS_GENRES = [
  { id: 'all', label: '全部' },
  { id: 'Electronic', label: '电子' },
  { id: 'Hip-Hop/Rap', label: '嘻哈' },
  { id: 'Pop', label: '流行' },
  { id: 'Rock', label: '摇滚' },
  { id: 'Jazz', label: '爵士' },
  { id: 'Classical', label: '古典' },
  { id: 'Ambient', label: '氛围' },
  { id: 'World', label: '世界' },
  { id: 'Folk', label: '民谣' },
  { id: 'R&B/Soul', label: 'R&B' },
  { id: 'Lo-Fi', label: 'Lo-Fi' }
] as const

export const ITUNES_STORES = [
  { id: 'TW', label: '华语' },
  { id: 'US', label: '全球' },
  { id: 'JP', label: '日本' }
] as const

export const ITUNES_SUGGESTIONS: Record<ItunesStore, string[]> = {
  TW: ['周杰伦', '林俊杰', '陈奕迅', '邓紫棋', '五月天', '孙燕姿', '王菲', '张学友'],
  US: ['Taylor Swift', 'The Weeknd', 'Billie Eilish', 'Coldplay', 'Daft Punk', 'Adele', 'Bruno Mars', 'Lofi'],
  JP: ['YOASOBI', '米津玄師', '宇多田ヒカル', '久石譲', 'RADWIMPS', 'Aimer']
}

/** Openverse 聚合的 CC 曲库以 Jamendo 为主，这里给一组常用风格入口 */
export const OPENVERSE_SUGGESTIONS = [
  'jazz',
  'lofi',
  'electronic',
  'classical',
  'folk',
  'rock',
  'hip hop',
  'ambient',
  'piano',
  'soundtrack'
] as const

/** Wikimedia Commons 以古典、历史录音和社区投稿为主 */
export const COMMONS_SUGGESTIONS = [
  'classical music',
  'piano',
  'jazz',
  'orchestra',
  'guitar',
  'electronic music',
  'folk music',
  'Chinese traditional music',
  'ambient',
  'opera'
] as const

export const ARCHIVE_COLLECTIONS = [
  {
    id: 'etree',
    label: '现场录音',
    subtitle: 'Live Music Archive',
    query: 'collection:etree AND format:(MP3)',
    license: '艺术家授权现场录音'
  },
  {
    id: 'netlabels',
    label: '独立厂牌',
    subtitle: 'Netlabels',
    query: 'collection:netlabels AND mediatype:audio',
    license: 'CC / 厂牌授权'
  },
  {
    id: '78rpm',
    label: '78 转唱片',
    subtitle: '78 RPMs',
    query: 'collection:78rpm AND mediatype:audio',
    license: '公有领域'
  }
] as const

export type ArchiveCollectionId = (typeof ARCHIVE_COLLECTIONS)[number]['id']

export function isArchiveCollection(value: string | null | undefined): value is ArchiveCollectionId {
  return ARCHIVE_COLLECTIONS.some((collection) => collection.id === value)
}

export const RADIO_COUNTRIES = [
  { id: 'ALL', label: '全球' },
  { id: 'CN', label: '中国' },
  { id: 'HK', label: '香港' },
  { id: 'TW', label: '台湾' },
  { id: 'US', label: '美国' },
  { id: 'JP', label: '日本' },
  { id: 'GB', label: '英国' },
  { id: 'FR', label: '法国' },
  { id: 'DE', label: '德国' }
] as const

export const RADIO_TAGS = [
  { id: 'all', label: '全部' },
  { id: 'jazz', label: '爵士' },
  { id: 'classical', label: '古典' },
  { id: 'electronic', label: '电子' },
  { id: 'ambient', label: '氛围' },
  { id: 'news', label: '新闻' },
  { id: 'rock', label: '摇滚' },
  { id: 'world', label: '世界' },
  { id: 'folk', label: '民谣' }
] as const

const COUNTRY_LABELS: Record<string, string> = {
  CN: '中国',
  HK: '香港',
  TW: '台湾',
  US: '美国',
  JP: '日本',
  GB: '英国',
  FR: '法国',
  DE: '德国',
  CA: '加拿大',
  AU: '澳大利亚',
  NZ: '新西兰',
  IT: '意大利',
  ES: '西班牙',
  NL: '荷兰',
  BE: '比利时',
  CH: '瑞士',
  AT: '奥地利',
  SE: '瑞典',
  NO: '挪威',
  DK: '丹麦',
  FI: '芬兰',
  PL: '波兰',
  RU: '俄罗斯',
  BR: '巴西',
  AR: '阿根廷',
  MX: '墨西哥',
  IN: '印度',
  KR: '韩国',
  SG: '新加坡',
  TH: '泰国',
  ID: '印度尼西亚',
  MY: '马来西亚',
  PH: '菲律宾',
  TR: '土耳其',
  GR: '希腊',
  PT: '葡萄牙',
  IE: '爱尔兰',
  ZA: '南非',
  EG: '埃及'
}

export function countryLabel(code?: string, fallback?: string): string {
  const normalized = code?.trim().toUpperCase()
  if (normalized && COUNTRY_LABELS[normalized]) return COUNTRY_LABELS[normalized]
  return fallback?.trim() || '全球'
}

// ==================== 网络请求 ====================

const DEFAULT_TIMEOUT = 12000
const JSON_MAX_BYTES = 5 * 1024 * 1024
const LYRIC_MAX_BYTES = 512 * 1024
const FLAC_MAX_BYTES = 2 * 1024 * 1024
const CACHE_TTL = 10 * 60 * 1000
const cache = new Map<string, { at: number; value: unknown }>()

function providerRedirect(url: string): RequestRedirect {
  const target = new URL(url)
  if (target.username || target.password) return 'error'
  const { origin, pathname } = target
  const known =
    ([AUDIUS_BASE, AUDIUS_FALLBACK].includes(origin) && pathname.startsWith('/v1/')) ||
    (origin === 'https://itunes.apple.com' && pathname === '/search') ||
    (origin === 'https://api.openverse.org' && pathname === '/v1/audio/') ||
    (origin === 'https://archive.org' &&
      (pathname === '/advancedsearch.php' || pathname.startsWith('/metadata/'))) ||
    (origin === 'https://commons.wikimedia.org' && pathname === '/w/api.php') ||
    (RADIO_HOSTS.includes(origin) && pathname === '/json/stations/search') ||
    NETEASE_ENDPOINTS.some((endpoint) => {
      const provider = new URL(endpoint)
      return origin === provider.origin && pathname === provider.pathname
    }) ||
    (origin === DEFAULT_FLAC_ENDPOINT && pathname === '/ajax.php')

  // Built-in providers use legitimate provider/CDN redirects. Browser manual redirects are
  // opaque, so follow here rather than pretending to validate Location headers. Custom
  // browser endpoints stay fail-closed; native requests retain their backend redirect policy.
  return known ? 'follow' : 'error'
}

function onlineText(url: string, options: BoundedTextOptions): Promise<string> {
  return fetchBoundedText(url, { ...options, redirect: providerRedirect(url), credentials: 'omit' })
}

async function fetchJson<T>(url: string, signal?: AbortSignal, timeout = DEFAULT_TIMEOUT): Promise<T> {
  const text = await onlineText(url, {
    signal,
    timeoutMs: timeout,
    maxBytes: JSON_MAX_BYTES,
    headers: { Accept: 'application/json' }
  })
  throwIfAborted(signal)
  return JSON.parse(text) as T
}

async function cached<T>(
  key: string,
  loader: () => Promise<T>,
  force = false,
  signal?: AbortSignal
): Promise<T> {
  throwIfAborted(signal)
  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < CACHE_TTL) return hit.value as T
  const value = await loader()
  throwIfAborted(signal)
  cache.set(key, { at: Date.now(), value })
  return value
}

export function clearOnlineCache(): void {
  cache.clear()
}

// ==================== Audius ====================

const AUDIUS_BASE = 'https://api.audius.co'
const AUDIUS_FALLBACK = 'https://discoveryprovider.audius.co'
const AUDIUS_APP = 'LibreTV'

interface AudiusRawTrack {
  id?: string | number | null
  title?: string | null
  duration?: number | null
  genre?: string | null
  mood?: string | null
  tags?: string | null
  description?: string | null
  permalink?: string | null
  is_streamable?: boolean
  is_stream_gated?: boolean
  is_downloadable?: boolean
  is_delete?: boolean
  artwork?: Record<string, string> | null
  user?: { name?: string | null; handle?: string | null } | null
}

function audiusUrl(host: string, path: string): string {
  const url = new URL(path, host)
  url.searchParams.set('app_name', AUDIUS_APP)
  return url.toString()
}

async function audiusJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  try {
    return await fetchJson<T>(audiusUrl(AUDIUS_BASE, path), signal)
  } catch (error) {
    throwIfAborted(signal)
    if (isAbortError(error)) throw error
    return await fetchJson<T>(audiusUrl(AUDIUS_FALLBACK, path), signal)
  }
}

export function mapAudiusTrack(raw: unknown): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as AudiusRawTrack
  if (item.id === undefined || item.id === null) return null
  const title = item.title?.trim()
  if (!title) return null
  if (item.is_streamable === false || item.is_stream_gated === true || item.is_delete === true) return null

  const providerId = String(item.id)
  const id = `audius-${providerId}`
  const artwork = item.artwork ?? {}
  const cover = artwork['1000x1000'] ?? artwork['480x480'] ?? artwork['150x150'] ?? undefined
  const artist = item.user?.name?.trim() || item.user?.handle?.trim() || 'Audius Artist'
  const genre = item.genre?.trim() || undefined
  const mood = item.mood?.trim() || undefined
  const rawTags = (item.tags ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 4)
  const tags = [genre, mood, ...rawTags].filter((tag): tag is string => Boolean(tag)).slice(0, 5)
  const permalink = item.permalink?.trim()

  return {
    id,
    title,
    artist,
    album: genre ?? 'Audius',
    duration: typeof item.duration === 'number' && item.duration > 0 ? item.duration : 0,
    cover,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'audius',
    providerId,
    // 只有艺术家在 Audius 上开启下载的曲目才允许保存
    downloadable: item.is_downloadable === true,
    url: `${AUDIUS_BASE}/v1/tracks/${encodeURIComponent(providerId)}/stream?app_name=${AUDIUS_APP}`,
    externalUrl: permalink ? (permalink.startsWith('http') ? permalink : `https://audius.co${permalink}`) : undefined,
    description: item.description
      ? item.description.replace(/\s+/g, ' ').trim().slice(0, 220)
      : undefined,
    tags: tags.length > 0 ? tags : undefined,
    builtin: false,
    addedAt: Date.now()
  }
}

export async function fetchAudiusTrending(options: {
  genre?: string
  time?: AudiusTime
  limit?: number
  signal?: AbortSignal
  force?: boolean
} = {}): Promise<MusicTrack[]> {
  const { genre = 'all', time = 'week', limit = 12, signal, force } = options
  const params = new URLSearchParams({ time, limit: String(limit) })
  if (genre && genre !== 'all') params.set('genre', genre)
  const key = `audius:trending:${genre}:${time}:${limit}`

  return cached(
    key,
    async () => {
      const payload = await audiusJson<{ data?: unknown[] }>(
        `/v1/tracks/trending?${params.toString()}`,
        signal
      )
      return (payload.data ?? [])
        .map(mapAudiusTrack)
        .filter((track): track is MusicTrack => Boolean(track))
    },
    force,
    signal
  )
}

export async function searchAudius(
  query: string,
  options: { limit?: number; signal?: AbortSignal; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const keyword = query.trim()
  if (!keyword) return []
  const { limit = 25, signal, force } = options
  const params = new URLSearchParams({ query: keyword, limit: String(limit) })
  const key = `audius:search:${keyword}:${limit}`

  return cached(
    key,
    async () => {
      const payload = await audiusJson<{ data?: unknown[] }>(
        `/v1/tracks/search?${params.toString()}`,
        signal
      )
      return (payload.data ?? [])
        .map(mapAudiusTrack)
        .filter((track): track is MusicTrack => Boolean(track))
    },
    force,
    signal
  )
}

// ==================== iTunes 官方试听 ====================

interface ItunesRawTrack {
  trackId?: number
  trackName?: string
  artistName?: string
  collectionName?: string
  trackTimeMillis?: number
  primaryGenreName?: string
  previewUrl?: string
  artworkUrl100?: string
  trackViewUrl?: string
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function upscaleArtwork(url?: string): string | undefined {
  if (!url) return undefined
  return url.replace(/\/100x100bb\.(jpg|jpeg|png)$/i, '/600x600bb.$1')
}

export function mapItunesTrack(raw: unknown, store: ItunesStore): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as ItunesRawTrack
  const previewUrl = item.previewUrl?.trim()
  const title = item.trackName?.trim()
  const artist = item.artistName?.trim()
  if (!previewUrl || !title || !artist || typeof item.trackId !== 'number') return null

  const id = `itunes-${store}-${item.trackId}`
  const fullDuration =
    typeof item.trackTimeMillis === 'number' && item.trackTimeMillis > 0
      ? item.trackTimeMillis / 1000
      : 0
  const genre = item.primaryGenreName?.trim()
  const tags = [genre, '试听'].filter((tag): tag is string => Boolean(tag))

  return {
    id,
    title,
    artist,
    album: item.collectionName?.trim() || 'Apple Music',
    // 实际播放的是 30 秒试听片段，加载元数据后会以真实时长覆盖
    duration: 30,
    cover: upscaleArtwork(item.artworkUrl100),
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'itunes',
    providerId: `${store}-${item.trackId}`,
    preview: true,
    url: previewUrl,
    externalUrl: item.trackViewUrl?.trim() || undefined,
    description:
      fullDuration > 0
        ? `30 秒官方试听 · 原曲 ${formatDuration(fullDuration)}`
        : '30 秒官方试听片段',
    tags,
    builtin: false,
    addedAt: Date.now()
  }
}

export async function searchItunes(
  query: string,
  options: { store?: ItunesStore; limit?: number; signal?: AbortSignal; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const keyword = query.trim()
  if (!keyword) return []
  const { store = 'TW', limit = 25, signal, force } = options
  const params = new URLSearchParams({
    term: keyword,
    media: 'music',
    entity: 'song',
    limit: String(limit),
    country: store
  })
  const key = `itunes:${store}:${keyword}:${limit}`

  return cached(
    key,
    async () => {
      const payload = await fetchJson<{ results?: unknown[] }>(
        `https://itunes.apple.com/search?${params.toString()}`,
        signal
      )
      return (payload.results ?? [])
        .map((item) => mapItunesTrack(item, store))
        .filter((track): track is MusicTrack => Boolean(track))
    },
    force,
    signal
  )
}

// ==================== Openverse（CC 授权曲库） ====================

const OPENVERSE_BASE = 'https://api.openverse.org/v1/audio/'

interface OpenverseRawAudio {
  id?: string
  title?: string
  url?: string
  creator?: string
  license?: string
  license_version?: string
  license_url?: string
  provider?: string
  source?: string
  category?: string
  genres?: string[]
  duration?: number
  thumbnail?: string
  foreign_landing_url?: string
  audio_set?: { title?: string | null } | null
}

export function mapOpenverseTrack(raw: unknown): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as OpenverseRawAudio
  const providerId = item.id?.trim()
  const url = item.url?.trim()
  const title = item.title?.trim()
  if (!providerId || !url || !title || !/^https:\/\//i.test(url)) return null

  const id = `openverse-${providerId}`
  const license = item.license?.trim()
  const licenseLabel = license
    ? `CC ${license.toUpperCase()}${item.license_version?.trim() ? ` ${item.license_version.trim()}` : ''}`
    : undefined
  const providerName = item.provider?.trim() || 'Openverse'
  const duration =
    typeof item.duration === 'number' && item.duration > 0 ? item.duration / 1000 : 0
  const tags = [
    ...(Array.isArray(item.genres) ? item.genres : []),
    licenseLabel
  ]
    .map((tag) => tag?.trim())
    .filter((tag): tag is string => Boolean(tag))
    .slice(0, 4)

  return {
    id,
    title,
    artist: item.creator?.trim() || 'Openverse Artist',
    album: item.audio_set?.title?.trim() || providerName,
    duration,
    cover: item.thumbnail?.trim() || undefined,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'openverse',
    providerId,
    downloadable: true,
    url,
    externalUrl: item.foreign_landing_url?.trim() || undefined,
    description: [
      `CC 授权 · ${providerName}`,
      licenseLabel,
      duration > 0 ? formatDuration(duration) : undefined
    ]
      .filter((part): part is string => Boolean(part))
      .join(' · '),
    tags: tags.length > 0 ? tags : undefined,
    license: licenseLabel,
    licenseUrl: item.license_url?.trim() || undefined,
    builtin: false,
    addedAt: Date.now()
  }
}

export async function searchOpenverse(
  query: string,
  options: { page?: number; limit?: number; signal?: AbortSignal; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const { page = 1, limit = 20, signal, force } = options
  const keyword = query.trim()
  // Openverse 匿名请求 page_size 上限为 20，超出会返回 401
  const pageSize = Math.min(20, Math.max(1, limit))
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
    category: 'music',
    license_type: 'all-cc'
  })
  if (keyword) params.set('q', keyword)
  const key = `openverse:${keyword}:${page}:${pageSize}`

  return cached(
    key,
    async () => {
      try {
        const payload = await fetchJson<{ results?: unknown[] }>(
          `${OPENVERSE_BASE}?${params.toString()}`,
          signal,
          15000
        )
        const seen = new Set<string>()
        const tracks: MusicTrack[] = []
        for (const item of payload.results ?? []) {
          const track = mapOpenverseTrack(item)
          if (!track?.url || seen.has(track.url)) continue
          seen.add(track.url)
          tracks.push(track)
        }
        return tracks
      } catch (error) {
        throwIfAborted(signal)
        if (isAbortError(error)) throw error
        const message = error instanceof Error ? error.message : String(error)
        if (/HTTP 429/.test(message)) {
          throw new Error('Openverse 匿名请求额度已用完（约 200 次/天），请稍后再试')
        }
        throw error
      }
    },
    force,
    signal
  )
}

// ==================== Internet Archive（公共档案） ====================

const ARCHIVE_SEARCH = 'https://archive.org/advancedsearch.php'
const ARCHIVE_METADATA = 'https://archive.org/metadata'

interface ArchiveRawDoc {
  identifier?: string
  title?: string
  creator?: string | string[]
  year?: string | number
  downloads?: number
}

interface ArchiveSearchResponse {
  response?: { numFound?: number; docs?: ArchiveRawDoc[] }
}

interface ArchiveFile {
  name?: string
  format?: string
  length?: string
  title?: string
  track?: string
  size?: string
  source?: string
}

interface ArchiveMetadata {
  metadata?: {
    title?: string
    creator?: string | string[]
    year?: string | number
  }
  files?: ArchiveFile[]
}

export interface ResolvedArchiveAudio {
  url: string
  duration: number
  title?: string
}

const ARCHIVE_FORMAT_PRIORITY: Record<string, number> = {
  'VBR MP3': 0,
  '128Kbps MP3': 1,
  '64Kbps MP3': 2,
  MP3: 3,
  'Ogg Vorbis': 4,
  AAC: 5,
  Flac: 6,
  '24bit Flac': 7,
  '16bit Flac': 8
}

const ARCHIVE_EXCLUDE =
  /(^|\/)(__ia_thumb|.*\.thumbs\/)|_spectrogram|_sample(\.|$)|\.(jpg|jpeg|png|gif|txt|xml|json|pdf|mp4|m4v|avi|mov|webm)$/i
const ARCHIVE_MAX_BYTES = 80 * 1024 * 1024

function firstText(value: string | string[] | number | undefined): string {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).find(Boolean) ?? ''
  }
  if (typeof value === 'number') return String(value)
  return value?.trim() ?? ''
}

/** Archive 的高级搜索使用 Lucene 语法，去掉可能改变查询结构的符号 */
export function escapeArchiveQuery(value: string): string {
  return value
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseArchiveLength(value?: string): number {
  const text = value?.trim()
  if (!text) return 0
  if (/^\d+(\.\d+)?$/.test(text)) return Math.max(0, Number(text))
  const parts = text.split(':').map((part) => Number(part))
  if (parts.length < 2 || parts.some((part) => !Number.isFinite(part))) return 0
  return parts.reduce((total, part) => total * 60 + part, 0)
}

function archiveFileKey(name: string): string {
  return name
    .replace(/^.*\//, '')
    .replace(/\.(mp3|ogg|oga|flac|m4a|aac|wav)$/i, '')
    .replace(/_(64kb|128kb|vbr)$/i, '')
    .toLowerCase()
}

function archiveTrackNumber(value?: string): number {
  const match = value?.match(/\d+/)
  return match ? Number(match[0]) : Number.MAX_SAFE_INTEGER
}

/** 同一首曲目常同时存在 VBR / 64kbps / OGG / FLAC 多个衍生文件，只挑质量与兼容性最平衡的一个 */
export function pickArchiveAudioFile(files: unknown): ArchiveFile | null {
  if (!Array.isArray(files)) return null
  const best = new Map<string, { file: ArchiveFile; priority: number; order: number }>()

  files.forEach((raw, order) => {
    if (!raw || typeof raw !== 'object') return
    const file = raw as ArchiveFile
    const name = file.name?.trim() ?? ''
    const format = file.format?.trim() ?? ''
    const priority = ARCHIVE_FORMAT_PRIORITY[format]
    if (!name || priority === undefined || ARCHIVE_EXCLUDE.test(name)) return
    const size = Number(file.size)
    if (Number.isFinite(size) && size > ARCHIVE_MAX_BYTES) return

    const key = archiveFileKey(name)
    const current = best.get(key)
    if (!current || priority < current.priority) {
      best.set(key, { file: { ...file, name, format }, priority, order })
    }
  })

  const ordered = [...best.values()].sort((a, b) => {
    const trackA = archiveTrackNumber(a.file.track)
    const trackB = archiveTrackNumber(b.file.track)
    if (trackA !== trackB) return trackA - trackB
    return a.order - b.order
  })
  return ordered[0]?.file ?? null
}

export function archiveDownloadUrl(identifier: string, name: string): string {
  const safePath = name
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `https://archive.org/download/${encodeURIComponent(identifier)}/${safePath}`
}

export function mapArchiveItem(
  raw: unknown,
  collection: ArchiveCollectionId = 'netlabels'
): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as ArchiveRawDoc
  const identifier = item.identifier?.trim()
  const title = decodeEntities(item.title?.trim() ?? '').trim()
  if (!identifier || !title) return null

  const config =
    ARCHIVE_COLLECTIONS.find((entry) => entry.id === collection) ?? ARCHIVE_COLLECTIONS[0]
  const year = firstText(item.year)
  const id = `archive-${identifier}`
  return {
    id,
    title,
    artist: decodeEntities(firstText(item.creator)) || 'Internet Archive',
    album: `${config.label} · ${config.subtitle}`,
    duration: 0,
    cover: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'archive',
    providerId: identifier,
    downloadable: true,
    // 搜索结果只有条目信息，播放时再解析具体音频文件
    url: '',
    externalUrl: `https://archive.org/details/${encodeURIComponent(identifier)}`,
    description: [
      config.license,
      config.subtitle,
      year || undefined,
      '播放条目首曲'
    ]
      .filter((part): part is string => Boolean(part))
      .join(' · '),
    tags: [config.label, year].filter((tag): tag is string => Boolean(tag)),
    license: config.license,
    builtin: false,
    addedAt: Date.now()
  }
}

export async function searchArchive(
  collection: ArchiveCollectionId,
  query: string,
  options: { page?: number; limit?: number; signal?: AbortSignal; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const { page = 1, limit = 24, signal, force } = options
  const config =
    ARCHIVE_COLLECTIONS.find((entry) => entry.id === collection) ?? ARCHIVE_COLLECTIONS[0]
  const keyword = escapeArchiveQuery(query)
  const clauses: string[] = [config.query]
  if (keyword) clauses.push(`(${keyword})`)

  const params = new URLSearchParams({
    q: clauses.join(' AND '),
    rows: String(limit),
    page: String(page),
    output: 'json'
  })
  for (const field of ['identifier', 'title', 'creator', 'year', 'downloads']) {
    params.append('fl[]', field)
  }
  if (!keyword) params.append('sort[]', 'downloads desc')
  const key = `archive:${collection}:${keyword}:${page}:${limit}`

  return cached(
    key,
    async () => {
      const payload = await fetchJson<ArchiveSearchResponse>(
        `${ARCHIVE_SEARCH}?${params.toString()}`,
        signal,
        15000
      )
      return (payload.response?.docs ?? [])
        .map((doc) => mapArchiveItem(doc, collection))
        .filter((track): track is MusicTrack => Boolean(track))
    },
    force,
    signal
  )
}

/** 搜索结果不含文件名；首次播放时读取条目元数据，挑出第一首可播放音频 */
export async function resolveArchiveTrack(
  track: Pick<MusicTrack, 'provider' | 'providerId'>,
  options: { signal?: AbortSignal } = {}
): Promise<ResolvedArchiveAudio | null> {
  const { signal } = options
  throwIfAborted(signal)
  if (track.provider !== 'archive') return null
  const identifier = track.providerId?.trim()
  if (!identifier) return null

  const payload = await cached(
    `archive:meta:${identifier}`,
    () => fetchJson<ArchiveMetadata>(`${ARCHIVE_METADATA}/${encodeURIComponent(identifier)}`, signal, 15000),
    false,
    signal
  )
  const file = pickArchiveAudioFile(payload.files)
  if (!file) return null

  return {
    url: archiveDownloadUrl(identifier, file.name ?? ''),
    duration: parseArchiveLength(file.length),
    title: file.title?.trim() || undefined
  }
}

export function isResolvableOnlineTrack(
  track: Pick<MusicTrack, 'url' | 'provider'>
): boolean {
  return Boolean(track.url) || track.provider === 'archive' || isLazyResolveProvider(track.provider)
}

// ==================== Wikimedia Commons（公有领域 / CC） ====================

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php'
const COMMONS_MIME = /^audio\/(ogg|mpeg|flac|x-flac|wav|webm|opus|mp4)$|^application\/ogg$/i
const COMMONS_MAX_BYTES = 45 * 1024 * 1024

interface CommonsImageInfo {
  url?: string
  mime?: string
  size?: number
  duration?: number
  descriptionurl?: string
  extmetadata?: Record<string, { value?: string }>
}

interface CommonsPage {
  pageid?: number
  title?: string
  imageinfo?: CommonsImageInfo[]
}

interface CommonsResponse {
  query?: { pages?: Record<string, CommonsPage> }
}

function stripHtml(value?: string): string {
  if (!value) return ''
  return decodeEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function commonsTitle(title: string): string {
  return decodeEntities(
    title
      .replace(/^File:/i, '')
      .replace(/\.(ogg|oga|mp3|flac|wav|opus|m4a|mp4)$/i, '')
      .replace(/_/g, ' ')
  ).trim()
}

export function mapCommonsAudio(raw: unknown): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const page = raw as CommonsPage
  const info = page.imageinfo?.[0]
  const url = info?.url?.trim()
  const mime = info?.mime?.trim() ?? ''
  const title = commonsTitle(page.title ?? '')
  if (!url || !title || !COMMONS_MIME.test(mime)) return null
  if (typeof info?.size === 'number' && info.size > COMMONS_MAX_BYTES) return null

  const meta = info?.extmetadata ?? {}
  const artist = stripHtml(meta.Artist?.value) || 'Wikimedia Commons'
  const license = stripHtml(meta.LicenseShortName?.value) || undefined
  const description = stripHtml(meta.ImageDescription?.value)
  const providerId = String(page.pageid ?? page.title ?? title)
  const id = `wikimedia-${providerId}`
  const duration =
    typeof info?.duration === 'number' && info.duration > 0 ? info.duration : 0

  return {
    id,
    title,
    artist,
    album: 'Wikimedia Commons',
    duration,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'wikimedia',
    providerId,
    downloadable: true,
    url,
    externalUrl: info?.descriptionurl?.trim() || undefined,
    description: [
      license ? `许可 ${license}` : '维基共享资源',
      description,
      duration > 0 ? formatDuration(duration) : undefined
    ]
      .filter((part): part is string => Boolean(part))
      .join(' · ')
      .slice(0, 220),
    tags: [license, 'Wikimedia'].filter((tag): tag is string => Boolean(tag)),
    license,
    licenseUrl: meta.LicenseUrl?.value ? stripHtml(meta.LicenseUrl.value) : undefined,
    builtin: false,
    addedAt: Date.now()
  }
}

export async function searchWikimedia(
  query: string,
  options: { page?: number; limit?: number; signal?: AbortSignal; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const { page = 1, limit = 24, signal, force } = options
  const keyword = query.trim()
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrsearch: keyword ? `filetype:audio ${keyword}` : 'filetype:audio music',
    gsrnamespace: '6',
    gsrlimit: String(limit),
    gsroffset: String((page - 1) * limit),
    prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata',
    iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl|ImageDescription|ObjectName'
  })
  const key = `commons:${keyword}:${page}:${limit}`

  return cached(
    key,
    async () => {
      const payload = await fetchJson<CommonsResponse>(
        `${COMMONS_API}?${params.toString()}`,
        signal,
        15000
      )
      return Object.values(payload.query?.pages ?? {})
        .map(mapCommonsAudio)
        .filter((track): track is MusicTrack => Boolean(track))
    },
    force,
    signal
  )
}

// ==================== Radio Browser ====================

interface RadioBrowserRawStation {
  stationuuid?: string
  name?: string
  url_resolved?: string
  homepage?: string
  favicon?: string
  tags?: string
  country?: string
  countrycode?: string
  codec?: string
  bitrate?: number
  hls?: number
  lastcheckok?: number
}

const RADIO_HOSTS = [
  'https://de1.api.radio-browser.info',
  'https://nl1.api.radio-browser.info',
  'https://at1.api.radio-browser.info'
]
const PLAYABLE_CODECS = new Set(['MP3', 'AAC', 'AAC+', 'OGG', 'OPUS'])
const PLAYLIST_EXTENSION = /\.(m3u8|m3u|pls|xspf)(\?|$)/i

export function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
}

/** 部分目录站会把关键词堆在标题里，取第一段并限制长度 */
export function cleanStationName(name: string): string {
  const first = name.split('|')[0]?.trim() ?? ''
  const value = (first || name).replace(/\s+/g, ' ').trim()
  return value.length > 64 ? `${value.slice(0, 62)}…` : value
}

function normalizeStreamUrl(url: string): string {
  try {
    return new URL(url).toString().replace(/\/+$/, '')
  } catch {
    return url.replace(/\/+$/, '')
  }
}

export function isPlayableRadioStation(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const item = raw as RadioBrowserRawStation
  if (item.hls === 1) return false
  if (item.lastcheckok === 0) return false
  const url = item.url_resolved?.trim()
  if (!url || !/^https:\/\//i.test(url)) return false
  if (PLAYLIST_EXTENSION.test(url)) return false
  const codec = (item.codec ?? '').trim().toUpperCase()
  return PLAYABLE_CODECS.has(codec)
}

export function mapRadioStation(raw: unknown): MusicTrack | null {
  if (!isPlayableRadioStation(raw)) return null
  const item = raw as RadioBrowserRawStation
  const url = item.url_resolved?.trim()
  const stationuuid = item.stationuuid?.trim()
  if (!url || !stationuuid) return null

  const id = `rb-${stationuuid}`
  const title = cleanStationName(decodeEntities(item.name ?? '')) || '未命名电台'
  const country = countryLabel(item.countrycode, item.country)
  const tags = (item.tags ?? '')
    .split(',')
    .map((tag) => decodeEntities(tag.trim()))
    .filter(Boolean)
    .slice(0, 3)
  const codec = item.codec?.trim().toUpperCase() || '音频'
  const bitrate =
    typeof item.bitrate === 'number' && item.bitrate > 0 ? ` ${item.bitrate}kbps` : ''

  return {
    id,
    title,
    artist: country,
    album: 'LIVE RADIO',
    duration: 0,
    source: 'radio',
    provider: 'radio-browser',
    providerId: stationuuid,
    url,
    radio: true,
    externalUrl: item.homepage?.trim() || undefined,
    description: `来自${country}的公共电台 · ${codec}${bitrate}`,
    tags: [country, ...tags].slice(0, 4),
    gradient: paletteIndexFor(id),
    builtin: false,
    addedAt: Date.now()
  }
}

export async function fetchRadioStations(
  options: RadioQuery & { signal?: AbortSignal; force?: boolean } = {}
): Promise<RadioResult> {
  const {
    country = 'ALL',
    tag = 'all',
    name = '',
    limit = 60,
    offset = 0,
    signal,
    force
  } = options
  const keyword = name.trim()
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    order: 'clickcount',
    reverse: 'true',
    hidebroken: 'true',
    is_https: 'true'
  })
  if (country && country !== 'ALL') params.set('countrycode', country)
  if (tag && tag !== 'all') params.set('tag', tag)
  if (keyword) params.set('name', keyword)
  const key = `radio:${country}:${tag}:${keyword}:${limit}:${offset}`

  return cached(
    key,
    async () => {
      let lastError: unknown
      for (const host of RADIO_HOSTS) {
        try {
          const payload = await fetchJson<unknown[]>(
            `${host}/json/stations/search?${params.toString()}`,
            signal,
            8000
          )
          const raw = Array.isArray(payload) ? payload : []
          const seen = new Set<string>()
          const tracks: MusicTrack[] = []
          for (const item of raw) {
            const track = mapRadioStation(item)
            if (!track?.url) continue
            const urlKey = normalizeStreamUrl(track.url)
            if (seen.has(urlKey)) continue
            seen.add(urlKey)
            tracks.push(track)
          }
          return { tracks, rawCount: raw.length }
        } catch (error) {
          throwIfAborted(signal)
          if (isAbortError(error)) throw error
          lastError = error
        }
      }
      throw lastError instanceof Error ? lastError : new Error('电台目录暂时不可用')
    },
    force,
    signal
  )
}

export function providerLabel(track?: Pick<MusicTrack, 'provider'>): string | undefined {
  return track?.provider ? PROVIDER_LABEL[track.provider] : undefined
}

// ==================== 整曲混排 ====================

function interleaveTracks(lists: MusicTrack[][]): MusicTrack[] {
  const out: MusicTrack[] = []
  const seen = new Set<string>()
  const max = lists.reduce((length, list) => Math.max(length, list.length), 0)
  for (let index = 0; index < max; index += 1) {
    for (const list of lists) {
      const track = list[index]
      if (!track) continue
      const urlKey = track.url ? `url:${track.url}` : ''
      if (seen.has(track.id) || (urlKey && seen.has(urlKey))) continue
      seen.add(track.id)
      if (urlKey) seen.add(urlKey)
      out.push(track)
    }
  }
  return out
}

/** 把 Audius、Openverse CC、Internet Archive 的整曲结果交错混排，避免单一来源刷屏 */
export async function fetchFullTracks(
  options: { signal?: AbortSignal; force?: boolean; limit?: number } = {}
): Promise<MusicTrack[]> {
  const { signal, force, limit = 48 } = options
  const results = await Promise.allSettled([
    fetchAudiusTrending({ limit: 15, signal, force }),
    searchOpenverse('', { limit: 20, signal, force }),
    searchArchive('etree', '', { limit: 12, signal, force })
  ])
  throwIfAborted(signal)
  const lists: MusicTrack[][] = []
  let firstError: unknown
  for (const result of results) {
    if (result.status === 'fulfilled') lists.push(result.value)
    else {
      if (isAbortError(result.reason)) throw result.reason
      firstError = result.reason
    }
  }
  if (lists.every((list) => list.length === 0) && firstError) {
    throw firstError instanceof Error ? firstError : new Error(String(firstError))
  }
  return interleaveTracks(lists).slice(0, limit)
}

/** 整曲搜索：Audius 与 CC 曲库并行查询，只返回可完整播放的曲目 */
export async function searchFullTracks(
  query: string,
  options: { signal?: AbortSignal; force?: boolean; limit?: number } = {}
): Promise<MusicTrack[]> {
  const keyword = query.trim()
  if (!keyword) return []
  const { signal, force, limit = 40 } = options
  const results = await Promise.allSettled([
    searchAudius(keyword, { limit: 25, signal, force }),
    searchOpenverse(keyword, { limit: 20, signal, force })
  ])
  throwIfAborted(signal)
  const lists: MusicTrack[][] = []
  let firstError: unknown
  for (const result of results) {
    if (result.status === 'fulfilled') lists.push(result.value)
    else {
      if (isAbortError(result.reason)) throw result.reason
      firstError = result.reason
    }
  }
  if (lists.every((list) => list.length === 0) && firstError) {
    throw firstError instanceof Error ? firstError : new Error(String(firstError))
  }
  return interleaveTracks(lists).slice(0, limit)
}

// ==================== 网易云音乐公开聚合 ====================

export const DEFAULT_NETEASE_ENDPOINT = 'https://met.liiiu.cn/meting/api'

/** 公共 Meting 节点：某个节点限流/失效时自动切换，音频链接由命中的节点返回 */
export const NETEASE_ENDPOINTS = [
  DEFAULT_NETEASE_ENDPOINT,
  'https://api.qijieya.cn/meting/',
  'https://api.injahow.cn/meting/'
] as const

const NETEASE_ENDPOINT_KEY = 'libretv.music.netease.endpoint'
const NETEASE_ACTIVE_TTL = 10 * 60 * 1000

let activeNeteaseEndpoint = ''
let activeNeteaseAt = 0

function customNeteaseEndpoint(): string {
  if (typeof localStorage === 'undefined') return ''
  try {
    const custom = localStorage.getItem(NETEASE_ENDPOINT_KEY)?.trim()
    if (custom && /^https?:\/\//i.test(custom)) return custom
  } catch {
    // ignore
  }
  return ''
}

/** 设置页展示用：用户自定义节点，或默认节点（不暴露运行时自动切换的节点） */
export function getNeteaseEndpoint(): string {
  return customNeteaseEndpoint() || DEFAULT_NETEASE_ENDPOINT
}

export function setNeteaseEndpoint(endpoint: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    const trimmed = endpoint.trim()
    if (!trimmed || trimmed === DEFAULT_NETEASE_ENDPOINT) {
      localStorage.removeItem(NETEASE_ENDPOINT_KEY)
    } else {
      localStorage.setItem(NETEASE_ENDPOINT_KEY, trimmed)
    }
    activeNeteaseEndpoint = ''
    activeNeteaseAt = 0
    clearOnlineCache()
  } catch {
    // ignore
  }
}

function neteaseCandidates(): string[] {
  const custom = customNeteaseEndpoint()
  if (custom) return [custom]
  const active =
    activeNeteaseEndpoint && Date.now() - activeNeteaseAt < NETEASE_ACTIVE_TTL
      ? activeNeteaseEndpoint
      : ''
  return [active, ...NETEASE_ENDPOINTS.filter((endpoint) => endpoint !== active)].filter(Boolean)
}

function neteaseUrl(endpoint: string, query: string): string {
  return `${endpoint}${endpoint.includes('?') ? '&' : '?'}${query}`
}

async function neteaseJson<T>(
  query: string,
  signal?: AbortSignal,
  timeout = DEFAULT_TIMEOUT
): Promise<{ data: T; endpoint: string }> {
  let lastError: unknown
  for (const endpoint of neteaseCandidates()) {
    try {
      const data = await fetchJson<T>(neteaseUrl(endpoint, query), signal, timeout)
      if (data && typeof data === 'object' && 'error' in (data as Record<string, unknown>)) {
        throw new Error(String((data as Record<string, unknown>).error))
      }
      activeNeteaseEndpoint = endpoint
      activeNeteaseAt = Date.now()
      return { data, endpoint }
    } catch (error) {
      throwIfAborted(signal)
      if (isAbortError(error)) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('网易云聚合节点暂时不可用')
}

export interface NeteaseBoard {
  id: string
  name: string
  description: string
}

export const NETEASE_BOARDS: NeteaseBoard[] = [
  { id: '3778678', name: '热歌榜', description: '网易云音乐热门歌曲 Top 200' },
  { id: '19723756', name: '飙升榜', description: '网易云音乐飙升最快歌曲' },
  { id: '3779629', name: '新歌榜', description: '网易云音乐最新发布流行' },
  { id: '2884035', name: '原创榜', description: '网易云音乐独立原创音乐' }
]

export const NETEASE_SUGGESTIONS = [
  '陈奕迅',
  '周杰伦',
  '林俊杰',
  '薛之谦',
  '邓紫棋',
  '李荣浩',
  '五月天',
  '孙燕姿',
  '毛不易',
  '张学友',
  '告五人',
  '王菲'
] as const

interface MetingRawTrack {
  title?: string
  author?: string
  pic?: string
  url?: string
  lrc?: string
  id?: string | number
}

export function mapNeteaseTrack(raw: unknown, endpoint = getNeteaseEndpoint()): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as MetingRawTrack
  const title = (item.title ?? '').trim()
  const artist = (item.author ?? '').trim() || '未知歌手'
  if (!title) return null

  let songId = item.id != null ? String(item.id).trim() : ''
  if (!songId && item.url) {
    try {
      const u = new URL(item.url, 'http://dummy.com')
      songId = u.searchParams.get('id') || ''
    } catch {
      // ignore
    }
  }
  if (!songId) {
    songId = String(hashString(`${title}-${artist}`))
  }

  const id = `netease-${songId}`
  let cover = item.pic?.trim()
  if (cover && cover.startsWith('http://')) {
    cover = cover.replace(/^http:\/\//i, 'https://')
  }

  const audioUrl =
    item.url?.trim() ||
    neteaseUrl(endpoint, `server=netease&type=url&id=${encodeURIComponent(songId)}`)

  return {
    id,
    title,
    artist,
    album: '网易云音乐',
    duration: 0,
    cover,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'netease',
    providerId: songId,
    url: audioUrl,
    externalUrl: `https://music.163.com/#/song?id=${encodeURIComponent(songId)}`,
    tags: ['网易云', '流行'],
    addedAt: Date.now()
  }
}

export async function fetchNeteaseLyric(
  songId: string,
  options: { signal?: AbortSignal; timeout?: number } = {}
): Promise<string> {
  throwIfAborted(options.signal)
  for (const endpoint of neteaseCandidates()) {
    try {
      const text = await onlineText(
        neteaseUrl(endpoint, `server=netease&type=lrc&id=${encodeURIComponent(songId)}`),
        {
          signal: options.signal,
          timeoutMs: options.timeout ?? 8000,
          maxBytes: LYRIC_MAX_BYTES
        }
      )
      throwIfAborted(options.signal)
      if (text && /\[\d{2}:\d{2}/.test(text)) {
        activeNeteaseEndpoint = endpoint
        activeNeteaseAt = Date.now()
        return text.trim()
      }
    } catch (error) {
      throwIfAborted(options.signal)
      if (isAbortError(error)) throw error
      // 超时、响应过大或节点失效时换下一个节点；用户取消则立即退出。
    }
  }
  return ''
}

export async function searchNetease(
  query: string,
  options: { signal?: AbortSignal; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const keyword = query.trim()
  if (!keyword) return []
  const key = `netease:search:${keyword}:${customNeteaseEndpoint() || 'auto'}`

  return cached(
    key,
    async () => {
      const { data, endpoint } = await neteaseJson<unknown[]>(
        `server=netease&type=search&id=${encodeURIComponent(keyword)}`,
        options.signal
      )
      if (!Array.isArray(data)) return []
      return data
        .map((item) => mapNeteaseTrack(item, endpoint))
        .filter((track): track is MusicTrack => Boolean(track))
    },
    options.force,
    options.signal
  )
}

export async function fetchNeteasePlaylist(
  playlistId: string,
  options: { signal?: AbortSignal; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const id = playlistId.trim()
  if (!id) return []
  const key = `netease:playlist:${id}:${customNeteaseEndpoint() || 'auto'}`

  return cached(
    key,
    async () => {
      const { data, endpoint } = await neteaseJson<unknown[]>(
        `server=netease&type=playlist&id=${encodeURIComponent(id)}`,
        options.signal,
        15000
      )
      if (!Array.isArray(data)) return []
      return data
        .map((item) => mapNeteaseTrack(item, endpoint))
        .filter((track): track is MusicTrack => Boolean(track))
    },
    options.force,
    options.signal
  )
}

// ==================== 无损高品质音乐解析 (FLAC) ====================

export const DEFAULT_FLAC_ENDPOINT = 'https://flac.music.hi.cn'
const FLAC_ENDPOINT_KEY = 'libretv.music.flac.endpoint'

function customFlacEndpoint(): string {
  if (typeof localStorage === 'undefined') return ''
  try {
    let custom = localStorage.getItem(FLAC_ENDPOINT_KEY)?.trim()
    if (custom && /^https?:\/\//i.test(custom)) {
      if (custom.startsWith('http://flac.music.hi.cn')) {
        custom = custom.replace(/^http:\/\//i, 'https://')
      }
      return custom.replace(/\/+$/, '')
    }
  } catch {
    // ignore
  }
  return ''
}

export function getFlacEndpoint(): string {
  return customFlacEndpoint() || DEFAULT_FLAC_ENDPOINT
}

export function setFlacEndpoint(endpoint: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    let trimmed = endpoint.trim().replace(/\/+$/, '')
    if (trimmed.startsWith('http://flac.music.hi.cn')) {
      trimmed = trimmed.replace(/^http:\/\//i, 'https://')
    }
    if (!trimmed || trimmed === DEFAULT_FLAC_ENDPOINT) {
      localStorage.removeItem(FLAC_ENDPOINT_KEY)
    } else {
      localStorage.setItem(FLAC_ENDPOINT_KEY, trimmed)
    }
    clearOnlineCache()
  } catch {
    // ignore
  }
}

export const FLAC_SUGGESTIONS = [
  '晴天',
  '孤勇者',
  '起风了',
  '陈奕迅',
  '林俊杰',
  '周杰伦',
  '海底',
  '富士山下',
  '稻香',
  '七里香',
  '邓紫棋',
  '告五人',
  '王菲',
  '李荣浩'
] as const

interface FlacRawTrack {
  media_id?: string
  platform?: string
  id?: string | number
  name?: string
  artist?: string
  artist_id?: string | number
  album_name?: string
  album_id?: string | number
  pic_url?: string
  duration?: string | number
  minfo?: Array<{ level: string; bitrate: string; format: string; size?: string }>
  time?: number | string
  sign?: string
  link?: string
  hasHQ?: boolean
  hasSQ?: boolean
}

interface FlacApiResponse<T> {
  code: number
  msg: string
  data?: T
}

async function flacPost<T>(
  act: string,
  params: Record<string, string | number | undefined>,
  signal?: AbortSignal,
  timeout = 15000
): Promise<T> {
  throwIfAborted(signal)
  const endpoint = getFlacEndpoint()
  const url = `${endpoint}/ajax.php?act=${encodeURIComponent(act)}`

  // 优先通过原生桥（桌面主进程 / 安卓 OkHttp）请求，避开 WebView 跨域 (CORS) 拦截
  const bridge =
    typeof window !== 'undefined'
      ? (
          window as unknown as {
            libretv?: {
              music?: {
                postForm?: (
                  url: string,
                  form: Record<string, string | number | undefined>
                ) => Promise<string>
              }
            }
          }
        ).libretv
      : undefined

  const flacHeaders = {
    Origin: endpoint,
    Referer: `${endpoint}/`,
    'X-Requested-With': 'XMLHttpRequest'
  }
  let rawText: string
  const musicBridge = typeof window !== 'undefined'
    ? (window as unknown as { libretv?: { music?: { request?: (req: unknown) => Promise<{ text: string }> } } }).libretv?.music
    : undefined
  if (musicBridge?.request) {
    try {
      rawText = (await musicBridge.request({
        url,
        method: 'POST',
        headers: flacHeaders,
        form: params,
        timeoutMs: timeout,
        maxBytes: FLAC_MAX_BYTES
      })).text
    } catch (error) {
      throwIfAborted(signal)
      throw new Error(`原生请求失败：${(error as Error)?.message || String(error)}`)
    }
  } else if (bridge?.music?.postForm) {
    try {
      rawText = await readBoundedBridgeText(() => bridge.music!.postForm!(url, params), {
        signal,
        timeoutMs: timeout,
        maxBytes: FLAC_MAX_BYTES
      })
    } catch (error) {
      throwIfAborted(signal)
      if (isAbortError(error) || (error as Error | undefined)?.name === 'TimeoutError') throw error
      throw new Error(`原生请求失败：${(error as Error)?.message || String(error)}`)
    }
  } else {
    const form = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v != null) form.append(k, String(v))
    }

    rawText = await onlineText(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: 'application/json',
        ...flacHeaders
      },
      body: form,
      signal,
      timeoutMs: timeout,
      maxBytes: FLAC_MAX_BYTES,
      httpError: '无损音乐服务异常'
    })
  }
  throwIfAborted(signal)

  let res: FlacApiResponse<T>
  try {
    res = JSON.parse(rawText) as FlacApiResponse<T>
  } catch {
    throw new Error('无损音乐接口返回了非 JSON 格式')
  }
  if (res.code !== 0) throw new Error(res.msg || '无损音乐接口返回异常')
  return res.data as T
}

export function mapFlacTrack(raw: unknown): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as FlacRawTrack
  const title = (item.name ?? '').trim()
  const artist = (item.artist ?? '').trim() || '未知歌手'
  if (!title) return null

  const rawId = item.id != null ? String(item.id).trim() : ''
  const songId = item.media_id?.trim() || rawId
  if (!songId) return null

  const id = `flac-${songId}`
  let cover = item.pic_url?.trim()
  if (cover && cover.startsWith('http://')) {
    cover = cover.replace(/^http:\/\//i, 'https://')
  }

  const minfo = Array.isArray(item.minfo) ? item.minfo : []
  const hasFlac = minfo.some((m) => m.format?.toLowerCase() === 'flac')
  const tags: string[] = []
  if (hasFlac) tags.push('FLAC', '无损')
  else if (item.hasSQ || minfo.some((m) => Number(m.bitrate) >= 320)) tags.push('SQ 320K')
  else tags.push('解析源')

  const durationSec =
    typeof item.duration === 'number'
      ? item.duration
      : parseInt(String(item.duration || '0'), 10) || 0

  return {
    id,
    title,
    artist,
    album: (item.album_name ?? '').trim() || '单曲',
    duration: durationSec,
    cover,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'flac',
    providerId: songId,
    downloadable: true,
    externalUrl: item.link || undefined,
    tags,
    description: hasFlac ? '无损 FLAC 音质' : '高品质 MP3 音质',
    addedAt: Date.now(),
    flacMeta: {
      time: item.time,
      sign: item.sign,
      minfo
    }
  }
}

export async function searchFlac(
  query: string,
  options: { signal?: AbortSignal; page?: number; size?: number; force?: boolean } = {}
): Promise<MusicTrack[]> {
  const keyword = query.trim()
  if (!keyword) return []
  const page = options.page ?? 1
  const size = options.size ?? 20
  const key = `flac:search:${keyword}:${page}:${size}:${getFlacEndpoint()}`

  return cached(
    key,
    async () => {
      const data = await flacPost<{ list?: unknown[]; total?: number | null }>(
        'search',
        {
          platform: 'myhkw',
          type: 'kw',
          keyword,
          page,
          size
        },
        options.signal
      )
      const list = data?.list
      if (!Array.isArray(list)) return []
      return list.map(mapFlacTrack).filter((track): track is MusicTrack => Boolean(track))
    },
    options.force,
    options.signal
  )
}

export async function resolveFlacTrack(
  track: MusicTrack,
  options: { signal?: AbortSignal; preferredQuality?: 'flac' | '320' | '128' } = {}
): Promise<{ url: string; duration: number; format: string; bitrate: number } | null> {
  if (track.provider !== 'flac') return null
  const songId = track.providerId?.trim()
  if (!songId) return null

  const minfo = track.flacMeta?.minfo || []
  let chosenFormat = 'flac'
  let chosenBitrate = '2000'

  if (minfo.length > 0) {
    if (options.preferredQuality === '320') {
      const match = minfo.find((m) => m.bitrate === '320') || minfo[0]
      chosenFormat = match.format
      chosenBitrate = match.bitrate
    } else if (options.preferredQuality === '128') {
      const match = minfo.find((m) => m.bitrate === '128') || minfo[minfo.length - 1]
      chosenFormat = match.format
      chosenBitrate = match.bitrate
    } else {
      const flacOption = minfo.find((m) => m.format?.toLowerCase() === 'flac')
      if (flacOption) {
        chosenFormat = flacOption.format
        chosenBitrate = flacOption.bitrate
      } else {
        const best = minfo[0]
        chosenFormat = best.format
        chosenBitrate = best.bitrate
      }
    }
  }

  try {
    const data = await flacPost<{
      url?: string
      format?: string
      bitrate?: number | string
      duration?: number | string
      songid?: number | string
    }>(
      'getUrl',
      {
        platform: 'myhkw',
        songid: songId.includes(':') ? songId : `myhkw:kw:${songId}`,
        format: chosenFormat,
        bitrate: chosenBitrate,
        time: track.flacMeta?.time,
        sign: track.flacMeta?.sign
      },
      options.signal,
      12000
    )
    throwIfAborted(options.signal)

    if (!data?.url) return null
    let audioUrl = data.url.trim()
    if (audioUrl.startsWith('http://')) {
      audioUrl = audioUrl.replace(/^http:\/\//i, 'https://')
    }

    return {
      url: audioUrl,
      duration: Number(data.duration) || track.duration,
      format: data.format || chosenFormat,
      bitrate: Number(data.bitrate) || Number(chosenBitrate) || 0
    }
  } catch (error) {
    throwIfAborted(options.signal)
    if (isAbortError(error)) throw error
    return null
  }
}

export async function fetchFlacLyric(
  songId: string,
  time?: string | number,
  sign?: string,
  options: { signal?: AbortSignal } = {}
): Promise<string> {
  if (!songId) return ''
  try {
    const data = await flacPost<string>(
      'getLyric',
      {
        platform: 'myhkw',
        songid: songId.includes(':') ? songId : `myhkw:kw:${songId}`,
        time,
        sign
      },
      options.signal,
      8000
    )
    throwIfAborted(options.signal)
    if (typeof data === 'string' && /\[\d{2}:\d{2}/.test(data)) {
      return data.trim()
    }
    return ''
  } catch (error) {
    throwIfAborted(options.signal)
    if (isAbortError(error)) throw error
    return ''
  }
}
