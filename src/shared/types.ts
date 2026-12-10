/** 跨进程共享的类型定义 */

export interface SourceHeaders {
  /** 播放/请求时附加的 Referer */
  referer?: string
  /** 覆盖 User-Agent */
  userAgent?: string
}

/** 点播源；dyxia 使用发现到的线路提供首页、详情和播放。 */
export interface SourceConfig {
  id: string
  name: string
  /** 旧配置未指定时按 cms 处理。 */
  provider?: 'cms' | 'dyxia'
  /** 仅 dyxia 使用；从原生发现结果中选择，不接受自定义线路地址。 */
  preferredRouteId?: string
  /** 仅 dyxia 使用；已选择线路的 API 基址（由发现结果写入）。 */
  routeLogic?: string
  /** 仅 dyxia 使用；已选择线路的资源基址（由发现结果写入）。 */
  routeCache?: string
  /** 仅 dyxia 使用；已选择线路的显示名称。 */
  routeName?: string
  /** CMS 接口地址；dyxia 不使用此字段，保存为空字符串。 */
  api: string
  enabled: boolean
  /** 手动授权：仅此源 origin（协议、主机、端口）的 RFC1918 / ULA 地址，不含回环或链路本地 */
  allowLocalNetwork?: boolean
  headers?: SourceHeaders
  createdAt: number
}

export interface DiscoveredRoute {
  id: string
  name: string
  logic: string
  cache: string
}

export interface RouteDiscoveryResult {
  routes: DiscoveredRoute[]
  fetchedAt: number
  /** 获取失败的引导源，不代表已发现线路可通过业务初始化。 */
  errors: Array<{ source: string; error: string }>
}

/** 苹果CMS 影片对象（字段随源站不同略有差异） */
export interface VodItem {
  vod_id: string | number
  vod_name: string
  vod_pic?: string
  vod_remarks?: string
  vod_year?: string
  vod_area?: string
  vod_lang?: string
  vod_actor?: string
  vod_director?: string
  vod_content?: string
  type_name?: string
  vod_play_from?: string
  vod_play_url?: string
  [key: string]: unknown
}

/** 单源搜索结果 */
export interface SourceSearchResult {
  sourceId: string
  sourceName: string
  api: string
  items: VodItem[]
  error?: string
  tookMs: number
}

/** 苹果CMS 分类（type_id / type_name） */
export interface CmsClass {
  id: string
  name: string
}

/** 单源浏览结果（含分页信息） */
export interface VodPage {
  items: VodItem[]
  page: number
  pageCount: number
  total: number
  classes: CmsClass[]
}

/** 跨源搜索/浏览里单个源的表现 */
export interface SourceStat {
  sourceId: string
  sourceName: string
  count: number
  tookMs: number
  ok: boolean
  error?: string
}

/** 发现页 / 分类浏览响应 */
export interface BrowseResponse {
  items: AggregatedItem[]
  page: number
  pageCount: number
  total: number
  stats: SourceStat[]
  cached: boolean
  /** 分类浏览未命中时退回热词搜索的来源名；有值时界面应标注这是兜底结果 */
  fallbackSources?: string[]
}

/** 首页榜单响应 */
export interface HomeResponse {
  rows: Array<{
    key: string
    title: string
    subtitle?: string
    items: AggregatedItem[]
    error?: string
  }>
  updatedAt: number
  cached: boolean
  /** 来自上次启动的持久化快照，界面可先渲染再后台刷新 */
  stale?: boolean
}

/** 分页搜索响应 */
export interface SearchResponse extends BrowseResponse {
  keyword: string
}

export interface CacheStats {
  entries: number
  bytes: number
  /** 本地视频缓存占用的磁盘字节数。 */
  videoBytes?: number
  hits: number
  misses: number
  /** 视频缓存磁盘额度（字节）；未配置时省略。 */
  videoQuotaBytes?: number
  /** 当前播放会话的分片缓存状态；无会话时省略。 */
  activeVideoCache?: VideoCacheStatus
}


/** 聚合结果中的一个来源引用 */
export interface AggregatedSourceRef {
  sourceId: string
  sourceName: string
  api: string
  vod: VodItem
}

/** 跨源聚合后的影片卡片 */
export interface AggregatedItem {
  key: string
  name: string
  year?: string
  pic?: string
  typeName?: string
  remarks?: string
  area?: string
  lang?: string
  sources: AggregatedSourceRef[]
}

export interface Episode {
  name: string
  url: string
}

export interface PlayLine {
  name: string
  episodes: Episode[]
}

export type PlayKind = 'hls' | 'flv' | 'other'

/** 当前剧集的视频缓存进度；所有时间值均为秒。 */
export interface VideoCacheStatus {
  state: 'idle' | 'downloading' | 'complete' | 'limited' | 'error'
  cachedUntil: number
  duration: number
  cachedSegments: number
  totalSegments: number
  cacheBytes: number
  error?: string
}

