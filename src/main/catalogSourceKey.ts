import { createHash } from 'node:crypto'
import type { SourceConfig } from '@shared/types'

/** 所有目录缓存共用的源身份；排序保证稳定，hash 避免持久化 key 暴露请求头。 */
export function catalogSourceKey(sources: readonly SourceConfig[], defaultUserAgent: string): string {
  const fingerprints = sources.map((source) => JSON.stringify([
    source.id,
    source.name,
    source.api,
    source.provider ?? 'cms',
    source.preferredRouteId,
    source.routeLogic,
    source.routeCache,
    source.enabled,
    source.allowLocalNetwork === true,
    Object.entries(source.headers ?? {})
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  ])).sort()
  return `catalog-v1:${createHash('sha256')
    .update(JSON.stringify([defaultUserAgent, fingerprints]))
    .digest('hex')}`
}
