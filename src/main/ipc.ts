import { ipcMain, shell, BrowserWindow, app, dialog, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AppSettings,
  BrowseResponse,
  FavoriteItem,
  HistoryItem,
  ImportResult,
  LiveChannel,
  LiveFavorite,
  LiveSourceConfig,
  SearchResponse,
  RouteDiscoveryResult,
  SourceConfig,
  TestResult
} from '@shared/types'
import { IPC } from '@shared/ipc'
import type { SearchPageRequest, SearchPageResponse, SearchProgress } from '@shared/search'
import { getUpdater } from './updater'
import { cmsSearch } from './cms'
import { aggregateResults } from './aggregator'
import {
  browseCatalog,
  clearCatalogCache,
  getCacheStats,
  getDetail,
  markSourceHealthy,
  searchCatalog,
  type CatalogCategory,
  type SortMode
} from './catalog'
import { clearDyxiaSessions } from './dyxiaApi'
import {
  buildProxyUrl, clearVideoCache, configureVideoCache, getVideoCacheStats,
  prewarmPlayback, revokeLocalNetworkOrigin, startPlaybackCache, startProxy,
  stopPlaybackCache, updatePlaybackCache, warmSeek
} from './proxy'
import { clearHomeSnapshot, getHome } from './homeCache'
import { parseM3U } from './m3u'
import { BUILTIN_LIVE_CHANNELS, BUILTIN_LIVE_URL } from './builtinLive'
import { getDb, persist } from './store'
import { buildImport, parseSubscription } from './subscriptions'
import {
  buildHeaders, fetchWithTimeout, parseHttpUrl, readBoundedBytes, readBoundedText,
  responseLocalNetworkOrigin, sourceLocalNetworkOrigin
} from './http'
import { refererFromApi } from '@shared/vod'
import { DYXIA_ROUTE_REQUIRED_MESSAGE, isCatalogSource, isDyxiaSource, isSupportedSource, validRouteId } from '@shared/dyxia'
import { discoverDyxiaRoutes } from './dyxiaDiscovery'
import { dyxiaHome } from './dyxiaApi'
import {
  enterStealth,
  exitStealth,
  getStealthState,
  refreshStealthShortcuts,
  setStealthRecording
} from './stealth'

const MAX_LIVE_PLAYLIST_BYTES = 16 * 1024 * 1024
const MAX_SUBSCRIPTION_BYTES = 8 * 1024 * 1024
const NETWORK_TEXT_TIMEOUT_MS = 20_000
const HEADER_VALUE_MAX_LENGTH = 2048
const SOURCE_NAME_MAX_LENGTH = 120
const DEFAULT_UA_MAX_LENGTH = 1024
const sourceAuthorizationEpochs = new Map<string, number>()
let sourceAuthorizationSerial = 0

function sourceAuthorizationKey(kind: 'vod' | 'live', id: string): string {
  return `${kind}:${id}`
}

function sourceAuthorizationEpoch(kind: 'vod' | 'live', id: string): number {
  return sourceAuthorizationEpochs.get(sourceAuthorizationKey(kind, id)) ?? 0
}

function advanceSourceAuthorizationEpoch(kind: 'vod' | 'live', id: string): void {
  sourceAuthorizationEpochs.set(sourceAuthorizationKey(kind, id), ++sourceAuthorizationSerial)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function requireTrimmedString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length > maxLength || /[\r\n\0]/.test(value)) {
    throw new Error(`${label}无效`)
  }
  return value.trim()
}

function validateHeaders(value: unknown): { referer?: string; userAgent?: string } | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'referer' && key !== 'userAgent')) {
    throw new Error('请求头配置无效')
  }
  const referer = value.referer === undefined ? undefined : requireTrimmedString(value.referer, 'Referer', HEADER_VALUE_MAX_LENGTH)
  const userAgent = value.userAgent === undefined ? undefined : requireTrimmedString(value.userAgent, 'User-Agent', 1024)
  return referer || userAgent ? { referer: referer || undefined, userAgent: userAgent || undefined } : undefined
}

function validateSourcePatch(value: unknown): asserts value is Partial<SourceConfig> & { id: string } {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || value.id.length > 128) throw new Error('源配置无效')
  const allowed = new Set(['id', 'name', 'api', 'provider', 'enabled', 'allowLocalNetwork', 'headers'])
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('源配置包含未知字段')
  if (value.name !== undefined) requireTrimmedString(value.name, '源名称', SOURCE_NAME_MAX_LENGTH)
  if (value.api !== undefined && typeof value.api !== 'string') throw new Error('源地址无效')
  if (value.provider !== undefined && value.provider !== 'cms' && value.provider !== 'dyxia') throw new Error('源类型无效')
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') throw new Error('源启用状态无效')
  if (value.allowLocalNetwork !== undefined && typeof value.allowLocalNetwork !== 'boolean') throw new Error('局域网授权状态无效')
  if (value.headers !== undefined) validateHeaders(value.headers)
}

function validateSettingsPatch(value: unknown): asserts value is Partial<AppSettings> {
  if (!isRecord(value)) throw new Error('设置无效')
  const allowed = new Set(['requestTimeoutMs', 'autoNext', 'rememberProgress', 'adFilter', 'defaultUserAgent', 'searchConcurrency', 'stealth', 'videoCacheContinuous', 'videoCacheMaxMb'])
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('设置包含未知字段')
  if (value.requestTimeoutMs !== undefined && (!Number.isSafeInteger(value.requestTimeoutMs) || (value.requestTimeoutMs as number) < 3000 || (value.requestTimeoutMs as number) > 60000)) {
    throw new Error('请求超时必须为 3000 至 60000 毫秒的整数')
  }
  if (value.searchConcurrency !== undefined && (!Number.isSafeInteger(value.searchConcurrency) || (value.searchConcurrency as number) < 1 || (value.searchConcurrency as number) > 20)) {
    throw new Error('搜索并发数必须为 1 至 20 的整数')
  }
  if (value.videoCacheMaxMb !== undefined && (!Number.isSafeInteger(value.videoCacheMaxMb) || (value.videoCacheMaxMb as number) < 256 || (value.videoCacheMaxMb as number) > 16384)) {
    throw new Error('视频缓存额度必须为 256 至 16384 MiB 的整数')
  }
  for (const key of ['autoNext', 'rememberProgress', 'adFilter', 'videoCacheContinuous'] as const) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error(`设置 ${key} 无效`)
  }
  if (value.defaultUserAgent !== undefined) requireTrimmedString(value.defaultUserAgent, '默认 User-Agent', DEFAULT_UA_MAX_LENGTH)
  if (value.stealth !== undefined) {
    const stealth = value.stealth
    const stealthKeys = new Set(['enabled', 'hotkey', 'panicHotkey', 'template', 'hideFromTaskbar', 'contentProtection', 'muteOnBlur', 'resumeOnExit', 'trayFallback'])
    if (!isRecord(stealth) || Object.keys(stealth).some((key) => !stealthKeys.has(key))) throw new Error('隐私模式设置无效')
    for (const key of ['enabled', 'hideFromTaskbar', 'contentProtection', 'muteOnBlur', 'resumeOnExit', 'trayFallback']) {
      if (stealth[key] !== undefined && typeof stealth[key] !== 'boolean') throw new Error(`隐私模式设置 ${key} 无效`)
    }
    for (const key of ['hotkey', 'panicHotkey'] as const) {
      if (stealth[key] !== undefined) requireTrimmedString(stealth[key], key, 80)
    }
    if (stealth.template !== undefined && !['excel', 'code', 'mail', 'doc'].includes(String(stealth.template))) throw new Error('隐私模式模板无效')
  }
}