export interface ResolvePlayParams {
  url: string
  referer?: string
  userAgent?: string
  sourceId?: string
  liveSourceId?: string
}

/** Android 原生播放参数；网络授权由原生保存源及一次性票据复验。 */
export interface NativePlayParams extends ResolvePlayParams {
  kind?: PlayKind
  title?: string
  pic?: string
  /** 秒 */
  startAt?: number
  historyKey?: string
  vodId?: string
  sourceName?: string
  episodeIndex?: number
  episodeName?: string
  lineIndex?: number
  lineName?: string
  /** 嵌套 HLS：原生数据源先展平播放列表。 */
  nested?: boolean
  live?: boolean
  /** 原生签发的一次性票据，前端只原样传递。 */
  playTicket?: string
  localNetworkOrigin?: never
  lines?: PlayLine[]
}

export interface PlayInfo {
  lines: PlayLine[]
  vod: VodItem
}

/** 观看历史 / 续播记录 */
export interface HistoryItem {
  /** `${sourceId}:${vodId}` */
  key: string
  title: string
  pic?: string
  sourceId: string
  sourceName: string
  vodId: string
  episodeIndex: number
  episodeName: string
  /** 播放线路（用于从原线路续播） */
  lineIndex?: number
  lineName?: string
  /** 播放位置（秒） */
  position: number
  /** 总时长（秒），未知为 0 */
  duration: number
  updatedAt: number
}

export interface FavoriteItem {
  key: string
  title: string
  pic?: string
  sourceId: string
  sourceName: string
  vodId: string
  addedAt: number
}

/** IPTV 直播源订阅 */
export interface LiveSourceConfig {
  id: string
  name: string
  /** m3u/m3u8/txt 订阅地址 */
  url: string
  enabled: boolean
  /** 手动授权：仅此源 origin（协议、主机、端口）的 RFC1918 / ULA 地址，不含回环或链路本地 */
  allowLocalNetwork?: boolean
  headers?: SourceHeaders
  createdAt: number
}

export interface LiveChannel {
  id: string
  name: string
  url: string
  group: string
  logo?: string
  tvgId?: string
  /** 分片本身还是播放列表的嵌套 HLS：桌面 hls.js 支持，安卓 ExoPlayer 不支持 */
  nested?: boolean
  headers?: SourceHeaders
}

export interface LiveFavorite {
  id: string
  name: string
  url: string
  group: string
  sourceId: string
  addedAt: number
}

/** 伪装界面模板 */
export type StealthTemplate = 'excel' | 'code' | 'mail' | 'doc'

/** disguise：整窗伪装；hide：窗口直接从屏幕/任务栏消失 */
export type StealthMode = 'disguise' | 'hide'

export interface StealthHotkeyStatus {
  normal: boolean
  panic: boolean
}

export interface StealthSettings {
  enabled: boolean
  /** Electron accelerator，例如 Control+Alt+M */
  hotkey: string
  /** 紧急隐身快捷键 */
  panicHotkey: string
  template: StealthTemplate
  /** 伪装时从任务栏/Alt-Tab 移除 */
  hideFromTaskbar: boolean
  /** 尝试阻止截屏/录屏（Windows 10 2004+） */
  contentProtection: boolean
  /** 窗口失焦时自动静音 */
  muteOnBlur: boolean
  /** 退出伪装后恢复进入前的播放状态 */
  resumeOnExit: boolean
  /** 隐身后保留托盘图标作为恢复入口 */
  trayFallback: boolean
}

export interface StealthRuntimeState {
  active: boolean
  mode: StealthMode | null
  template: StealthTemplate
  hotkeyStatus: StealthHotkeyStatus
  platformSupported: boolean
}

export interface StealthEnterPayload {
  mode: StealthMode
  template: StealthTemplate
}

export interface AppSettings {
  requestTimeoutMs: number
  autoNext: boolean
  rememberProgress: boolean
  /** 保守过滤广告分片（默认关闭） */
  adFilter: boolean
  /** 暂停时仍持续缓存当前剧集，默认开启。 */
  videoCacheContinuous: boolean
  /** 视频缓存磁盘额度（MiB），256..16384 的整数，默认 4096。 */
  videoCacheMaxMb: number
  defaultUserAgent: string
  searchConcurrency: number
  stealth: StealthSettings
}

export interface TestResult {
  sourceId: string
  ok: boolean
  latencyMs: number
  error?: string
}

export interface ImportResult {
  addedSources: SourceConfig[]
  addedLiveSources: LiveSourceConfig[]
  skipped: number
}

export interface LiveChannelResult {
  channels: LiveChannel[]
  error?: string
  tookMs: number
}
