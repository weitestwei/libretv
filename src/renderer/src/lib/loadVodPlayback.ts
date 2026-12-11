import type { ResolvePlayParams, SourceConfig, VodItem } from '@shared/types'
import { parsePlaySources } from '@shared/vod'
import { recoverPlayback, type PlaybackSelection } from '@shared/playbackRecovery'
import { normalizeResolvedPlay } from '../mobile/platform'

export interface PlaybackLoaderApi {
  settings(): Promise<{ rememberProgress: boolean }>
  detail(payload: { sourceId: string; vodId: string; fresh?: boolean }): Promise<unknown>
  sources(): Promise<SourceConfig[]>
  resolve(payload: ResolvePlayParams): Promise<unknown>
}

/**
 * Resolve a new address only after settings, current source and catalog identity are ready.
 * `fresh`（默认 true）决定详情是否强制回源：调用方做"只重解析地址"的轻量恢复时传 false，
 * 命中主进程详情缓存则零回源成本；拿不到有效详情时由调用方升级为默认 fresh 全量重拉。
 */
export async function loadVodPlayback(
  api: PlaybackLoaderApi,
  sourceId: string,
  vodId: string,
  requested: PlaybackSelection,
  options: { preservePosition?: boolean; isCurrent?: () => boolean; fresh?: boolean } = {}
) {
  const assertCurrent = (): void => {
    if (options.isCurrent && !options.isCurrent()) throw new Error('播放请求已取消')
  }
  const settings = await api.settings()
  assertCurrent()
  if (!sourceId || !vodId) throw new Error('缺少影片或来源信息，请返回详情页重新选择。')
  const [value, sources] = await Promise.all([
    api.detail({ sourceId, vodId, fresh: options.fresh ?? true }),
    api.sources()
  ])
  assertCurrent()
  const source = sources.find((item) => item.id === sourceId && item.enabled)
  if (!source) throw new Error('播放来源已删除或停用，请返回详情页切换来源。')
  if (!value || typeof value !== 'object' || !('vod_id' in value) ||
      String(value.vod_id) !== vodId || !('vod_name' in value)) {
    throw new Error('影片详情已失效或不存在，请刷新详情或返回详情页切换来源。')
  }
  const vod = value as VodItem
  const lines = parsePlaySources(vod, source.api)
  const recovery = recoverPlayback(lines, requested, options.preservePosition || settings.rememberProgress)
  if (!recovery.ok) throw new Error(recovery.error)
  const episode = lines[recovery.lineIndex].episodes[recovery.episodeIndex]
  const resolvedValue = await api.resolve({
    url: episode.url,
    sourceId,
    referer: source.headers?.referer,
    userAgent: source.headers?.userAgent
  })
  assertCurrent()
  const resolved = normalizeResolvedPlay(resolvedValue, source.headers)
  if (!resolved.url) throw new Error('未解析到播放地址，请刷新重试或返回详情页切换线路。')
  return { vod, source, lines, episode, recovery, resolved }
}