export function registerIpc(isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  const db = () => getDb()
  const issuedPlaybackUrls = new Map<string, { senderId: number; sourceId?: string; kind?: 'vod' | 'live' }>()
  const playbackOwners = new Map<number, { sessionId?: string; sourceId?: string; kind?: 'vod' | 'live' }>()
  const searchOwners = new Map<number, Map<string, AbortController>>()
  const retireSearches = (senderId: number): void => {
    const searches = searchOwners.get(senderId)
    searchOwners.delete(senderId)
    searches?.forEach((controller) => controller.abort(new Error('搜索已取消')))
  }
  const observedSenders = new WeakSet<Electron.WebContents>()
  const releasePlayback = (senderId: number): void => {
    const owner = playbackOwners.get(senderId)
    playbackOwners.delete(senderId)
    if (owner?.sessionId) stopPlaybackCache(owner.sessionId)
  }
  const retirePlaybackSource = (kind: 'vod' | 'live', sourceId: string): void => {
    for (const [senderId, owner] of playbackOwners) {
      if (owner.kind === kind && owner.sourceId === sourceId) releasePlayback(senderId)
    }
    for (const [url, issued] of issuedPlaybackUrls) {
      if (issued.kind === kind && issued.sourceId === sourceId) issuedPlaybackUrls.delete(url)
    }
  }
  const configurePlaybackCache = (): void => configureVideoCache({
    directory: join(app.getPath('userData'), 'video-cache'),
    enabled: db().settings.videoCacheContinuous,
    maxBytes: db().settings.videoCacheMaxMb * 1024 * 1024
  })
  const observePlaybackSender = (sender: Electron.WebContents): void => {
    if (observedSenders.has(sender)) return
    observedSenders.add(sender)
    const retire = (): void => {
      releasePlayback(sender.id)
      retireSearches(sender.id)
      for (const [url, issued] of issuedPlaybackUrls) {
        if (issued.senderId === sender.id) issuedPlaybackUrls.delete(url)
      }
    }
    sender.once('destroyed', retire)
    sender.on('render-process-gone', retire)
    sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) retire()
    })
    sender.on('did-frame-navigate', (_event, _url, _responseCode, _statusText, isMainFrame) => {
      if (isMainFrame) retire()
    })
  }
  const handle = <T extends unknown[]>(channel: string, listener: (event: IpcMainInvokeEvent, ...args: T) => unknown): void => {
    ipcMain.handle(channel, (event, ...args: T) => {
      if (!isTrustedSender(event)) throw new Error('Untrusted IPC sender')
      return listener(event, ...args)
    })
  }
  const currentAuthorizationEpoch = (kind: 'vod' | 'live', id: string): number => Math.max(
    sourceAuthorizationEpochs.get(sourceAuthorizationKey(kind, '*')) ?? 0,
    sourceAuthorizationEpoch(kind, id)
  )
  const routeResults = new Map<string, { source: SourceConfig; result: RouteDiscoveryResult }>()
  const routeRequests = new Map<string, { controller: AbortController; promise: Promise<RouteDiscoveryResult> }>()
  const retireRoutes = (id: string): void => {
    routeResults.delete(id)
    routeRequests.get(id)?.controller.abort(new Error('源配置已变更，请重新获取线路'))
    routeRequests.delete(id)
  }
  handle(IPC.sourcesList, () => db().sources)

  handle(IPC.sourcesDiscover, (_e, id: string): Promise<RouteDiscoveryResult> => {
    const source = db().sources.find((item) => item.id === id)
    if (!source || source.provider !== 'dyxia' || !source.enabled) throw new Error('请启用已保存的线路发现源')
    const existing = routeRequests.get(id)
    if (existing) return existing.promise
    if (routeRequests.size >= 3) throw new Error('线路发现任务过多，请稍后重试')
    routeResults.delete(id)
    const controller = new AbortController()
    const promise = discoverDyxiaRoutes({ timeoutMs: db().settings.requestTimeoutMs, signal: controller.signal })
      .then((result) => {
        if (db().sources.find((item) => item.id === id) !== source || controller.signal.aborted) {
          throw new Error('源配置已变更，请重新获取线路')
        }
        routeResults.set(id, { source, result })
        return result
      }).finally(() => {
        if (routeRequests.get(id)?.controller === controller) routeRequests.delete(id)
      })
    routeRequests.set(id, { controller, promise })
    return promise
  })

  handle(IPC.sourcesSelectRoute, (_e, payload: { id: string; routeId: string }): SourceConfig => {
    if (!isRecord(payload) || typeof payload.id !== 'string' || !validRouteId(payload.routeId)) throw new Error('线路选择参数无效')
    const index = db().sources.findIndex((item) => item.id === payload.id)
    const source = db().sources[index]
    const found = routeResults.get(payload.id)
    if (!source || source.provider !== 'dyxia' || !source.enabled || found?.source !== source ||
      Date.now() - found.result.fetchedAt > 10 * 60 * 1000 || !found.result.routes.some((route) => route.id === payload.routeId)) {
      throw new Error('请先刷新线路，再从本次发现结果中选择')
    }
    const updated = {
      ...source,
      preferredRouteId: payload.routeId,
      routeLogic: found.result.routes.find((route) => route.id === payload.routeId)!.logic,
      routeCache: found.result.routes.find((route) => route.id === payload.routeId)!.cache,
      routeName: found.result.routes.find((route) => route.id === payload.routeId)!.name
    }
    retirePlaybackSource('vod', payload.id)
    advanceSourceAuthorizationEpoch('vod', payload.id)
    db().sources[index] = updated
    routeResults.set(payload.id, { source: updated, result: found.result })
    clearDyxiaSessions()
    persist()
    return updated
  })

  handle(
    IPC.sourcesAdd,
    (_e, payload: { name: string; api: string; provider?: SourceConfig['provider']; referer?: string; userAgent?: string; allowLocalNetwork?: boolean }) => {
      if (!isRecord(payload)) throw new Error('源配置无效')
      if (payload.provider !== undefined && payload.provider !== 'cms' && payload.provider !== 'dyxia') throw new Error('源类型无效')
      if ('preferredRouteId' in payload || 'routeLogic' in payload || 'routeCache' in payload || 'routeName' in payload) {
        throw new Error('请从已发现线路中选择')
      }
      const discoveryOnly = payload.provider === 'dyxia'
      const rawApi = requireTrimmedString(payload.api, '源地址', 8192)
      if (discoveryOnly && (rawApi || payload.allowLocalNetwork === true || payload.referer || payload.userAgent)) {
        throw new Error('线路发现源不接受 API 地址、请求头或局域网权限')
      }
      const api = discoveryOnly ? '' : parseHttpUrl(rawApi).toString()
      const name = requireTrimmedString(payload.name ?? '', '源名称', SOURCE_NAME_MAX_LENGTH)
      if (payload.allowLocalNetwork !== undefined && typeof payload.allowLocalNetwork !== 'boolean') throw new Error('局域网授权状态无效')
      const headers = validateHeaders({ referer: payload.referer, userAgent: payload.userAgent })
      const source: SourceConfig = {
        id: randomUUID(),
        name: name || (discoveryOnly ? '电影侠线路发现' : new URL(api).hostname),
        ...(payload.provider ? { provider: payload.provider } : {}),
        api,
        enabled: true,
        allowLocalNetwork: payload.allowLocalNetwork === true,
        headers,
        createdAt: Date.now()
      }
      db().sources.push(source)
      persist()
      return source
    }
  )

  handle(IPC.sourcesUpdate, (_e, rawPatch: Partial<SourceConfig> & { id: string }) => {
    validateSourcePatch(rawPatch)
    const patch = rawPatch
    const list = db().sources
    const idx = list.findIndex((s) => s.id === patch.id)
    if (idx === -1) return null
    const previous = list[idx]
    if (patch.provider !== undefined && patch.provider !== (previous.provider ?? 'cms')) throw new Error('编辑时不能更换源类型')
    const discoveryOnly = previous.provider === 'dyxia'
    const rawApi = patch.api !== undefined ? requireTrimmedString(patch.api, '源地址', 8192) : previous.api
    const name = patch.name !== undefined ? requireTrimmedString(patch.name, '源名称', SOURCE_NAME_MAX_LENGTH) : previous.name
    const headers = patch.headers !== undefined ? validateHeaders(patch.headers) : previous.headers
    if (discoveryOnly && (rawApi || headers || patch.allowLocalNetwork === true)) throw new Error('线路发现源不接受 API 地址、请求头或局域网权限')
    const api = discoveryOnly ? '' : parseHttpUrl(rawApi).toString()
    const apiChanged = api !== previous.api
    retireRoutes(patch.id)
    let originChanged = apiChanged
    try { originChanged = parseHttpUrl(api).origin !== parseHttpUrl(previous.api).origin } catch { /* 允许修复旧版保存的无效地址。 */ }
    list[idx] = {
      ...previous, ...patch, name, api, headers,
      allowLocalNetwork: originChanged ? false : patch.allowLocalNetwork === undefined
        ? previous.allowLocalNetwork === true : patch.allowLocalNetwork === true
    }
    const previousOrigin = sourceLocalNetworkOrigin(previous)
    if (apiChanged || name !== previous.name || JSON.stringify(headers) !== JSON.stringify(previous.headers) || previous.allowLocalNetwork !== list[idx].allowLocalNetwork || previous.enabled !== list[idx].enabled) {
      retirePlaybackSource('vod', patch.id)
      advanceSourceAuthorizationEpoch('vod', patch.id)
      clearCatalogCache()
      clearHomeSnapshot()
      markSourceHealthy(patch.id)
    }
    if (previousOrigin && (!list[idx].enabled || sourceLocalNetworkOrigin(list[idx]) !== previousOrigin)) {
      revokeLocalNetworkOrigin(previousOrigin)
    }
    persist()
    return list[idx]
  })

  handle(IPC.sourcesRemove, (_e, id: string) => {
    if (typeof id !== 'string' || !id || id.length > 128) throw new Error('源 ID 无效')
    const source = db().sources.find((s) => s.id === id)
    retireRoutes(id)
    retirePlaybackSource('vod', id)
    const origin = source && sourceLocalNetworkOrigin(source)
    if (source) advanceSourceAuthorizationEpoch('vod', id)
    if (origin) revokeLocalNetworkOrigin(origin)
    db().sources = db().sources.filter((s) => s.id !== id)
    clearCatalogCache()
    clearHomeSnapshot()
    persist()
    return true
  })

  handle(IPC.sourcesTest, async (_e, id: string): Promise<TestResult> => {
    const source = db().sources.find((s) => s.id === id)
    if (!source) return { sourceId: id, ok: false, latencyMs: 0, error: '源不存在' }
    if (isDyxiaSource(source)) {
      const started = Date.now()
      try {
        const home = await dyxiaHome(source, { timeoutMs: db().settings.requestTimeoutMs })
        markSourceHealthy(id)
        return {
          sourceId: id,
          ok: true,
          latencyMs: Date.now() - started,
          error: home.items.length === 0 ? '连通，但首页暂无内容（可用）' : undefined
        }
      } catch (err) {
        return { sourceId: id, ok: false, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : '线路请求失败' }
      }
    }
    if (!isCatalogSource(source)) return { sourceId: id, ok: false, latencyMs: 0, error: DYXIA_ROUTE_REQUIRED_MESSAGE }
    const started = Date.now()
    try {
      const items = await cmsSearch(source, '测试', 1, {
        timeoutMs: db().settings.requestTimeoutMs,
        defaultUa: db().settings.defaultUserAgent
      })
      const latencyMs = Date.now() - started
      // 能返回合法 JSON 即视为连通；手动测活成功立即解除冷却
      markSourceHealthy(id)
      return { sourceId: id, ok: true, latencyMs, error: items.length === 0 ? '连通，但该关键词无结果（可用）' : undefined }
    } catch (err) {
      return {
        sourceId: id,
        ok: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  handle(IPC.sourcesReorder, (_e, rawIds: string[]) => {
    if (!Array.isArray(rawIds) || rawIds.length > 500 || rawIds.some((id) => typeof id !== 'string' || !id || id.length > 128)) {
      throw new Error('源排序参数无效')
    }
    const ids = [...new Set(rawIds)]
    const list = db().sources
    const byId = new Map(list.map((s) => [s.id, s]))
    const ordered = ids.map((id) => byId.get(id)).filter((s): s is SourceConfig => Boolean(s))
    for (const source of list) {
      if (!ids.includes(source.id)) ordered.push(source)
    }
    db().sources = ordered
    advanceSourceAuthorizationEpoch('vod', '*')
    clearCatalogCache()
    clearHomeSnapshot()
    persist()
    return db().sources
  })

  // ---------- 搜索 / 详情 ----------
  handle(IPC.search, async (_e, keyword: string) => {
    const { settings } = db()
    const sources = db().sources.filter((s) => s.enabled && isSupportedSource(s))
    const results = await aggregateSearch(keyword, sources, settings)
    return aggregateResults(results)
  })

  handle(IPC.detail, async (_e, payload: { sourceId: string; vodId: string | number; fresh?: boolean }) => {
    if (!isRecord(payload) || typeof payload.sourceId !== 'string' ||
        !['string', 'number'].includes(typeof payload.vodId) ||
        (payload.fresh !== undefined && typeof payload.fresh !== 'boolean')) throw new Error('详情参数无效')
    const source = db().sources.find((s) => s.id === payload.sourceId)
    if (!source) throw new Error('源不存在')
    return getDetail(source, payload.vodId, db().settings, { fresh: payload.fresh === true })
  })

  // ---------- 发现 / 首页榜单 / 分页搜索 ----------
  handle(IPC.home, async (_e, payload?: { force?: boolean }) => {
    const { settings } = db()
    return getHome(settings, db().sources.filter((s) => s.enabled && isSupportedSource(s)), Boolean(payload?.force))
  })

  handle(
    IPC.browse,
    async (_e, payload: { category: CatalogCategory; page?: number; year?: string; area?: string; lang?: string; sort?: SortMode }): Promise<BrowseResponse> => {
      const { settings } = db()
      return browseCatalog(settings, db().sources.filter((s) => s.enabled && isSupportedSource(s)), payload)
    }
  )

  handle(IPC.searchCancel, (event, requestId: string): boolean => {
    if (typeof requestId !== 'string' || !/^[\w-]{1,128}$/.test(requestId)) throw new Error('搜索请求标识无效')
    const requests = searchOwners.get(event.sender.id)
    const controller = requests?.get(requestId)
    requests?.delete(requestId)
    controller?.abort(new Error('搜索已取消'))
    return Boolean(controller)
  })

  handle(
    IPC.searchPage,
    async (event, payload: SearchPageRequest): Promise<SearchPageResponse> => {
      if (!isRecord(payload) || typeof payload.keyword !== 'string' || payload.keyword.length > 200 ||
          (payload.page !== undefined && (!Number.isSafeInteger(payload.page) || payload.page < 1 || payload.page > 1000)) ||
          (payload.requestId !== undefined && (typeof payload.requestId !== 'string' || !/^[\w-]{1,128}$/.test(payload.requestId)))) {
        throw new Error('搜索参数无效')
      }
      observePlaybackSender(event.sender)
      const senderId = event.sender.id
      const requests = searchOwners.get(senderId) ?? new Map<string, AbortController>()
      searchOwners.set(senderId, requests)
      const requestId = payload.requestId ?? randomUUID()
      requests.get(requestId)?.abort(new Error('搜索已替换'))
      if (!requests.has(requestId) && requests.size >= 4) throw new Error('搜索任务过多，请稍后重试')
      const controller = new AbortController()
      requests.set(requestId, controller)
      try {
        return await searchCatalog(
          db().settings,
          db().sources.filter((source) => source.enabled && isSupportedSource(source)),
          payload.keyword,
          payload.page ?? 1,
          {
            signal: controller.signal,
            onProgress: payload.requestId ? (snapshot) => {
              if (requests.get(requestId) !== controller || controller.signal.aborted || event.sender.isDestroyed()) return
              const progress: SearchProgress = { requestId, ...snapshot }
              event.sender.send(IPC.searchProgress, progress)
            } : undefined
          }
        )
      } finally {
        if (requests.get(requestId) === controller) requests.delete(requestId)
        if (requests.size === 0 && searchOwners.get(senderId) === requests) searchOwners.delete(senderId)
      }
    }
  )

  // ---------- 播放地址解析（返回走本地代理的 URL） ----------
  handle(IPC.resolvePlay, async (e, payload: { url: string; referer?: string; userAgent?: string; sourceId?: string; liveSourceId?: string }) => {
    if (!isRecord(payload)) throw new Error('播放参数无效')
    const url = requireTrimmedString(payload.url, '播放地址', 8192)
    if (payload.sourceId !== undefined && (typeof payload.sourceId !== 'string' || payload.sourceId.length > 128)) throw new Error('点播源 ID 无效')
    if (payload.liveSourceId !== undefined && (typeof payload.liveSourceId !== 'string' || payload.liveSourceId.length > 128)) throw new Error('直播源 ID 无效')
    if (payload.sourceId && payload.liveSourceId) throw new Error('不能同时指定点播和直播源')
    if (payload.sourceId) {
      const playbackSource = db().sources.find((source) => source.id === payload.sourceId)
      if (playbackSource && isDyxiaSource(playbackSource) && !playbackSource.routeLogic) {
        throw new Error(DYXIA_ROUTE_REQUIRED_MESSAGE)
      }
    }
    const refererInput = payload.referer === undefined ? undefined : requireTrimmedString(payload.referer, 'Referer', HEADER_VALUE_MAX_LENGTH)
    const userAgentInput = payload.userAgent === undefined ? undefined : requireTrimmedString(payload.userAgent, 'User-Agent', DEFAULT_UA_MAX_LENGTH)
    const target = parseHttpUrl(url).toString()
    const kind: 'vod' | 'live' | undefined = payload.sourceId ? 'vod' : payload.liveSourceId ? 'live' : undefined
    const sourceId = payload.sourceId ?? payload.liveSourceId
    const source = payload.sourceId
      ? db().sources.find((s) => s.id === payload.sourceId && s.enabled)
      : payload.liveSourceId
        ? db().liveSources.find((s) => s.id === payload.liveSourceId && s.enabled)
        : undefined
    const allowEpoch = kind && sourceId ? currentAuthorizationEpoch(kind, sourceId) : undefined
    const allowedOrigin = source && sourceLocalNetworkOrigin(source)
    const playlistOrigin = payload.liveSourceId ? db().liveCache[payload.liveSourceId]?.localNetworkOrigin : allowedOrigin
    let localNetworkOrigin = allowedOrigin === parseHttpUrl(target).origin && playlistOrigin === allowedOrigin
      ? allowedOrigin : undefined
    await startProxy()

    if (kind && sourceId && allowEpoch !== currentAuthorizationEpoch(kind, sourceId)) localNetworkOrigin = undefined
    const latestSource = payload.sourceId
      ? db().sources.find((s) => s.id === payload.sourceId && s.enabled)
      : payload.liveSourceId
        ? db().liveSources.find((s) => s.id === payload.liveSourceId && s.enabled)
        : undefined
    const latestAllowedOrigin = latestSource && sourceLocalNetworkOrigin(latestSource)
    const latestPlaylistOrigin = payload.liveSourceId ? db().liveCache[payload.liveSourceId]?.localNetworkOrigin : latestAllowedOrigin
    if (localNetworkOrigin && (latestAllowedOrigin !== localNetworkOrigin || latestPlaylistOrigin !== localNetworkOrigin)) {
      localNetworkOrigin = undefined
    }
    const proxyUrl = buildProxyUrl(target, {
      referer: refererInput || refererFromApi(target),
      userAgent: userAgentInput || db().settings.defaultUserAgent,
      adFilter: db().settings.adFilter,
      localNetworkOrigin
    })
    while (issuedPlaybackUrls.size >= 64) issuedPlaybackUrls.delete(issuedPlaybackUrls.keys().next().value!)
    issuedPlaybackUrls.set(proxyUrl, { senderId: e.sender.id, sourceId, kind })
    return proxyUrl
  })

  // ---------- 拖动进度条预热：提前下载目标位置分片，缩短松手后的等待 ----------
  handle(IPC.seekWarm, (_e, payload: { mediaUrl: string; position: number }) => {
    if (!payload?.mediaUrl || !Number.isFinite(payload.position)) return false
    return warmSeek(payload.mediaUrl, payload.position)
  })

  // ---------- 起播前预热：只接受代理自己签发的 URL，其余参数一律不作为授权依据 ----------
  handle(IPC.prewarm, (_e, payload: { url: string; position: number }) => {
    if (!isRecord(payload)) return false
    const url = typeof payload.url === 'string' ? payload.url.trim() : ''
    if (!url || url.length > 16384) return false
    if (!Number.isFinite(payload.position) || payload.position < 0 || payload.position > 24 * 3600) return false
    return prewarmPlayback(url, payload.position)
  })

  handle(IPC.playbackCacheStart, async (e, payload: { url: string; position: number }) => {
    if (!isRecord(payload) || typeof payload.url !== 'string' || payload.url.length > 16384 ||
        !Number.isFinite(payload.position) || payload.position < 0 || payload.position > 24 * 3600) return null
    const issued = issuedPlaybackUrls.get(payload.url)
    if (!issued || issued.senderId !== e.sender.id || issued.kind === 'live') return null
    if (issued.sourceId && !db().sources.some((source) => source.id === issued.sourceId && source.enabled)) return null
    configurePlaybackCache()
    releasePlayback(e.sender.id)
    observePlaybackSender(e.sender)
    const owner = { sourceId: issued.sourceId, kind: issued.kind, sessionId: undefined as string | undefined }
    playbackOwners.set(e.sender.id, owner)
    const sessionId = await startPlaybackCache(payload.url, payload.position)
    if (playbackOwners.get(e.sender.id) !== owner || e.sender.isDestroyed()) {
      if (sessionId) stopPlaybackCache(sessionId)
      return null
    }
    if (!sessionId) {
      playbackOwners.delete(e.sender.id)
      return null
    }
    owner.sessionId = sessionId
    return sessionId
  })

  handle(IPC.playbackCacheUpdate, (e, payload: { sessionId: string; position: number; paused?: boolean }) => {
    if (!isRecord(payload) || typeof payload.sessionId !== 'string' || payload.sessionId.length > 128 ||
        !Number.isFinite(payload.position) || payload.position < 0 || payload.position > 24 * 3600 ||
        (payload.paused !== undefined && typeof payload.paused !== 'boolean') ||
        playbackOwners.get(e.sender.id)?.sessionId !== payload.sessionId) return null
    return updatePlaybackCache(payload.sessionId, payload.position, payload.paused)
  })

  handle(IPC.playbackCacheStop, (e, payload: { sessionId: string }) => {
    if (!isRecord(payload) || typeof payload.sessionId !== 'string' ||
        playbackOwners.get(e.sender.id)?.sessionId !== payload.sessionId) return false
    releasePlayback(e.sender.id)
    return true
  })

  // ---------- 收藏 ----------
  handle(IPC.favoritesList, () => db().favorites)

  handle(
    IPC.favoritesToggle,
    (_e, payload: { key: string; title: string; pic?: string; sourceId: string; sourceName: string; vodId: string }) => {
      const list = db().favorites
      const idx = list.findIndex((f) => f.key === payload.key)
      if (idx >= 0) {
        list.splice(idx, 1)
        persist()
        return false
      }
      const item: FavoriteItem = { ...payload, addedAt: Date.now() }
      list.unshift(item)
      persist()
      return true
    }
  )

  // ---------- 历史 / 进度 ----------
  handle(IPC.historyList, () => db().history)

  handle(IPC.historyGet, (_e, key: string) => db().history.find((h) => h.key === key) ?? null)

  handle(IPC.historyUpsert, (_e, item: Omit<HistoryItem, 'updatedAt'>) => {
    const list = db().history
    const idx = list.findIndex((h) => h.key === item.key)
    const record: HistoryItem = { ...item, updatedAt: Date.now() }
    if (idx >= 0) list.splice(idx, 1)
    list.unshift(record)
    // 最多保留 200 条
    if (list.length > 200) list.length = 200
    persist()
    return record
  })

  handle(IPC.historyRemove, (_e, key: string) => {
    db().history = db().history.filter((h) => h.key !== key)
    persist()
    return true
  })

  handle(IPC.historyClear, () => {
    db().history = []
    persist()
    return true
  })

  // ---------- 直播源 ----------
  handle(IPC.liveSourcesList, () => db().liveSources)

  handle(IPC.liveSourcesAdd, (_e, payload: { name: string; url: string; allowLocalNetwork?: boolean }) => {
    if (!isRecord(payload)) throw new Error('直播源配置无效')
    const url = parseHttpUrl(requireTrimmedString(payload.url, '直播源地址', 8192)).toString()
    const name = requireTrimmedString(payload.name ?? '', '源名称', SOURCE_NAME_MAX_LENGTH)
    if (payload.allowLocalNetwork !== undefined && typeof payload.allowLocalNetwork !== 'boolean') throw new Error('局域网授权状态无效')
    const item: LiveSourceConfig = {
      id: randomUUID(),
      name: name || hostnameSafe(url),
      url,
      enabled: true,
      allowLocalNetwork: payload.allowLocalNetwork === true,
      createdAt: Date.now()
    }
    db().liveSources.push(item)
    advanceSourceAuthorizationEpoch('live', item.id)
    persist()
    return item
  })

  handle(IPC.liveSourcesUpdate, (_e, rawPatch: Partial<LiveSourceConfig> & { id: string }) => {
    if (!isRecord(rawPatch) || typeof rawPatch.id !== 'string' || !rawPatch.id || rawPatch.id.length > 128) throw new Error('直播源配置无效')
    const allowed = new Set(['id', 'name', 'url', 'enabled', 'allowLocalNetwork'])
    if (Object.keys(rawPatch).some((key) => !allowed.has(key))) throw new Error('直播源配置包含未知字段')
    if (rawPatch.name !== undefined) requireTrimmedString(rawPatch.name, '源名称', SOURCE_NAME_MAX_LENGTH)
    if (rawPatch.url !== undefined && typeof rawPatch.url !== 'string') throw new Error('直播源地址无效')
    if (rawPatch.enabled !== undefined && typeof rawPatch.enabled !== 'boolean') throw new Error('直播源启用状态无效')
    if (rawPatch.allowLocalNetwork !== undefined && typeof rawPatch.allowLocalNetwork !== 'boolean') throw new Error('局域网授权状态无效')
    const patch = rawPatch
    const list = db().liveSources
    const idx = list.findIndex((s) => s.id === patch.id)
    if (idx === -1) return null
    const previous = list[idx]
    const url = patch.url === undefined ? previous.url : patch.url === BUILTIN_LIVE_URL ? BUILTIN_LIVE_URL : parseHttpUrl(requireTrimmedString(patch.url, '直播源地址', 8192)).toString()
    const name = patch.name === undefined ? previous.name : requireTrimmedString(patch.name, '源名称', SOURCE_NAME_MAX_LENGTH)
    const previousOrigin = sourceLocalNetworkOrigin(previous)
    let originChanged = url !== previous.url
    if (url && previous.url && url !== BUILTIN_LIVE_URL && previous.url !== BUILTIN_LIVE_URL) {
      try { originChanged = parseHttpUrl(url).origin !== parseHttpUrl(previous.url).origin } catch { /* legacy URL repaired below */ }
    }
    list[idx] = {
      ...previous, ...patch, name, url,
      allowLocalNetwork: originChanged ? false : patch.allowLocalNetwork === undefined
        ? previous.allowLocalNetwork === true : patch.allowLocalNetwork === true
    }
    if (originChanged || name !== previous.name || JSON.stringify(list[idx].headers) !== JSON.stringify(previous.headers) || previous.allowLocalNetwork !== list[idx].allowLocalNetwork || previous.enabled !== list[idx].enabled) {
      advanceSourceAuthorizationEpoch('live', patch.id)
      delete db().liveCache[patch.id]
    }
    if (previousOrigin && (!list[idx].enabled || sourceLocalNetworkOrigin(list[idx]) !== previousOrigin)) {
      revokeLocalNetworkOrigin(previousOrigin)
    }
    if (previous.url && (patch.enabled === false || url !== previous.url || previous.allowLocalNetwork !== list[idx].allowLocalNetwork)) {
      delete db().liveCache[patch.id]
    }
    persist()
    return list[idx]
  })

  handle(IPC.liveSourcesRemove, (_e, id: string) => {
    const source = db().liveSources.find((s) => s.id === id)
    const origin = source && sourceLocalNetworkOrigin(source)
    if (source) advanceSourceAuthorizationEpoch('live', id)
    if (origin) revokeLocalNetworkOrigin(origin)
    db().liveSources = db().liveSources.filter((s) => s.id !== id)
    delete db().liveCache[id]
    delete db().inlineChannels[id]
    persist()
    return true
  })

  handle(IPC.liveChannels, async (_e, forceRefresh = false) => {
    const { settings } = db()
    const sources = db().liveSources.filter((s) => s.enabled)
    const playlistTimeoutMs = Math.max(settings.requestTimeoutMs, 20000)
    type LiveChannelsEntry = { sourceId: string; sourceName: string; channels: LiveChannel[]; error?: string }
    // 按源顺序预填定长数组，worker 只按 index 回填，保证与源顺序一致（不依赖完成顺序）
    const out: Array<LiveChannelsEntry | undefined> = new Array(sources.length)
    // 并发上限沿用 settings.searchConcurrency（与搜索/目录拉源同口径，钳制 1..20）；
    // 字段缺失/非法时回退固定 6。单源超时不变，总时限降至约最慢单源。
    const rawLimit = Number.isSafeInteger(settings.searchConcurrency) ? settings.searchConcurrency : 6
    const limit = Math.max(1, Math.min(rawLimit, 20, Math.max(sources.length, 1)))
    let cursor = 0

    async function loadOne(index: number, source: (typeof sources)[number]): Promise<void> {
      const cached = db().liveCache[source.id]
      // 随安装包分发的内置频道：不走网络
      if (source.url === BUILTIN_LIVE_URL) {
        out[index] = {
          sourceId: source.id,
          sourceName: source.name,
          channels: BUILTIN_LIVE_CHANNELS.map((channel, channelIndex) => ({
            ...channel,
            id: `${source.id}-${channelIndex}`
          }))
        }
        return
      }
      // 内嵌频道列表（手动添加/导入的 M3U）无需远程拉取
      if (!source.url) {
        const channels = db().inlineChannels[source.id] ?? []
        if (channels.length > 0) {
          out[index] = { sourceId: source.id, sourceName: source.name, channels }
        }
        return
      }
      const fresh = cached && Date.now() - cached.updatedAt < 6 * 60 * 60 * 1000 && !forceRefresh
      if (fresh) {
        out[index] = { sourceId: source.id, sourceName: source.name, channels: cached.channels }
        return
      }
      try {
        const requestEpoch = currentAuthorizationEpoch('live', source.id)
        const requestUrl = source.url
        const headers = { ...buildHeaders(source.headers, settings.defaultUserAgent) }
        const localNetworkOrigin = sourceLocalNetworkOrigin(source)
        const res = await fetchWithTimeout(
          requestUrl,
          {
            headers,
            localNetworkOrigin,
            timeoutMs: playlistTimeoutMs,
            maxBytes: MAX_LIVE_PLAYLIST_BYTES
          },
          playlistTimeoutMs
        )
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const text = await readBoundedText(res, {
          maxBytes: MAX_LIVE_PLAYLIST_BYTES,
          totalTimeoutMs: playlistTimeoutMs,
          idleTimeoutMs: playlistTimeoutMs
        })
        if (requestEpoch !== currentAuthorizationEpoch('live', source.id)) {
          out[index] = { sourceId: source.id, sourceName: source.name, channels: [], error: '直播源已修改，请刷新重试' }
          return
        }
        const current = db().liveSources.find((item) => item.id === source.id && item.enabled)
        if (!current || current.url !== requestUrl || JSON.stringify(current.headers) !== JSON.stringify(source.headers) || sourceLocalNetworkOrigin(current) !== localNetworkOrigin) {
          out[index] = { sourceId: source.id, sourceName: source.name, channels: [], error: '直播源已修改，请刷新重试' }
          return
        }
        const channels = parseM3U(text).map((c, i) => ({
          id: `${source.id}-${i}`,
          name: c.name,
          url: c.url,
          group: c.group,
          logo: c.logo,
          tvgId: c.tvgId,
          headers:
            c.userAgent || c.referrer
              ? { userAgent: c.userAgent, referer: c.referrer }
              : source.headers
        }))
        db().liveCache[source.id] = {
          channels, updatedAt: Date.now(),
          localNetworkOrigin: responseLocalNetworkOrigin(res)
        }
        persist()
        out[index] = { sourceId: source.id, sourceName: source.name, channels }
      } catch (err) {
        out[index] = {
          sourceId: source.id,
          sourceName: source.name,
          channels: cached?.channels ?? [],
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }

    async function worker(): Promise<void> {
      while (cursor < sources.length) {
        const index = cursor++
        await loadOne(index, sources[index])
      }
    }

    await Promise.all(Array.from({ length: limit }, worker))
    return out.filter((entry): entry is LiveChannelsEntry => entry !== undefined)
  })

  handle(IPC.liveFavoritesList, () => db().liveFavorites)

  handle(
    IPC.liveFavoritesToggle,
    (_e, payload: { id?: string; name: string; url: string; group: string; sourceId: string }) => {
      const list = db().liveFavorites
      const idx = list.findIndex(
        (f) => f.url === payload.url || (payload.id && f.id === payload.id)
      )
      if (idx >= 0) {
        list.splice(idx, 1)
        persist()
        return false
      }
      const item: LiveFavorite = {
        id: payload.id || randomUUID(),
        name: payload.name,
        url: payload.url,
        group: payload.group,
        sourceId: payload.sourceId,
        addedAt: Date.now()
      }
      list.unshift(item)
      persist()
      return true
    }
  )

  handle(IPC.liveChannelAdd, (_e, channel: Omit<LiveChannel, 'id'>) => {
    const item: LiveChannel = { ...channel, id: randomUUID() }
    const sourceId = 'manual-inline'
    db().inlineChannels[sourceId] = [...(db().inlineChannels[sourceId] ?? []), item]
    // Ensure there is a stable source entry for manually added channels.
    if (!db().liveSources.some((s) => s.id === sourceId)) {
      db().liveSources.push({
        id: sourceId,
        name: '手动添加',
        url: '',
        enabled: true,
        createdAt: Date.now()
      })
    }
    persist()
    return item
  })

  // ---------- 订阅导入 ----------
  handle(IPC.importSubscription, async (_e, payload: { text?: string; url?: string }): Promise<ImportResult> => {
    const { settings } = db()
    const inlineText = typeof payload?.text === 'string' ? payload.text : ''
    let text = inlineText
    let sourceName = ''
    if (Buffer.byteLength(inlineText, 'utf8') > MAX_SUBSCRIPTION_BYTES) {
      throw new Error(`订阅内容超过 ${MAX_SUBSCRIPTION_BYTES} 字节限制`)
    }
    const subscriptionUrl = typeof payload?.url === 'string' ? payload.url.trim() : ''
    if (subscriptionUrl) {
      const subscriptionTimeoutMs = Math.max(settings.requestTimeoutMs, NETWORK_TEXT_TIMEOUT_MS)
      const res = await fetchWithTimeout(
        subscriptionUrl,
        {
          headers: buildHeaders(undefined, settings.defaultUserAgent),
          maxBytes: MAX_SUBSCRIPTION_BYTES,
          timeoutMs: subscriptionTimeoutMs,
          idleTimeoutMs: subscriptionTimeoutMs
        },
        subscriptionTimeoutMs
      )
      if (!res.ok) throw new Error(`订阅下载失败 HTTP ${res.status}`)
      text = await readBoundedText(res, {
        maxBytes: MAX_SUBSCRIPTION_BYTES,
        totalTimeoutMs: subscriptionTimeoutMs,
        idleTimeoutMs: subscriptionTimeoutMs
      })
      sourceName = hostnameSafe(subscriptionUrl)
    }
    if (!text.trim()) throw new Error('订阅内容为空')
    const parsed = parseSubscription(text)
    const ctx = {
      existingSourceApis: new Set(db().sources.map((s) => s.api.toLowerCase())),
      existingLiveUrls: new Set(db().liveSources.map((s) => s.url.toLowerCase()).filter(Boolean))
    }
    const built = buildImport(parsed, ctx)
    db().sources.push(...built.addedSources)
    db().liveSources.push(...built.addedLiveSources)

    // Embedded channels are user data, not a disposable subscription cache.
    if (built.channels.length > 0) {
      const sourceId = `import-${randomUUID()}`
      db().inlineChannels[sourceId] = built.channels.map((channel, index) => ({
        ...channel,
        id: channel.id || `${sourceId}-${index}`
      }))
      db().liveSources.push({
        id: sourceId,
        name: sourceName || '导入的直播列表',
        url: '',
        enabled: true,
        createdAt: Date.now()
      })
    }

    persist()
    return { addedSources: built.addedSources, addedLiveSources: built.addedLiveSources, skipped: built.skipped }
  })

  // ---------- 设置 ----------
  handle(IPC.settingsGet, () => db().settings)

  handle(IPC.settingsUpdate, (_e, rawPatch: Partial<AppSettings>) => {
    validateSettingsPatch(rawPatch)
    const patch = rawPatch
    const current = db().settings
    const next: AppSettings = { ...current, ...patch }
    // stealth 是嵌套对象，做一次深合并，避免前端只传局部字段时丢配置
    if (patch.stealth) next.stealth = { ...current.stealth, ...patch.stealth }
    db().settings = next
    if (patch.videoCacheContinuous !== undefined || patch.videoCacheMaxMb !== undefined) configurePlaybackCache()
    persist()
    if (patch.stealth) refreshStealthShortcuts()
    return db().settings
  })

  // ---------- 摸鱼 / 隐私应急 ----------
  handle(IPC.stealthGet, () => getStealthState())
  handle(IPC.stealthEnter, () => enterStealth('disguise'))
  handle(IPC.stealthHide, () => enterStealth('hide'))
  handle(IPC.stealthExit, () => exitStealth())
  handle(IPC.stealthRecording, (_e, recording: boolean) => {
    setStealthRecording(Boolean(recording))
    return true
  })

  // ---------- 系统 ----------
  handle(IPC.proxyInfo, () => startProxy())

  handle(IPC.appVersion, () => app.getVersion())
  handle(IPC.updateStatus, () => getUpdater().status())
  handle(IPC.updateCheck, () => getUpdater().check())
  handle(IPC.updateDownload, () => getUpdater().download())
  handle(IPC.updateCancel, () => getUpdater().cancel())
  handle(IPC.updateInstall, () => getUpdater().install())

  handle(IPC.cacheStats, () => {
    configurePlaybackCache()
    const video = getVideoCacheStats()
    return {
      ...getCacheStats(),
      videoBytes: video.bytes,
      ...(video.quotaBytes !== undefined ? { videoQuotaBytes: video.quotaBytes } : {}),
      ...(video.active ? { activeVideoCache: video.active } : {})
    }
  })

  handle(IPC.cacheClear, async () => {
    clearCatalogCache()
    clearHomeSnapshot()
    configurePlaybackCache()
    await clearVideoCache()
    return true
  })

  handle(
    IPC.dataClear,
    (_e, payload: { history?: boolean; favorites?: boolean; liveFavorites?: boolean; liveCache?: boolean }) => {
      if (payload.history) db().history = []
      if (payload.favorites) db().favorites = []
      if (payload.liveFavorites) db().liveFavorites = []
      if (payload.liveCache) db().liveCache = {}
      persist()
      return true
    }
  )

  handle(IPC.windowMinimize, (e) => BrowserWindow.fromWebContents(e.sender)?.minimize())
  handle(IPC.windowMaximize, (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  handle(IPC.windowClose, (e) => BrowserWindow.fromWebContents(e.sender)?.close())
  handle(
    IPC.windowIsMaximized,
    (e) => BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false
  )
  handle('system:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })

  // 自定义音源清单：主进程读取，避免渲染层被 CORS 拦截
  handle(IPC.musicFetch, async (_e, url: string): Promise<string> => {
    const target = String(url ?? '').trim()
    let parsed: URL
    try {
      parsed = new URL(target)
    } catch {
      throw new Error('音源地址无效')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('仅支持 http/https 地址')
    }

      const response = await fetchWithTimeout(
        parsed.toString(),
        {
          headers: buildHeaders(undefined),
          redirect: 'follow',
          timeoutMs: 15000,
          maxBytes: 5 * 1024 * 1024
        },
        15000
      )
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await readBoundedText(response, { maxBytes: 5 * 1024 * 1024, totalTimeoutMs: 15000 })
  })

  // 在线音源表单提交：主进程发送，避免渲染层被 CORS 与安全限制拦截
  handle(
    IPC.musicPost,
    async (
      _e,
      payload: { url: string; form: Record<string, string | number | undefined> }
    ): Promise<string> => {
      const target = String(payload?.url ?? '').trim()
      let parsed: URL
      try {
        parsed = new URL(target)
      } catch {
        throw new Error('音源地址无效')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持 http/https 地址')
      }

      const body = new URLSearchParams()
      for (const [k, v] of Object.entries(payload?.form ?? {})) {
        if (v != null) body.append(k, String(v))
      }

      const response = await fetchWithTimeout(
        parsed.toString(),
        {
          method: 'POST',
          headers: {
            ...buildHeaders(undefined),
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            Accept: 'application/json, text/plain, */*'
          },
          body: body.toString(),
          redirect: 'follow',
          timeoutMs: 15000
        },
        15000
      )
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await readBoundedText(response, { maxBytes: 2 * 1024 * 1024, totalTimeoutMs: 15000 })
    }
  )

  // 在线音乐下载：主进程拉流，绕过音频 CDN 不返回 CORS 头的限制
  const audioDownloads = new Map<
    string,
    { buffer: Buffer; contentType?: string; fileName: string; at: number }
  >()
  const AUDIO_DOWNLOAD_LIMIT = 80 * 1024 * 1024
  const AUDIO_DOWNLOAD_TTL = 10 * 60 * 1000

  handle(
    IPC.musicFetchAudio,
    async (
      _e,
      payload: { url?: string; fileName?: string }
    ): Promise<{
      token: string
      data: string
      size: number
      contentType?: string
      fileName: string
    }> => {
      const target = String(payload?.url ?? '').trim()
      let parsed: URL
      try {
        parsed = new URL(target)
      } catch {
        throw new Error('音频地址无效')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持 http/https 音频地址')
      }

      try {
        const response = await fetchWithTimeout(
          parsed.toString(),
          {
            headers: { ...buildHeaders(undefined), Accept: 'audio/*,*/*;q=0.8' },
            redirect: 'follow',
            timeoutMs: 120000,
            maxBytes: AUDIO_DOWNLOAD_LIMIT
          },
          120000
        )
        if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`)
        const bytes = await readBoundedBytes(response, {
          maxBytes: AUDIO_DOWNLOAD_LIMIT,
          totalTimeoutMs: 120000,
          idleTimeoutMs: 30000
        })
        if (bytes.byteLength === 0) throw new Error('音频文件为空')

        const contentType = response.headers.get('content-type') ?? undefined
        const fileName =
          String(payload?.fileName ?? '')
            .replace(/[\\/:*?"<>|\r\n]+/g, '_')
            .trim()
            .slice(0, 120) || 'audio.mp3'
        const token = randomUUID()
        audioDownloads.set(token, {
          buffer: Buffer.from(bytes),
          contentType,
          fileName,
          at: Date.now()
        })
        // 清理过期缓存，避免用户反复取消保存时占内存
        for (const [key, value] of audioDownloads) {
          if (Date.now() - value.at > AUDIO_DOWNLOAD_TTL) audioDownloads.delete(key)
        }
        return {
          token,
          data: Buffer.from(bytes).toString('base64'),
          size: bytes.byteLength,
          contentType,
          fileName
        }
      } catch (error) {
        throw error
      }
    }
  )

  handle(
    IPC.musicSaveAudio,
    async (event, payload: { token?: string; fileName?: string }): Promise<{ path: string }> => {
      const entry = audioDownloads.get(String(payload?.token ?? ''))
      if (!entry) throw new Error('下载缓存已失效，请重新下载')
      const suggested =
        String(payload?.fileName ?? entry.fileName ?? 'audio.mp3')
          .replace(/[\\/:*?"<>|\r\n]+/g, '_')
          .trim()
          .slice(0, 120) || 'audio.mp3'
      const options: Electron.SaveDialogOptions = {
        title: '保存音频',
        defaultPath: join(app.getPath('downloads'), suggested),
        filters: [{ name: '音频文件', extensions: ['mp3', 'm4a', 'flac', 'ogg', 'wav', 'aac'] }]
      }
      const window = BrowserWindow.fromWebContents(event.sender)
      const result = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) throw new Error('已取消保存')
      await writeFile(result.filePath, entry.buffer)
      return { path: result.filePath }
    }
  )

  handle(IPC.musicReleaseAudio, (_e, token: string): void => {
    audioDownloads.delete(String(token ?? ''))
  })
}

/** 并行搜索所有启用的源，限制并发 */
async function aggregateSearch(
  keyword: string,
  sources: SourceConfig[],
  settings: AppSettings
): Promise<Array<import('@shared/types').SourceSearchResult>> {
  const results: Array<import('@shared/types').SourceSearchResult> = []
  const queue = [...sources]
  const limit = Math.max(1, Math.min(settings.searchConcurrency, 20))

  async function worker(): Promise<void> {
    while (queue.length > 0) {
      const source = queue.shift()!
      const started = Date.now()
      try {
        const items = await cmsSearch(source, keyword, 1, {
          timeoutMs: settings.requestTimeoutMs,
          defaultUa: settings.defaultUserAgent
        })
        results.push({
          sourceId: source.id,
          sourceName: source.name,
          api: source.api,
          items,
          tookMs: Date.now() - started
        })
      } catch (err) {
        results.push({
          sourceId: source.id,
          sourceName: source.name,
          api: source.api,
          items: [],
          error: err instanceof Error ? err.message : String(err),
          tookMs: Date.now() - started
        })
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, sources.length) }, worker))
  return results
}

function hostnameSafe(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return '未命名'
  }
}
