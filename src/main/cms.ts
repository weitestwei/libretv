import type { CmsClass, PlayLine, SourceConfig, VodItem, VodPage } from '@shared/types'
import { buildHeaders, fetchWithTimeout, readBoundedText, sourceLocalNetworkOrigin } from './http'
import { baseApi, parsePlaySources } from '@shared/vod'
import { DYXIA_UNSUPPORTED_MESSAGE, isCatalogSource } from '@shared/dyxia'

export interface CmsFetchOptions {
  timeoutMs?: number
  defaultUa?: string
  signal?: AbortSignal
  /** CMS 响应体硬上限；默认 16MB，可在测试或特殊源请求时降低。 */
  maxBytes?: number
  /** 绝对截止时间（Date.now() 毫秒）：给单个源设置总预算，避免多次模式探测把等待叠加 */
  deadline?: number
}

export interface CmsBrowseOptions {
  /** 分类 ID（苹果CMS 的 t 参数） */
  typeId?: string | number
  year?: string
  /** 地区（苹果CMS 的 area 参数，部分源支持） */
  area?: string
  /** 语言（苹果CMS 的 lang 参数，部分源支持） */
  lang?: string
  /** 苹果CMS 排序字段：vod_time / vod_hits / vod_score */
  order?: string
  page?: number
}

export class CmsError extends Error {}

export class CmsTimeoutError extends CmsError {}

/** 超时/中止类错误：源站已经卡住，继续换模式或回退只会成倍放大等待 */
export function isTimeoutError(err: unknown): boolean {
  if (err instanceof CmsTimeoutError) return true
  if (!(err instanceof Error)) return false
  return err.name === 'AbortError' || /超时|timeout/i.test(err.message)
}

interface CmsListResponse {
  code?: number
  msg?: string
  list?: VodItem[]
  total?: number | string
  page?: number | string
  pagecount?: number | string
  class?: unknown
}

export { parsePlaySources }

/**
 * 苹果CMS 搜索：GET {api}?ac=detail&wd=关键词&pg=页码
 * 返回带播放地址的完整列表；若结果为空再回退尝试 ac=videolist。
 */
export async function cmsSearch(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  keyword: string,
  page = 1,
  opts: CmsFetchOptions = {}
): Promise<VodItem[]> {
  const primary = await requestList(source, { ac: 'detail', wd: keyword, pg: String(page) }, opts)
  if (primary.length > 0) return primary
  try {
    const fallback = await requestList(source, { ac: 'videolist', wd: keyword, pg: String(page) }, opts)
    return fallback
  } catch {
    return primary
  }
}

/** 保留分页元数据，供搜索聚合判断末页；旧的列表接口继续供分类回退使用。 */
export async function cmsSearchPage(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  keyword: string,
  page = 1,
  opts: CmsFetchOptions = {}
): Promise<VodPage> {
  const primary = await requestPage(source, { ac: 'detail', wd: keyword, pg: String(page) }, opts)
  if (primary.items.length > 0) return primary
  try {
    return await requestPage(source, { ac: 'videolist', wd: keyword, pg: String(page) }, opts)
  } catch (error) {
    if (isTimeoutError(error) || opts.signal?.aborted) throw error
    return primary
  }
}

/** 苹果CMS 详情：GET {api}?ac=detail&ids=id1,id2 */
export async function cmsDetail(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  ids: string | number | Array<string | number>,
  opts: CmsFetchOptions = {}
): Promise<VodItem[]> {
  const idStr = Array.isArray(ids) ? ids.join(',') : String(ids)
  return requestList(source, { ac: 'detail', ids: idStr }, opts)
}

/**
 * 分类浏览：GET {api}?ac=detail&t=分类&pg=页码&year=年份&order=排序
 * 不同源实现差异较大，依次尝试 ac=detail / videolist / list，取第一个有结果的。
 */
export async function cmsBrowse(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  options: CmsBrowseOptions = {},
  opts: CmsFetchOptions = {}
): Promise<VodPage> {
  const params: Record<string, string> = { pg: String(options.page ?? 1) }
  if (options.typeId !== undefined && options.typeId !== '') params.t = String(options.typeId)
  if (options.year) params.year = options.year
  if (options.area) params.area = options.area
  if (options.lang) params.lang = options.lang
  if (options.order) params.order = options.order

  const modes = ['detail', 'videolist', 'list']
  let best: VodPage | null = null
  let lastError: unknown = null

  for (const mode of modes) {
    try {
      const page = await requestPage(source, { ac: mode, ...params }, opts)
      if (!best || page.items.length > best.items.length) best = page
      if (page.items.length > 0) break
    } catch (err) {
      lastError = err
      // 超时说明源站已经卡住：继续试下一种模式只会把单源等待翻倍
      if (isTimeoutError(err)) break
    }
  }

  if (best) return best
  throw lastError instanceof Error ? lastError : new CmsError('该源暂不支持分类浏览')
}

