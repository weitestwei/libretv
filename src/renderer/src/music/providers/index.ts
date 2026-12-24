import type { MusicTrack, OnlineProvider } from '../types'
import { isAbortError, throwIfAborted } from '../onlineRequest'
import { createArchiveSourceAdapter, ARCHIVE_DESCRIPTOR } from './archive'
import { createAudiusSourceAdapter, AUDIUS_DESCRIPTOR } from './audius'
import { createCCMixterSourceAdapter, CCMIXTER_DESCRIPTOR } from './ccmixter'
import { createFiveSingSourceAdapter, FIVESING_DESCRIPTOR } from './fivesing'
import { createJamendoSourceAdapter, JAMENDO_DESCRIPTOR } from './jamendo'
import { createKugouSourceAdapter, KUGOU_DESCRIPTOR } from './kugou'
import { createKuwoSourceAdapter, KUWO_DESCRIPTOR } from './kuwo'
import { createFmaSourceAdapter, FMA_DESCRIPTOR } from './fma'
import { createNeteaseSourceAdapter, NETEASE_DESCRIPTOR } from './netease'
import { createQQSourceAdapter, QQ_DESCRIPTOR } from './qq'
import { createWikimediaSourceAdapter, WIKIMEDIA_DESCRIPTOR } from './wikimedia'
import { normalizeForMatch } from './text'
import type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  SourceRequester
} from './types'

export type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  SourceRequester
} from './types'
export type { SourceSearchOutcome, SearchAllSourcesOptions, SearchAllSourcesResult } from './search'
export { rerankTracks, dedupeTracks, searchAllSources } from './search'
export { normalizeQuality, qualityRank, qualityLabel, qualityFrom, normalizeExt, isAudioExt } from './quality'
export { createDefaultRequester, parseLooseJson, decodeHtmlEntities, requestText, requestJson } from './request'

/**
 * 聚合音源描述注册表。
 * 只包含允许进入聚合搜索与懒解析分发的源：
 * 不含 flac / itunes / radio-browser / openverse（避免重复与失效源）。
 * defaultEnabled 以 MusicDock native/sources.json 为准（5sing->fivesing、internetarchive->archive），
 * 其中 qq / kugou / archive 默认关闭。
 */
export const MUSIC_SOURCE_REGISTRY: Record<string, MusicSourceDescriptor> = {
  netease: NETEASE_DESCRIPTOR,
  kuwo: KUWO_DESCRIPTOR,
  fivesing: FIVESING_DESCRIPTOR,
  audius: AUDIUS_DESCRIPTOR,
  ccmixter: CCMIXTER_DESCRIPTOR,
  wikimedia: WIKIMEDIA_DESCRIPTOR,
  jamendo: JAMENDO_DESCRIPTOR,
  fma: FMA_DESCRIPTOR,
  qq: QQ_DESCRIPTOR,
  kugou: KUGOU_DESCRIPTOR,
  archive: ARCHIVE_DESCRIPTOR
}

export const DEFAULT_MUSIC_SOURCE_KEYS: OnlineProvider[] = Object.values(MUSIC_SOURCE_REGISTRY)
  .filter((descriptor) => descriptor.defaultEnabled)
  .map((descriptor) => descriptor.key)

type AdapterFactory = (deps?: ProviderDeps) => MusicSourceAdapter

const ADAPTER_FACTORIES: Record<string, AdapterFactory> = {
  netease: (deps) => createNeteaseSourceAdapter(deps),
  kuwo: (deps) => createKuwoSourceAdapter(deps),
  fivesing: (deps) => createFiveSingSourceAdapter(deps),
  audius: (deps) => createAudiusSourceAdapter(deps),
  ccmixter: (deps) => createCCMixterSourceAdapter(deps),
  wikimedia: (deps) => createWikimediaSourceAdapter(deps),
  jamendo: (deps) => createJamendoSourceAdapter(deps),
  fma: (deps) => createFmaSourceAdapter(deps),
  qq: (deps) => createQQSourceAdapter(deps),
  kugou: (deps) => createKugouSourceAdapter(deps),
  archive: (deps) => createArchiveSourceAdapter(deps)
}

const defaultAdapterInstances = new Map<string, MusicSourceAdapter>()

