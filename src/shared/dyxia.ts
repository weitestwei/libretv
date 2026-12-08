import type { DiscoveredRoute, SourceConfig } from './types'

export const DYXIA_TXT_DOMAINS = ['v.dsmovie2019.tv', 'v.kekedh.com', 'v.ddushe.com'] as const
export const DYXIA_HTTP_BOOTSTRAPS = [
  'https://103.147.224.35:51410/dns-query?name=vod',
  'https://103.194.185.51:51410/dns-query?name=vod'
] as const
export const DYXIA_UNSUPPORTED_MESSAGE = '此源不是苹果 CMS 源，不能以 CMS 方式请求'
export const DYXIA_ROUTE_REQUIRED_MESSAGE = '请先刷新线路并选择一条线路'
export const DYXIA_CAPABILITY_SUMMARY = '已接入首页、关键词搜索、详情和播放'
export const MAX_DISCOVERED_ROUTES = 128

/** 发现源不能误发苹果 CMS 请求，也不参与首页和聚合搜索。 */
export function isCatalogSource(source: Pick<SourceConfig, 'provider'>): boolean {
  return source.provider === undefined || source.provider === 'cms'
}

/** 可参与目录/详情/播放的源类型。 */
export function isSupportedSource(source: Pick<SourceConfig, 'provider'>): boolean {
  return source.provider === undefined || source.provider === 'cms' || source.provider === 'dyxia'
}

export function isDyxiaSource(source: Pick<SourceConfig, 'provider'>): boolean {
  return source.provider === 'dyxia'
}

export function isValidRouteOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    routeOrigin(value)
    return true
  } catch {
    return false
  }
}

export function validRouteId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
}

/** 仅解析 APK 中已确认的 id,name,logic,cache 格式。 */
export function parseDiscoveredRoute(value: string): DiscoveredRoute {
  if (value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('线路记录无效')
  const [id, name, logic, cache, ...extra] = value.split(',')
  if (extra.length || !validRouteId(id) || !name || name.length > 120 || name !== name.trim()) {
    throw new Error('线路字段无效')
  }
  return { id, name, logic: routeOrigin(logic), cache: routeOrigin(cache) }
}

function routeOrigin(value: string | undefined): string {
  if (!value || value.length > 512 || /[\s\\%@?#]/.test(value)) throw new Error('线路地址无效')
  const raw = value.startsWith('https://') ? value.slice(8) : value
  if (!/^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/.test(raw)) throw new Error('线路必须是 HTTPS 主机地址')
  const parsed = new URL(`https://${raw}`)
  const host = raw.split(':')[0].toLowerCase()
  if (parsed.hostname !== host || !host.includes('.') || host.length > 253 ||
    host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('线路主机无效')
  }
  if (/^[0-9.]+$/.test(host)) {
    const ip = host.split('.').map(Number)
    if (ip.length !== 4 || ip.some((part) => !Number.isInteger(part) || part < 0 || part > 255) ||
      ip[0] === 0 || ip[0] === 10 || ip[0] === 127 || ip[0] >= 224 ||
      (ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127) ||
      (ip[0] === 169 && ip[1] === 254) || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) ||
      (ip[0] === 192 && (ip[1] === 0 || ip[1] === 168 || (ip[1] === 88 && ip[2] === 99))) ||
      (ip[0] === 198 && (ip[1] === 18 || ip[1] === 19 || (ip[1] === 51 && ip[2] === 100))) ||
      (ip[0] === 203 && ip[1] === 0 && ip[2] === 113)) throw new Error('线路地址必须为公共主机')
  } else if (host.split('.').some((label) => !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))) {
    throw new Error('线路域名无效')
  }
  if (parsed.port === '0') throw new Error('线路端口无效')
  return parsed.origin
}

/** DNS JSON 中 data 是 TXT 的显示格式，可能包含多个引号包裹的片段。 */
export function parseTxtData(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > 16_384) throw new Error('TXT 内容无效')
  const text = value.trim()
  if (!text.startsWith('"')) return text ? text.split(/\s+/) : []
  const chunks: string[] = []
  let rest = text
  while (rest) {
    const match = /^"((?:[^"\\]|\\.)*)"/.exec(rest)
    if (!match) throw new Error('TXT 引号格式无效')
    const chunk: unknown = JSON.parse(match[0])
    if (typeof chunk !== 'string') throw new Error('TXT 内容无效')
    chunks.push(chunk)
    if (chunks.length > 64) throw new Error('TXT 片段过多')
    rest = rest.slice(match[0].length).trim()
  }
  return chunks
}
