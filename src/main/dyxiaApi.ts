import { createDecipheriv, createHash, createHmac } from 'node:crypto'
import type { CmsClass, SourceConfig, VodItem, VodPage } from '@shared/types'
import { DYXIA_ROUTE_REQUIRED_MESSAGE } from '@shared/dyxia'
import { fetchWithTimeout, readBoundedBytes } from './http'

/** Business API constants recovered from the user's APK (3.5.0). Only metadata is stored. */
const KEY = Buffer.from('ayt5wy5afwmwrpb19k9s3psx3dymyd0n')
const IV = Buffer.from('b3t069ijy7pirw0j')
const SIGN_KEY = Buffer.from('ksggsr4tp6difdo1c3im8fqd3g')
const MAX_BYTES = 16 * 1024 * 1024
const PACKAGE = 'com.libretv.mobile'
const APP_VERSION = '3.5.0'
const SEARCH_PAGE_SIZE = 21

export interface DyxiaHome {
  rows: Array<{ key: string; title: string; items: VodItem[] }>
  items: VodItem[]
}

interface Envelope<T> {
  code?: number
  message?: string
  data?: T
}

interface DyxiaAuth {
  userId: string
  token: string
}

interface DyxiaSession extends DyxiaAuth {
  key: string
}

export class DyxiaApiError extends Error {
  constructor(message: string, readonly code?: number, readonly status?: number) {
    super(message)
    this.name = 'DyxiaApiError'
  }
}

/** Anonymous sessions are per source + selected route and stay in memory only. */
const sessions = new Map<string, DyxiaSession>()
const sessionInflight = new Map<string, Promise<DyxiaSession>>()

function sessionKey(source: Pick<SourceConfig, 'id' | 'routeLogic'>): string {
  return `${source.id}\u0000${(source.routeLogic ?? '').replace(/\/+$/, '')}`
}

/** Drop cached anonymous tokens (e.g. after the selected route changes). */
export function clearDyxiaSessions(): void {
  sessions.clear()
  sessionInflight.clear()
}