/** 读取源的分类列表（部分源只在列表接口里返回 class 字段） */
export async function cmsClasses(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  opts: CmsFetchOptions = {}
): Promise<CmsClass[]> {
  const attempts: Array<Record<string, string>> = [{ ac: 'list' }, { ac: 'detail', pg: '1' }]
  for (const params of attempts) {
    try {
      const page = await requestPage(source, params, opts)
      if (page.classes.length > 0) return page.classes
    } catch (err) {
      if (isTimeoutError(err)) break
    }
  }
  return []
}

async function requestList(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  params: Record<string, string>,
  opts: CmsFetchOptions
): Promise<VodItem[]> {
  const data = await requestJson(source, params, opts)
  return normalizeItems(data.list)
}

async function requestPage(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  params: Record<string, string>,
  opts: CmsFetchOptions
): Promise<VodPage> {
  const data = await requestJson(source, params, opts)
  const page = Number(params.pg ?? 1) || 1
  return {
    items: normalizeItems(data.list),
    page: toPositiveInt(data.page) || page,
    pageCount: toPositiveInt(data.pagecount) || 0,
    total: toPositiveInt(data.total) || 0,
    classes: parseClasses(data.class)
  }
}

async function requestJson(
  source: Pick<SourceConfig, 'api' | 'headers' | 'allowLocalNetwork' | 'provider'>,
  params: Record<string, string>,
  opts: CmsFetchOptions
): Promise<CmsListResponse> {
  if (!isCatalogSource(source)) throw new CmsError(DYXIA_UNSUPPORTED_MESSAGE)
  const url = new URL(baseApi(source.api))
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)

  const timeoutMs = remainingTimeout(opts)
  const maxBytes = opts.maxBytes ?? 16 * 1024 * 1024
  const res = await fetchWithTimeout(url.toString(), {
    headers: buildHeaders(source.headers, opts.defaultUa),
    localNetworkOrigin: sourceLocalNetworkOrigin(source),
    signal: opts.signal,
    timeoutMs,
    idleTimeoutMs: timeoutMs,
    maxBytes
  })
  if (!res.ok) {
    void res.body?.cancel().catch(() => undefined)
    throw new CmsError(`HTTP ${res.status}`)
  }
  const text = await readBoundedText(res, {
    signal: opts.signal,
    maxBytes,
    totalTimeoutMs: remainingTimeout(opts),
    idleTimeoutMs: timeoutMs
  })
  try {
    return JSON.parse(text) as CmsListResponse
  } catch {
    throw new CmsError('该源返回了非 JSON 数据（可能是 XML 源，暂不支持）')
  }
}

function normalizeItems(list: unknown): VodItem[] {
  if (!Array.isArray(list)) return []
  return list.filter(
    (it): it is VodItem =>
      Boolean(it) && typeof it === 'object' && Boolean((it as VodItem).vod_name || (it as VodItem).vod_id)
  )
}

/** class 字段可能是 [{type_id,type_name}] / [{id,name}] / {id:name} */
export function parseClasses(raw: unknown): CmsClass[] {
  const out: CmsClass[] = []
  const push = (id: unknown, name: unknown): void => {
    const nameStr = typeof name === 'string' ? name.trim() : ''
    const idStr = typeof id === 'number' || typeof id === 'string' ? String(id).trim() : ''
    if (!idStr || !nameStr) return
    if (!out.some((c) => c.name === nameStr)) out.push({ id: idStr, name: nameStr })
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      push(obj.type_id ?? obj.id ?? obj.tid, obj.type_name ?? obj.name ?? obj.title)
    }
  } else if (raw && typeof raw === 'object') {
    for (const [id, name] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof name === 'string') push(id, name)
    }
  }
  return out
}

function toPositiveInt(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** 本次请求可用的超时：单次超时与源总预算取较小值；预算耗尽直接判超时 */
function remainingTimeout(opts: CmsFetchOptions): number {
  const base = opts.timeoutMs ?? 10000
  if (opts.deadline === undefined) return base
  const remaining = opts.deadline - Date.now()
  if (remaining <= 0) throw new CmsTimeoutError('请求超时')
  return Math.max(1, Math.min(base, remaining))
}