/** 获取音源适配器：未传 requester 时返回共享默认实例；传了 requester 时返回独立 DI 实例。 */
export function getMusicSourceAdapter(
  key: string,
  deps?: ProviderDeps
): MusicSourceAdapter | undefined {
  const factory = ADAPTER_FACTORIES[key]
  if (!factory) return undefined
  if (deps?.requester) return factory(deps)
  let cached = defaultAdapterInstances.get(key)
  if (!cached) {
    cached = factory()
    defaultAdapterInstances.set(key, cached)
  }
  return cached
}

export interface ResolveMusicSourceOptions {
  signal?: AbortSignal
  preferLossless?: boolean
  requester?: SourceRequester
}

/** 按 track.provider 分发懒解析；provider 不在注册表时返回 null。 */
export function resolveMusicSource(
  track: MusicTrack,
  options: ResolveMusicSourceOptions = {}
): Promise<ResolvedAudio> | null {
  const provider = track?.provider
  if (!provider || !Object.prototype.hasOwnProperty.call(MUSIC_SOURCE_REGISTRY, provider)) {
    return null
  }
  const adapter = getMusicSourceAdapter(
    provider,
    options.requester ? { requester: options.requester } : undefined
  )
  if (!adapter) return null
  return adapter.resolve(track, {
    signal: options.signal,
    preferLossless: options.preferLossless
  })
}

export interface FetchMusicSourceLyricOptions {
  signal?: AbortSignal
  requester?: SourceRequester
  /** 测试/自定义场景可覆盖跨源匹配所用的网易云适配器。 */
  neteaseAdapter?: MusicSourceAdapter
}

/**
 * 歌词获取：优先当前源适配器歌词；为空且非网易云源时，跨源用网易云按「标题+歌手」搜前 5 条，
 * 匹配归一化标题完全一致且时长差 <=8 秒（双方时长均已知）的候选。
 */
export async function fetchMusicSourceLyric(
  track: MusicTrack,
  options: FetchMusicSourceLyricOptions = {}
): Promise<string> {
  const signal = options.signal
  throwIfAborted(signal)
  const provider = track?.provider
  const deps = options.requester ? { requester: options.requester } : undefined
  const adapter = provider ? getMusicSourceAdapter(provider, deps) : undefined

  if (adapter?.lyrics) {
    try {
      const lrc = await adapter.lyrics(track, { signal })
      if (lrc && lrc.trim()) return lrc.trim()
    } catch (error) {
      throwIfAborted(signal)
      if (isAbortError(error)) return track.lyrics?.trim() || ''
    }
  }

  if (provider !== 'netease') {
    throwIfAborted(signal)
    const targetTitle = normalizeForMatch(track.title)
    const keyword = `${track.title || ''} ${track.artist || ''}`.trim()
    const netease =
      options.neteaseAdapter ??
      (options.requester
        ? // 注入 requester 的测试/自定义场景下禁止隐式走真实 Meting fetch
          createNeteaseSourceAdapter({
            requester: options.requester,
            lyricFallback: async () => ''
          })
        : getMusicSourceAdapter('netease'))

    if (netease && keyword && targetTitle) {
      let candidates: MusicTrack[] = []
      try {
        candidates = await netease.search(keyword, { signal, limit: 5 })
      } catch (error) {
        throwIfAborted(signal)
        candidates = []
      }
      for (const candidate of candidates.slice(0, 5)) {
        throwIfAborted(signal)
        if (normalizeForMatch(candidate.title) !== targetTitle) continue
        if (
          track.duration &&
          candidate.duration &&
          Math.abs(track.duration - candidate.duration) > 8
        ) {
          continue
        }
        if (!netease.lyrics) break
        try {
          const lrc = await netease.lyrics(candidate, { signal })
          if (lrc && lrc.trim()) return lrc.trim()
        } catch (error) {
          throwIfAborted(signal)
          if (isAbortError(error)) throw error
        }
      }
    }
  }

  return track.lyrics?.trim() || ''
}

const LAZY_RESOLVABLE_PROVIDERS = new Set<string>([
  'netease',
  'kuwo',
  'qq',
  'kugou',
  'fivesing',
  'fma',
  'archive'
])

/** 搜索结果不含稳定直链、播放时需要懒解析的 provider。 */
export function isLazyResolvableProvider(provider?: string | null): boolean {
  return Boolean(provider && LAZY_RESOLVABLE_PROVIDERS.has(provider))
}
