import type { OnlineProvider, MusicTrack } from './types'
import { canDownloadTrack } from './download'
import { qualityRank } from './providers/quality'

export type ResultFilter = 'all' | 'open' | 'lossless' | 'downloadable' | 'commercial'
export type ResultSort = 'relevance' | 'quality' | 'duration'

export const OPEN_RESULT_PROVIDERS: ReadonlySet<OnlineProvider> = new Set<OnlineProvider>([
  'audius',
  'openverse',
  'archive',
  'wikimedia',
  'jamendo',
  'ccmixter',
  'fma'
])

export const COMMERCIAL_RESULT_PROVIDERS: ReadonlySet<OnlineProvider> = new Set<OnlineProvider>([
  'netease',
  'kuwo',
  'qq',
  'kugou',
  'fivesing'
])

export function isOpenTrack(track: MusicTrack): boolean {
  return Boolean(track.provider && OPEN_RESULT_PROVIDERS.has(track.provider))
}

export function filterMusicResults(tracks: readonly MusicTrack[], filter: ResultFilter): MusicTrack[] {
  switch (filter) {
    case 'open':
      return tracks.filter(isOpenTrack)
    case 'commercial':
      return tracks.filter((track) => Boolean(track.provider && COMMERCIAL_RESULT_PROVIDERS.has(track.provider)))
    case 'lossless':
      return tracks.filter((track) => track.quality === 'flac')
    case 'downloadable':
      return tracks.filter((track) => canDownloadTrack(track).ok)
    case 'all':
    default:
      return [...tracks]
  }
}

export function sortMusicResults(tracks: readonly MusicTrack[], sort: ResultSort): MusicTrack[] {
  if (sort === 'relevance') return [...tracks]
  const list = [...tracks]
  list.sort((a, b) => {
    if (sort === 'quality') {
      const rankDiff = qualityRank(b.quality ?? 'unknown') - qualityRank(a.quality ?? 'unknown')
      if (rankDiff !== 0) return rankDiff
    } else if (sort === 'duration') {
      const da = a.duration > 0 ? a.duration : Number.POSITIVE_INFINITY
      const db = b.duration > 0 ? b.duration : Number.POSITIVE_INFINITY
      if (da !== db) return da - db
    }
    return b.addedAt - a.addedAt
  })
  return list
}

export function summarizeSourceOutcomes(
  sources: Record<string, { loading: boolean; tracks: unknown[]; error: string; done: boolean }>,
  expectedKeys: readonly string[]
): { loadingSources: number; doneSources: number; failedSources: number; succeededSources: number } {
  let loadingSources = 0
  let doneSources = 0
  let failedSources = 0
  let succeededSources = 0
  for (const key of expectedKeys) {
    const state = sources[key]
    if (!state || state.loading) loadingSources++
    else {
      doneSources++
      if (state.error) failedSources++
      else succeededSources++
    }
  }
  return { loadingSources, doneSources, failedSources, succeededSources }
}