function baseOf(source: Pick<SourceConfig, 'routeLogic'>): string {
  const base = (source.routeLogic ?? '').replace(/\/+$/, '')
  if (!/^https:\/\//.test(base)) throw new Error(DYXIA_ROUTE_REQUIRED_MESSAGE)
  return base
}

function deviceId(source: Pick<SourceConfig, 'id'>): string {
  return createHash('sha256').update(`dyxia:${source.id}`).digest('hex').slice(0, 16)
}

function signedHeaders(
  source: Pick<SourceConfig, 'id' | 'createdAt' | 'routeLogic'>,
  path: string,
  rawQuery: string,
  cdn: boolean,
  method: string,
  auth?: Partial<DyxiaAuth>
): Record<string, string> {
  const ts = String(Date.now())
  const device = deviceId(source)
  const createdAt = String(source.createdAt || Date.now())
  const signedParams = ['appId=dyxia', `deviceCreatedAt=${createdAt}`, `deviceId=${device}`, 'st=2']
  if (auth?.userId) signedParams.push(`userId=${auth.userId}`)
  const sign = createHmac('sha1', SIGN_KEY)
    .update([method.toLowerCase(), path, rawQuery, ts, signedParams.join('&'), ''].join('|'), 'utf8')
    .digest('hex')
  const headers: Record<string, string> = {
    appId: 'dyxia',
    os: 'android',
    appVersion: APP_VERSION,
    package: PACKAGE,
    channelId: 'v1',
    deviceId: device,
    deviceCreatedAt: createdAt,
    opId: 'vod',
    st: '2',
    'x-d-video': '1',
    'User-Agent': 'okhttp/4.12.0',
    Accept: 'application/json',
    ts,
    sign
  }
  if (auth?.token) headers['X-Token'] = auth.token
  if (auth?.userId) headers.userId = auth.userId
  if (cdn) {
    headers['X-CDN'] = '1'
    headers.apiVer = 'v2'
  }
  return headers
}

function decodeBody(bytes: Buffer, encrypted: boolean): string {
  if (!encrypted) return bytes.toString('utf8')
  const decipher = createDecipheriv('aes-256-cbc', KEY, IV)
  try {
    return Buffer.concat([decipher.update(bytes), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('线路返回了无法解密的响应')
  }
}

async function requestRaw<T>(
  source: SourceConfig,
  path: string,
  params: Array<[string, string]> = [],
  cdn = true,
  opts: { timeoutMs?: number; signal?: AbortSignal; method?: 'GET' | 'POST'; auth?: Partial<DyxiaAuth> } = {}
): Promise<{ data: T; headers: Headers }> {
  const base = baseOf(source)
  const method = opts.method ?? 'GET'
  const rawQuery = params.map(([k, v]) => `${k}=${v}`).join('&')
  const encodedQuery = params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  const url = `${base}${path}${encodedQuery ? `?${encodedQuery}` : ''}`
  const timeoutMs = opts.timeoutMs ?? 10000
  const res = await fetchWithTimeout(url, {
    method,
    headers: signedHeaders(source, path, rawQuery, cdn, method, opts.auth),
    timeoutMs,
    idleTimeoutMs: timeoutMs,
    maxBytes: MAX_BYTES,
    signal: opts.signal
  })
  const bytes = Buffer.from(await readBoundedBytes(res, {
    signal: opts.signal,
    maxBytes: MAX_BYTES,
    totalTimeoutMs: timeoutMs,
    idleTimeoutMs: timeoutMs
  }))
  if (!res.ok && res.status !== 400 && res.status !== 401) {
    throw new DyxiaApiError(`线路返回 HTTP ${res.status}`, undefined, res.status)
  }
  const text = decodeBody(bytes, res.headers.get('encrypted') === '1')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('线路返回了非 JSON 数据')
  }
  const envelope = parsed as Envelope<T>
  if (typeof envelope?.code === 'number' && envelope.code !== 200) {
    throw new DyxiaApiError(
      envelope.message ? `线路返回：${envelope.message}` : `线路返回错误 ${envelope.code}`,
      envelope.code,
      res.status
    )
  }
  const data = envelope && 'data' in envelope ? (envelope.data as T) : (parsed as T)
  return { data, headers: res.headers }
}

async function request<T>(
  source: SourceConfig,
  path: string,
  params: Array<[string, string]> = [],
  cdn = true,
  opts: { timeoutMs?: number; signal?: AbortSignal; method?: 'GET' | 'POST'; auth?: Partial<DyxiaAuth> } = {}
): Promise<T> {
  return (await requestRaw<T>(source, path, params, cdn, opts)).data
}

/**
 * The app creates a device-bound anonymous user on first entry so the server can issue
 * X-Token; search stays 401/40401 until that happens. This is one no-field POST and the
 * token is kept in memory only.
 */
async function createSession(
  source: SourceConfig,
  opts: { timeoutMs?: number; signal?: AbortSignal }
): Promise<DyxiaSession> {
  const key = sessionKey(source)
  const { data, headers } = await requestRaw<Record<string, unknown>>(
    source,
    '/user/anonymous',
    [],
    false,
    { ...opts, method: 'POST' }
  )
  const id = data?.id
  const userId = typeof id === 'number' || typeof id === 'string' ? String(id) : ''
  const bodyToken = typeof data?.token === 'string' ? data.token : ''
  const token = headers.get('x-token') ?? bodyToken
  if (!token || !userId) throw new Error('电影侠线路搜索初始化失败：未取得匿名会话')
  const session: DyxiaSession = { key, userId, token }
  sessions.set(key, session)
  return session
}

async function ensureSession(
  source: SourceConfig,
  opts: { timeoutMs?: number; signal?: AbortSignal }
): Promise<DyxiaSession> {
  const key = sessionKey(source)
  const cached = sessions.get(key)
  if (cached) return cached
  const pending = sessionInflight.get(key)
  if (pending) return pending
  const task = createSession(source, opts).finally(() => {
    sessionInflight.delete(key)
  })
  sessionInflight.set(key, task)
  return task
}

function isAuthFailure(err: unknown): boolean {
  return err instanceof DyxiaApiError && (err.code === 40401 || err.status === 401)
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '
}

/** Search titles arrive as `<font color="#FF7700">keyword</font>` fragments. */
export function stripDyxiaMarkup(value: string): string {
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, code: string) => {
      if (code.startsWith('#')) {
        const hex = code[1] === 'x' || code[1] === 'X'
        const point = Number.parseInt(hex ? code.slice(2) : code.slice(1), hex ? 16 : 10)
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match
      }
      return ENTITIES[code.toLowerCase()] ?? match
    })
    .replace(/\s+/g, ' ')
    .trim()
}

function nameOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value && typeof value === 'object') {
    const name = (value as Record<string, unknown>).name
    if (typeof name === 'string' && name.trim()) return name.trim()
  }
  return undefined
}

function peopleNames(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  const names = value.map((entry) => (entry && typeof entry === 'object' ? nameOf(entry) : undefined)).filter(Boolean)
  return names.length > 0 ? names.join(',') : undefined
}

function itemFromBlock(raw: Record<string, unknown>, channelName?: string): VodItem | null {
  const id = raw.id
  const title = raw.title ?? raw.name
  const detailUrl = typeof raw.url === 'string' ? raw.url : ''
  if (!/^vod\/detail\?vodId=/.test(detailUrl)) return null
  if (id === undefined || id === null || typeof title !== 'string' || !title.trim()) return null
  const labels = Array.isArray(raw.labels)
    ? raw.labels
        .map((label) => (label && typeof label === 'object' ? String((label as Record<string, unknown>).name ?? '') : ''))
        .filter(Boolean)
        .join(' / ')
    : ''
  const image = typeof raw.imagePath === 'string' && /^https?:\/\//.test(raw.imagePath) ? raw.imagePath : ''
  return {
    vod_id: String(id),
    vod_name: title.trim(),
    vod_pic: image,
    vod_remarks: typeof raw.bottomLabel === 'string' ? raw.bottomLabel : undefined,
    vod_year: typeof raw.year === 'string' ? raw.year : undefined,
    type_name: channelName ?? (labels || undefined),
    vod_content: typeof raw.summary === 'string' ? raw.summary : undefined,
    ...(labels ? { vod_tag: labels } : {})
  }
}

function searchItem(raw: Record<string, unknown>, channelName?: string): VodItem | null {
  const detailUrl = typeof raw.url === 'string' ? raw.url : ''
  // Search payloads may also contain articles; only vod detail links are real movies.
  if (!/^vod\/detail\?vodId=/.test(detailUrl)) return null
  const id = raw.id
  const rawTitle = typeof raw.title === 'string' ? raw.title : typeof raw.name === 'string' ? raw.name : ''
  const title = stripDyxiaMarkup(rawTitle)
  if (id === undefined || id === null || !title) return null
  const labels = Array.isArray(raw.labels)
    ? raw.labels
        .map((label) => (label && typeof label === 'object' ? nameOf((label as Record<string, unknown>).name) : undefined))
        .filter((label): label is string => Boolean(label))
    : []
  return {
    vod_id: String(id),
    vod_name: title,
    vod_pic: typeof raw.imagePath === 'string' && /^https?:\/\//.test(raw.imagePath) ? raw.imagePath : undefined,
    vod_remarks:
      typeof raw.bottomLabel === 'string' && raw.bottomLabel.trim()
        ? raw.bottomLabel.trim()
        : typeof raw.topRightLabel === 'string' && raw.topRightLabel.trim()
          ? raw.topRightLabel.trim()
          : undefined,
    vod_year: nameOf(raw.year),
    type_name: channelName ?? (labels[0] || undefined),
    vod_content: typeof raw.summary === 'string' ? raw.summary : undefined,
    vod_actor: peopleNames(raw.actors),
    vod_director: peopleNames(raw.directors),
    ...(labels.length > 0 ? { vod_tag: labels.join(' / ') } : {})
  }
}

function channelNameOf(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.channelName === 'string' && raw.channelName.trim()) return raw.channelName.trim()
  return undefined
}

