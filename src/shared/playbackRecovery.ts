import type { PlayLine } from './types'

export interface PlaybackSelection {
  lineIndex?: unknown
  episodeIndex?: unknown
  lineName?: string | null
  episodeName?: string | null
  position?: unknown
}

export interface RecoveredPlayback {
  lineIndex: number
  episodeIndex: number
  /** Progress is safe only when both names identify a unique line and episode. */
  sameEpisode: boolean
  position: number
  notice?: string
}

export type PlaybackRecovery =
  | ({ ok: true } & RecoveredPlayback)
  | { ok: false; error: string }

function nameKey(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKC').trim().toLowerCase()
}

export function playbackIndex(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && !value.trim()) return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : null
}

export function playbackPosition(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') return 0
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

/** No URL or index proves episode identity after a catalog refresh. Names take precedence. */
export function recoverPlayback(
  lines: readonly PlayLine[] | null | undefined,
  requested: PlaybackSelection = {},
  rememberProgress = true
): PlaybackRecovery {
  const playable = (lines ?? []).map((line, index) => ({ line, index }))
    .filter(({ line }) => line.episodes.some((episode) => episode.url.trim()))
  if (!playable.length) {
    return { ok: false, error: '该影片已没有可播放的剧集，请刷新详情或返回详情页切换来源。' }
  }
  const lineName = nameKey(requested.lineName)
  const episodeName = nameKey(requested.episodeName)
  const oldLine = playbackIndex(requested.lineIndex)
  const oldEpisode = playbackIndex(requested.episodeIndex)
  const namedLines = lineName ? playable.filter(({ line }) => nameKey(line.name) === lineName) : []
  const lineMatched = namedLines.length === 1
  let selected = lineMatched ? namedLines[0] : playable.find(({ index }) => index === oldLine) ?? playable[0]
  const namedEpisodes = (line: PlayLine): number[] => line.episodes.flatMap((episode, index) =>
    episode.url.trim() && episodeName && nameKey(episode.name) === episodeName ? [index] : [])
  // If the old line disappeared, still try to select the named episode on an available line.
  // Its timeline may differ between lines, so this fallback never inherits progress.
  if (!lineMatched && episodeName && namedEpisodes(selected.line).length !== 1) {
    selected = playable.find(({ line }) => namedEpisodes(line).length === 1) ?? selected
  }
  const matches = namedEpisodes(selected.line)
  const playableEpisodes = selected.line.episodes.flatMap((episode, index) => episode.url.trim() ? [index] : [])
  const fallbackEpisode = oldEpisode === null ? playableEpisodes[0]
    : playableEpisodes.find((index) => index === oldEpisode) ?? playableEpisodes[playableEpisodes.length - 1]
  const episodeIndex = matches.length === 1 ? matches[0] : fallbackEpisode
  const sameEpisode = lineMatched && matches.length === 1
  const position = rememberProgress && sameEpisode ? playbackPosition(requested.position) : 0
  const changed = Boolean(lineName || episodeName || playbackPosition(requested.position)) && !sameEpisode
  const invalidIndex = (requested.lineIndex != null && oldLine === null) ||
    (requested.episodeIndex != null && oldEpisode === null) ||
    (!lineMatched && oldLine !== null && oldLine !== selected.index) ||
    (!matches.length && oldEpisode !== null && oldEpisode !== episodeIndex)
  return {
    ok: true,
    lineIndex: selected.index,
    episodeIndex,
    sameEpisode,
    position,
    ...(changed
      ? { notice: '原线路或剧集已变化，无法确认相同剧集；已选择可用剧集并从头播放，请核对选集。' }
      : invalidIndex ? { notice: '播放索引无效，已选择可用剧集，请核对选集。' } : {})
  }
}

/** Every resume entry carries names so fresh details can relocate the selection. */
export function playbackSearchParams(selection: PlaybackSelection, rememberProgress = true): URLSearchParams {
  const params = new URLSearchParams({
    line: String(playbackIndex(selection.lineIndex) ?? 0),
    ep: String(playbackIndex(selection.episodeIndex) ?? 0)
  })
  if (selection.lineName) params.set('lineName', selection.lineName)
  if (selection.episodeName) params.set('episodeName', selection.episodeName)
  const position = rememberProgress ? playbackPosition(selection.position) : 0
  if (position > 0) params.set('t', String(position))
  return params
}
