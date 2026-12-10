/**
 * 本地持久化：userData/libretv-data.json
 * 存源、直播源、收藏、历史、进度、设置。写入做 300ms 防抖。
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  AppSettings,
  FavoriteItem,
  HistoryItem,
  LiveChannel,
  LiveFavorite,
  LiveSourceConfig,
  SourceConfig,
  StealthSettings
} from '@shared/types'
import { DEFAULT_UA } from './http'
import { BUILTIN_LIVE_NAME, BUILTIN_LIVE_URL } from './builtinLive'
import { isValidRouteOrigin, validRouteId } from '@shared/dyxia'

export interface Db {
  sources: SourceConfig[]
  liveSources: LiveSourceConfig[]
  favorites: FavoriteItem[]
  history: HistoryItem[]
  liveFavorites: LiveFavorite[]
  settings: AppSettings
  liveCache: Record<string, {
    channels: LiveChannel[]
    updatedAt: number
    /** 仅本源读取且未跨 origin 时保留；旧缓存不隐式获得 LAN 权限。 */
    localNetworkOrigin?: string
  }>
  /** 手动添加或直接导入的频道；与可重建的远程订阅缓存分离。 */
  inlineChannels: Record<string, LiveChannel[]>
  /** 内置默认源版本号，用于升级时补齐新增默认源（不会覆盖用户自己的源） */
  defaultsVersion?: number
  /** 内置直播源版本号，独立于点播源迁移 */
  liveDefaultsVersion?: number
}

export const DEFAULT_STEALTH_SETTINGS: StealthSettings = {
  enabled: false,
  hotkey: 'Control+Alt+M',
  panicHotkey: 'Control+Alt+Shift+M',
  template: 'excel',
  hideFromTaskbar: true,
  contentProtection: true,
  muteOnBlur: false,
  resumeOnExit: true,
  trayFallback: true
}

export const DEFAULT_SETTINGS: AppSettings = {
  requestTimeoutMs: 10000,
  autoNext: true,
  rememberProgress: true,
  adFilter: false,
  videoCacheContinuous: true,
  videoCacheMaxMb: 4096,
  defaultUserAgent: DEFAULT_UA,
  searchConcurrency: 10,
  stealth: { ...DEFAULT_STEALTH_SETTINGS }
}

/** 内置默认源（公开采集接口，可能随时间失效，可在源管理中删除/替换）
 *  2026-11 实测（25 个候选源 × 8 部片，单连接吞吐 ÷ 实际码率）：
 *  - 创享资源（光速线路）：8/8 可播，中位 ×6.7，最差 ×3.4，0 卡片
 *  - 光速资源（gsm3u8）：8/8 可播，中位 ×6.6，最差 ×3.2，0 卡片
 *  - 速播资源：7/8 可播，中位 ×9.1，最差 ×2.8，0 卡片
 *  - 新浪资源：7/8 可播，中位 ×6.5，最差 ×2.9，0 卡片
 *  - 非凡API：3/3 可播，最佳线路 ×16.7，0 卡片（1080p 宽屏补充）
 *  - 魔都资源：中位 ×3.6，最差 ×0.7（4K 补充，偶有慢分片）
 *
 *  「倍数」= 源站单连接吞吐 ÷ 视频实际码率；<1 必卡，1~1.5 高概率卡，>2 基本流畅。
 *  选源标准：优先「可播率高 + 最差倍数 > 2 + 卡片数 0」，而不是只看峰值速度。
 *
 *  按 introducedIn 版本分组：迁移时只补「比用户数据版本新」的源，
 *  用户手动删除过的旧版本默认源不会被重新加回。
 */