/** Home rows come from the same v6 home payload used by the APK; no init token is needed. */
export async function dyxiaHome(
  source: SourceConfig,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<DyxiaHome> {
  const data = await request<{ blocks?: unknown }>(source, '/v6/vod/home.capi', [], true, opts)
  const blocks = Array.isArray((data as { blocks?: unknown }).blocks)
    ? (data as { blocks: Array<Record<string, unknown>> }).blocks
    : []
  const rows: DyxiaHome['rows'] = []
  const all: VodItem[] = []
  for (const block of blocks) {
    const kind = String(block._vod ?? '')
    if (!kind.startsWith('section') && !kind.startsWith('vod')) continue
    const list = Array.isArray(block.data) ? block.data : []
    const items = list
      .map((entry) => (entry && typeof entry === 'object' ? itemFromBlock(entry as Record<string, unknown>, channelNameOf(entry as Record<string, unknown>)) : null))
      .filter((item): item is VodItem => Boolean(item))
    if (items.length === 0) continue
    const header = block.header && typeof block.header === 'object' ? block.header as Record<string, unknown> : {}
    const title = typeof header.title === 'string' && header.title.trim()
      ? header.title.trim()
      : kind === 'section2' ? '实时观看' : `电影侠 ${rows.length + 1}`
    rows.push({ key: `${source.id}:${kind}:${rows.length}`, title, items: items.slice(0, 24) })
    all.push(...items)
  }
  return { rows: rows.slice(0, 10), items: all }
}

export async function dyxiaDetail(
  source: SourceConfig,
  vodId: string | number,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<VodItem> {
  const data = await request<Record<string, unknown>>(
    source,
    '/v2/vod/detail.capi',
    [['vodId', String(vodId)]],
    true,
    opts
  )
  const playSources = Array.isArray(data.playSources) ? data.playSources : []
  const froms: string[] = []
  const urls: string[] = []
  for (const raw of playSources) {
    if (!raw || typeof raw !== 'object') continue
    const sourceEntry = raw as Record<string, unknown>
    const list = Array.isArray(sourceEntry.list) ? sourceEntry.list : []
    const episodes: string[] = []
    for (const episodeRaw of list) {
      if (!episodeRaw || typeof episodeRaw !== 'object') continue
      const episode = episodeRaw as Record<string, unknown>
      const playUrls = Array.isArray(episode.playUrls) ? episode.playUrls : []
      const url = playUrls
        .map((entry) => (entry && typeof entry === 'object' ? String((entry as Record<string, unknown>).url ?? '') : ''))
        .find((value) => /^https?:\/\//i.test(value))
      if (!url) continue
      const title = typeof episode.title === 'string' && episode.title.trim()
        ? episode.title.trim()
        : `第${episodes.length + 1}集`
      episodes.push(`${title}$${url}`)
    }
    if (episodes.length === 0) continue
    const name = typeof sourceEntry.name === 'string' && sourceEntry.name.trim()
      ? sourceEntry.name.trim()
      : `线路${froms.length + 1}`
    froms.push(name.replace(/\$/g, '＄'))
    urls.push(episodes.join('#'))
  }
  const vod: VodItem = {
    vod_id: String(data.id ?? vodId),
    vod_name: typeof data.title === 'string' ? data.title : String(vodId),
    vod_pic: typeof data.imagePath === 'string' && /^https?:\/\//.test(data.imagePath) ? data.imagePath : undefined,
    vod_remarks: typeof data.topLeftLabel === 'string' ? data.topLeftLabel : undefined,
    vod_year: typeof data.year === 'string' ? data.year : undefined,
    type_name: typeof data.channelName === 'string' ? data.channelName : undefined,
    vod_content: typeof data.summary === 'string' ? data.summary : undefined,
    vod_actor: Array.isArray(data.actors)
      ? data.actors.map((actor) => (actor && typeof actor === 'object' ? String((actor as Record<string, unknown>).name ?? '') : '')).filter(Boolean).join(',')
      : undefined,
    vod_director: Array.isArray(data.directors)
      ? data.directors.map((person) => (person && typeof person === 'object' ? String((person as Record<string, unknown>).name ?? '') : '')).filter(Boolean).join(',')
      : undefined,
    vod_play_from: froms.join('$$$'),
    vod_play_url: urls.join('$$$')
  }
  return vod
}

/** Map a v2 search payload (`items` + `tabs` + `total`) into the shared VodPage shape. */
export function dyxiaSearchPage(data: Record<string, unknown>, page: number): VodPage {
  const tabs = Array.isArray(data.tabs) ? data.tabs : []
  const classes: CmsClass[] = []
  const channelNames = new Map<string, string>()
  for (const tab of tabs) {
    if (!tab || typeof tab !== 'object') continue
    const entry = tab as Record<string, unknown>
    const id = entry.channelId
    const name = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (id === undefined || id === null || !name) continue
    classes.push({ id: String(id), name })
    channelNames.set(String(id), name)
  }
  const list = Array.isArray(data.items) ? data.items : []
  const items: VodItem[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    const channelId = raw.channelId
    const channelName = channelId === undefined || channelId === null ? undefined : channelNames.get(String(channelId))
    const item = searchItem(raw, channelName)
    if (item) items.push(item)
  }
  const total = typeof data.total === 'number' && Number.isFinite(data.total) && data.total >= 0
    ? Math.trunc(data.total)
    : items.length
  return {
    items,
    page,
    pageCount: total > 0 && items.length > 0 ? Math.ceil(total / SEARCH_PAGE_SIZE) : 0,
    total,
    classes
  }
}

/**
 * Keyword search. The server requires the app-level anonymous session, so the first call
 * creates it (one POST without fields) and caches X-Token in memory. A stale token is
 * refreshed once if the server answers 40401.
 */
export async function dyxiaSearch(
  source: SourceConfig,
  keyword: string,
  page = 1,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<VodPage> {
  const k = keyword.trim()
  const safePage = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1
  if (!k) return { items: [], page: safePage, pageCount: 0, total: 0, classes: [] }
  // Anonymous init and the search call share one budget instead of each getting a full timeout.
  const deadline = Date.now() + (opts.timeoutMs ?? 10000)
  const remaining = (): number => Math.max(1, deadline - Date.now())
  const scoped = (): { timeoutMs: number; signal?: AbortSignal } => ({ timeoutMs: remaining(), signal: opts.signal })
  const params: Array<[string, string]> = [
    ['channelId', '0'],
    ['k', k],
    ['next', safePage > 1 ? `page=${safePage}` : '']
  ]
  const run = async (session: DyxiaSession): Promise<Record<string, unknown>> =>
    request<Record<string, unknown>>(source, '/vod/search/query', params, true, { ...scoped(), auth: session })

  let session = await ensureSession(source, scoped())
  let data: Record<string, unknown>
  try {
    data = await run(session)
  } catch (err) {
    if (!isAuthFailure(err)) throw err
    sessions.delete(sessionKey(source))
    sessionInflight.delete(sessionKey(source))
    session = await ensureSession(source, scoped())
    data = await run(session)
  }
  return dyxiaSearchPage(data, safePage)
}

export function dyxiaBrowsePage(home: DyxiaHome, channel: string, page: number): VodPage {
  const items = channel === 'latest' ? home.items : home.items.filter((item) => item.type_name === channel)
  return { items, page, pageCount: 0, total: items.length, classes: [] }
}

/** Exposed for tests: deterministic request signature. */
export function dyxiaSignatureForTest(
  source: Pick<SourceConfig, 'id' | 'createdAt'>,
  path: string,
  rawQuery: string,
  ts: string,
  userId?: string
): string {
  const device = deviceId(source)
  const createdAt = String(source.createdAt || 0)
  const signedParams = ['appId=dyxia', `deviceCreatedAt=${createdAt}`, `deviceId=${device}`, 'st=2']
  if (userId) signedParams.push(`userId=${userId}`)
  return createHmac('sha1', SIGN_KEY).update(['get', path, rawQuery, ts, signedParams.join('&'), ''].join('|'), 'utf8').digest('hex')
}

/** Exposed for tests: decrypt an encrypted API response. */
export function dyxiaDecryptForTest(bytes: Buffer): string {
  return decodeBody(bytes, true)
}
