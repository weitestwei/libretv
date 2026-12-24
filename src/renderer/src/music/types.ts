/** 音乐模块跨页面共享的数据结构（仅渲染层，桌面/安卓通用） */

export type MusicSource = 'demo' | 'local' | 'url' | 'radio' | 'online'

/** 在线音源提供方：公开 API、官方试听与 CC 授权曲库 */
export const ONLINE_PROVIDERS = [
  'audius',
  'itunes',
  'radio-browser',
  'openverse',
  'archive',
  'wikimedia',
  'netease',
  'kuwo',
  'qq',
  'kugou',
  'fivesing',
  'jamendo',
  'ccmixter',
  'fma',
  'flac'
] as const

export type OnlineProvider = (typeof ONLINE_PROVIDERS)[number]

export type MusicQuality = 'flac' | '320k' | '192k' | '128k' | 'unknown'

export interface MusicAudioChoice {
  url: string
  ext: string
  quality: MusicQuality
  bitrate?: number
  size?: number
}

export function isOnlineProvider(value: unknown): value is OnlineProvider {
  return ONLINE_PROVIDERS.some((provider) => provider === value)
}

/** 需要在播放/下载时懒解析新地址的音源（vkey/CDN 直链有时效，不能持久化后直接复用） */
export const LAZY_RESOLVE_PROVIDERS = new Set<OnlineProvider>([
  'archive', 'flac', 'netease', 'kuwo', 'qq', 'kugou', 'fivesing', 'fma'
])

export function isLazyResolveProvider(provider?: OnlineProvider): boolean {
  return Boolean(provider && LAZY_RESOLVE_PROVIDERS.has(provider))
}

export type RepeatMode = 'off' | 'all' | 'one'

export interface MusicTrack {
  id: string
  title: string
  artist: string
  album?: string
  /** 秒；0 表示未知或直播流 */
  duration: number
  /** 远程封面地址 */
  cover?: string
  /** IndexedDB 中的封面 key（本地导入） */
  coverKey?: string
  /** 渐变封面索引 */
  gradient?: number
  source: MusicSource
  /** 网络/示例/电台播放地址 */
  url?: string
  /** IndexedDB 中的音频 key（本地导入） */
  blobKey?: string
  /** 内嵌歌词（LRC 或纯文本） */
  lyrics?: string
  /** 在线音源提供方 */
  provider?: OnlineProvider
  /** 提供方原始 ID（Audius track id / iTunes trackId / Radio Browser stationuuid） */
  providerId?: string
  /** 30 秒官方试听片段（iTunes） */
  preview?: boolean
  /** 提供方允许下载到本地（CC / 公共领域 / 艺术家开启下载） */
  downloadable?: boolean
  /** 原始页面（Audius / Apple Music / 电台主页 / 档案条目） */
  externalUrl?: string
  /** CC / 公共领域许可（Openverse、Wikimedia Commons） */
  license?: string
  licenseUrl?: string
  /** 自定义音源 ID（JSON 清单 / M3U / RSS 导入） */
  customSourceId?: string
  /** 直播流 */
  radio?: boolean
  description?: string
  tags?: string[]
  /** 音质档位（flac / 320k / 192k / 128k / unknown） */
  quality?: MusicQuality
  /** 标称码率 kbps（已知时提供） */
  bitrate?: number
  /** 音源适配器的长期稳定元数据（不存短效 vkey/CDN URL 或 Cookie），用于持久化后恢复懒解析 */
  providerMeta?: Record<string, string | number>
  /** CC / 开放许可源自带的可选音频直链（如 ccMixter 的 FLAC / MP3） */
  audioChoices?: MusicAudioChoice[]
  /** 无损音乐（FLAC）特有元数据，用于按需解析直链与歌词 */
  flacMeta?: {
    time?: number | string
    sign?: string
    minfo?: Array<{ level: string; bitrate: string; format: string; size?: string }>
    bitrate?: string
    format?: string
  }
  /** 内置内容不写入用户持久化数据 */
  builtin?: boolean
  addedAt: number
  fileName?: string
  fileSize?: number
}

export interface MusicPlaylist {
  id: string
  name: string
  description?: string
  trackIds: string[]
  gradient?: number
  builtin?: boolean
  createdAt: number
  updatedAt: number
}

export interface MusicRecent {
  trackId: string
  playedAt: number
  count: number
}

export interface MusicSession {
  currentId: string | null
  queue: string[]
  position: number
  updatedAt: number
}

export interface PersistedMusic {
  version: number
  /** 本地导入 / 自定义网络歌曲 / 自定义电台 */
  userTracks: MusicTrack[]
  /** 在线播放过的曲目与目录电台（有上限，避免无限增长） */
  onlineTracks: MusicTrack[]
  playlists: MusicPlaylist[]
  favorites: string[]
  recents: MusicRecent[]
  volume: number
  rate: number
  repeat: RepeatMode
  shuffle: boolean
  session: MusicSession | null
  seeded: boolean
}

export interface AddUrlTrackPayload {
  url: string
  title?: string
  artist?: string
  cover?: string
  radio?: boolean
  description?: string
}