const DEFAULT_SOURCES: Array<Pick<SourceConfig, 'name' | 'api'> & { introducedIn: number }> = [
  // v1
  { name: '非凡API', api: 'https://cj.ffzyapi.com/api.php/provide/vod', introducedIn: 1 },
  // v2：实测更高画质
  { name: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod', introducedIn: 2 },
  { name: '魔都资源', api: 'https://www.mdzyapi.com/api.php/provide/vod', introducedIn: 2 },
  // v3：备用线路多，卡了可直接换线
  { name: '创享资源', api: 'https://ys.cxkjg.cn/api/provide/vod', introducedIn: 3 },
  // v4：2026-11 横评胜出——全程 0 卡片的稳定源
  { name: '速播资源', api: 'https://subocaiji.com/api.php/provide/vod', introducedIn: 4 },
  { name: '新浪资源', api: 'https://api.xinlangapi.com/xinlangapi.php/provide/vod', introducedIn: 4 },
  // v5：从 TVBox 配置中提取标准苹果 CMS 接口（只保留本次实测可返回 JSON 列表和播放地址的地址）
  { name: '量子资源', api: 'https://lzizy1.com/api.php/provide/vod', introducedIn: 5 },
  { name: '火狐资源', api: 'https://hhzyapi.com/api.php/provide/vod', introducedIn: 5 },
  { name: '虎牙采集', api: 'https://www.huyaapi.com/api.php/provide/vod/from/hym3u8', introducedIn: 5 },
  { name: '暴风资源', api: 'https://app.bfzyapi.com/api.php/provide/vod', introducedIn: 5 },
  { name: '百度采集', api: 'https://api.apibdzy.com/api.php/provide/vod', introducedIn: 5 },
  { name: '淘片资源', api: 'https://taopianapi.com/cjapi/mc/vod/json.html', introducedIn: 5 }
]

/** 从新安装中移除、并在升级时自动停用的失效默认源。
 *  这些 API 或已无法连接，或播放地址大面积 404；
 *  只是停用而非删除，用户可在源管理中重新启用。 */
const RETIRED_DEFAULT_APIS = [
  // v3：API 仍可搜索，但播放页/分片大面积 404
  'https://cj.lziapi.com/api.php/provide/vod',
  'https://bfzyapi.com/api.php/provide/vod',
  // v4：2026-11 实测全部请求失败（DNS/连接不可达）
  'https://www.hongniuzy2.com/api.php/provide/vod',
  'https://ikunzyapi.com/api.php/provide/vod'
]

/** 当前默认源版本：升级时代码里 +1 并在 DEFAULT_SOURCES 加 introducedIn 对应项 */
const CURRENT_DEFAULTS_VERSION = 5

/** 内置直播源版本：新增/替换内置频道时 +1 */
const CURRENT_LIVE_DEFAULTS_VERSION = 1

const BUILTIN_LIVE_SOURCE: LiveSourceConfig = {
  id: 'builtin-live',
  name: BUILTIN_LIVE_NAME,
  url: BUILTIN_LIVE_URL,
  enabled: true,
  createdAt: 0
}

let db: Db | null = null
let dbPath = ''
let saveTimer: NodeJS.Timeout | null = null
let storeReadError: string | null = null

export function getStoreReadError(): string | null {
  return storeReadError
}

export function initStore(): Db {
  if (db) return db
  const dir = app.getPath('userData')
  dbPath = join(dir, 'libretv-data.json')
  try {
    const raw = readFileSync(dbPath, 'utf-8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('本地数据结构无效')
    db = migrate(parsed as Partial<Db>)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      db = fresh()
    } else {
      storeReadError = '读取本地数据失败，已禁用写入以保护原始数据。请先备份应用数据目录并重启重试。'
      db = fresh()
      console.error(`[store] ${storeReadError}`)
    }
  }
  return db
}

export function getDb(): Db {
  if (!db) initStore()
  return db!
}

export function saveNow(): void {
  if (!db) return
  if (storeReadError) throw new Error(storeReadError)
  if (typeof db.settings.videoCacheContinuous !== 'boolean' ||
    !Number.isSafeInteger(db.settings.videoCacheMaxMb) || db.settings.videoCacheMaxMb < 256 || db.settings.videoCacheMaxMb > 16384) {
    throw new Error('视频缓存设置无效：持续缓存必须为布尔值，磁盘额度必须为 256 至 16384 MiB 的整数')
  }
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  const dir = dirname(dbPath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${dbPath}.tmp`
  writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf-8')
  renameSync(tmp, dbPath)
}

export function persist(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      saveNow()
    } catch {
      /* 忽略偶发写失败 */
    }
  }, 300)
}

function fresh(): Db {
  return {
    sources: DEFAULT_SOURCES.map((s, i) => ({
      id: randomUUID(),
      name: s.name,
      api: s.api,
      enabled: true,
      createdAt: Date.now() + i
    })),
    liveSources: [{ ...BUILTIN_LIVE_SOURCE, createdAt: Date.now() }],
    favorites: [],
    history: [],
    liveFavorites: [],
    settings: { ...DEFAULT_SETTINGS },
    liveCache: {},
    inlineChannels: {},
    defaultsVersion: CURRENT_DEFAULTS_VERSION,
    liveDefaultsVersion: CURRENT_LIVE_DEFAULTS_VERSION
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function safeText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && !/[\r\n\0]/.test(value)
}

function validHeaders(value: unknown): boolean {
  if (value === undefined) return true
  const headers = record(value)
  if (!headers || Object.keys(headers).some((key) => key !== 'referer' && key !== 'userAgent')) return false
  return (headers.referer === undefined || safeText(headers.referer, 2048)) &&
    (headers.userAgent === undefined || safeText(headers.userAgent, 1024))
}

function validSource(value: unknown): value is SourceConfig {
  const item = record(value)
  if (!item || (item.provider !== undefined && item.provider !== 'cms' && item.provider !== 'dyxia')) return false
  if (item.provider === 'dyxia' && (item.api !== '' || item.allowLocalNetwork === true || item.headers !== undefined ||
    (item.preferredRouteId !== undefined && !validRouteId(item.preferredRouteId)) ||
    (item.routeLogic !== undefined && !isValidRouteOrigin(item.routeLogic)) ||
    (item.routeCache !== undefined && !isValidRouteOrigin(item.routeCache)) ||
    (item.routeName !== undefined && !safeText(item.routeName, 120)))) return false
  if (item.provider !== 'dyxia' &&
    (item.preferredRouteId !== undefined || item.routeLogic !== undefined || item.routeCache !== undefined || item.routeName !== undefined)) return false
  return Boolean(typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 128 &&
    safeText(item.name, 120) && typeof item.api === 'string' && item.api.length <= 8192 &&
    typeof item.enabled === 'boolean' && (item.allowLocalNetwork === undefined || typeof item.allowLocalNetwork === 'boolean') &&
    validHeaders(item.headers) && Number.isFinite(item.createdAt))
}

function validLiveSource(value: unknown): value is LiveSourceConfig {
  const item = record(value)
  return Boolean(item && typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 128 &&
    safeText(item.name, 120) && typeof item.url === 'string' && item.url.length <= 8192 &&
    typeof item.enabled === 'boolean' && (item.allowLocalNetwork === undefined || typeof item.allowLocalNetwork === 'boolean') &&
    validHeaders(item.headers) && Number.isFinite(item.createdAt))
}

function validHistory(value: unknown): value is HistoryItem {
  const item = record(value)
  return Boolean(item && typeof item.key === 'string' && typeof item.title === 'string' &&
    typeof item.sourceId === 'string' && typeof item.sourceName === 'string' && typeof item.vodId === 'string' &&
    typeof item.episodeIndex === 'number' && Number.isSafeInteger(item.episodeIndex) && item.episodeIndex >= 0 && typeof item.episodeName === 'string' &&
    typeof item.position === 'number' && Number.isFinite(item.position) && item.position >= 0 && typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration >= 0 &&
    typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt))
}

function storedSettings(value: unknown): AppSettings {
  const saved = record(value) ?? {}
  const savedStealth = record(saved.stealth) ?? {}
  const timeout = saved.requestTimeoutMs
  const concurrency = saved.searchConcurrency
  const videoCacheMaxMb = saved.videoCacheMaxMb
  const defaultUserAgent = safeText(saved.defaultUserAgent, 1024) && !/[\r\n\0]/.test(saved.defaultUserAgent)
    ? saved.defaultUserAgent : DEFAULT_SETTINGS.defaultUserAgent
  const template = ['excel', 'code', 'mail', 'doc'].includes(String(savedStealth.template))
    ? savedStealth.template as StealthSettings['template'] : DEFAULT_STEALTH_SETTINGS.template
  return {
    requestTimeoutMs: Number.isSafeInteger(timeout) && (timeout as number) >= 3000 && (timeout as number) <= 60000
      ? timeout as number : DEFAULT_SETTINGS.requestTimeoutMs,
    searchConcurrency: Number.isSafeInteger(concurrency) && (concurrency as number) >= 1 && (concurrency as number) <= 20
      ? concurrency as number : DEFAULT_SETTINGS.searchConcurrency,
    autoNext: typeof saved.autoNext === 'boolean' ? saved.autoNext : DEFAULT_SETTINGS.autoNext,
    rememberProgress: typeof saved.rememberProgress === 'boolean' ? saved.rememberProgress : DEFAULT_SETTINGS.rememberProgress,
    adFilter: typeof saved.adFilter === 'boolean' ? saved.adFilter : DEFAULT_SETTINGS.adFilter,
    videoCacheContinuous: typeof saved.videoCacheContinuous === 'boolean' ? saved.videoCacheContinuous : DEFAULT_SETTINGS.videoCacheContinuous,
    videoCacheMaxMb: Number.isSafeInteger(videoCacheMaxMb) && (videoCacheMaxMb as number) >= 256 && (videoCacheMaxMb as number) <= 16384
      ? videoCacheMaxMb as number : DEFAULT_SETTINGS.videoCacheMaxMb,
    defaultUserAgent,
    stealth: {
      enabled: typeof savedStealth.enabled === 'boolean' ? savedStealth.enabled : DEFAULT_STEALTH_SETTINGS.enabled,
      hotkey: safeText(savedStealth.hotkey, 80) ? savedStealth.hotkey : DEFAULT_STEALTH_SETTINGS.hotkey,
      panicHotkey: safeText(savedStealth.panicHotkey, 80) ? savedStealth.panicHotkey : DEFAULT_STEALTH_SETTINGS.panicHotkey,
      template,
      hideFromTaskbar: typeof savedStealth.hideFromTaskbar === 'boolean' ? savedStealth.hideFromTaskbar : DEFAULT_STEALTH_SETTINGS.hideFromTaskbar,
      contentProtection: typeof savedStealth.contentProtection === 'boolean' ? savedStealth.contentProtection : DEFAULT_STEALTH_SETTINGS.contentProtection,
      muteOnBlur: typeof savedStealth.muteOnBlur === 'boolean' ? savedStealth.muteOnBlur : DEFAULT_STEALTH_SETTINGS.muteOnBlur,
      resumeOnExit: typeof savedStealth.resumeOnExit === 'boolean' ? savedStealth.resumeOnExit : DEFAULT_STEALTH_SETTINGS.resumeOnExit,
      trayFallback: typeof savedStealth.trayFallback === 'boolean' ? savedStealth.trayFallback : DEFAULT_STEALTH_SETTINGS.trayFallback
    }
  }
}

function migrate(partial: Partial<Db>): Db {
  const base = fresh()
  const savedSettings = record(partial.settings) ?? {}
  const savedStealth = record(savedSettings.stealth) ?? {}
  const db: Db = {
    sources: Array.isArray(partial.sources) ? partial.sources.filter(validSource) : base.sources,
    liveSources: Array.isArray(partial.liveSources) ? partial.liveSources.filter(validLiveSource) : base.liveSources,
    favorites: Array.isArray(partial.favorites) ? partial.favorites : [],
    history: Array.isArray(partial.history) ? partial.history.filter(validHistory) : [],
    liveFavorites: Array.isArray(partial.liveFavorites) ? partial.liveFavorites : [],
    // stealth 是嵌套对象，必须单独合并，否则老数据会把新增字段整块覆盖掉
    settings: storedSettings(partial.settings),
    liveCache: partial.liveCache && typeof partial.liveCache === 'object' ? partial.liveCache : {},
    inlineChannels:
      partial.inlineChannels && typeof partial.inlineChannels === 'object' ? partial.inlineChannels : {},
    defaultsVersion: partial.defaultsVersion ?? 0,
    liveDefaultsVersion: partial.liveDefaultsVersion ?? 0
  }

  // Older versions stored user-owned inline playlists in the refreshable cache.
  // Migrate only sources without a remote URL so clearing subscriptions cannot erase them.
  for (const source of db.liveSources) {
    if (source.url || db.inlineChannels[source.id]) continue
    const cached = db.liveCache[source.id]
    if (!cached?.channels?.length) continue
    db.inlineChannels[source.id] = cached.channels
    delete db.liveCache[source.id]
  }

  // Version upgrade: add only defaults newer than the user's stored version.
  // 用户手动删除过的旧版本默认源不会被加回。
  const currentVersion = db.defaultsVersion ?? 0
  if (currentVersion < CURRENT_DEFAULTS_VERSION) {
    // 停用已失效的默认源（保留条目，用户可自行重新启用）。
    // RETIRED_DEFAULT_APIS 是累计列表，任何跨版本升级都统一应用一次。
    const retired = new Set(RETIRED_DEFAULT_APIS.map((a) => a.toLowerCase()))
    for (const source of db.sources) {
      if (retired.has(source.api.toLowerCase())) source.enabled = false
    }
    const existing = new Set(db.sources.map((s) => s.api.toLowerCase()))
    for (const def of DEFAULT_SOURCES) {
      if (def.introducedIn > currentVersion && !existing.has(def.api.toLowerCase())) {
        db.sources.push({
          id: randomUUID(),
          name: def.name,
          api: def.api,
          enabled: true,
          createdAt: Date.now()
        })
      }
    }
    db.defaultsVersion = CURRENT_DEFAULTS_VERSION
  }

  // 内置直播源：只补一次；用户删除后版本号已推进，不会被反复加回
  if ((db.liveDefaultsVersion ?? 0) < CURRENT_LIVE_DEFAULTS_VERSION) {
    if (!db.liveSources.some((source) => source.url === BUILTIN_LIVE_URL)) {
      db.liveSources.unshift({ ...BUILTIN_LIVE_SOURCE, createdAt: Date.now() })
    }
    db.liveDefaultsVersion = CURRENT_LIVE_DEFAULTS_VERSION
  }

  return db
}
