import type { HistoryItem, PlayLine } from '@shared/types'
import { recoverPlayback } from '@shared/playbackRecovery'

export interface DetailResumeTarget {
  lineIndex: number
  episodeIndex: number
  episodeName: string
  position: number
  hasSavedProgress: boolean
  notice?: string
}

function nameKey(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKC').trim().toLowerCase()
}

function matchingEpisodeIndexes(line: PlayLine, episodeName: string): number[] {
  const key = nameKey(episodeName)
  if (!key) return []
  return line.episodes.flatMap((episode, index) =>
    episode.url.trim() && nameKey(episode.name) === key ? [index] : [])
}

/** Map a saved episode onto the active line only when its real name is unique there. */
export function recoverDetailResume(
  lines: readonly PlayLine[],
  history: HistoryItem | null | undefined,
  activeLineIndex: number,
  rememberProgress = true
): DetailResumeTarget | null {
  if (!rememberProgress || !history?.episodeName?.trim()) return null

  const saved = recoverPlayback(lines, history, true)
  if (!saved.ok) return null

  const savedLine = lines[saved.lineIndex]
  const savedEpisode = savedLine?.episodes[saved.episodeIndex]
  if (!savedLine || !savedEpisode || nameKey(savedEpisode.name) !== nameKey(history.episodeName)) return null
  const savedMatches = matchingEpisodeIndexes(savedLine, history.episodeName)
  if (savedMatches.length !== 1 || savedMatches[0] !== saved.episodeIndex) return null

  const activeLine = lines[activeLineIndex]
  if (!activeLine) return null
  const activeMatches = matchingEpisodeIndexes(activeLine, history.episodeName)
  if (activeMatches.length !== 1) return null

  // Keep recovery semantics centralized: a line/episode identity must resolve to a playable pair.
  const mapped = recoverPlayback(lines, {
    lineIndex: activeLineIndex,
    lineName: activeLine.name,
    episodeIndex: activeMatches[0],
    episodeName: history.episodeName,
    position: 0
  }, false)
  if (!mapped.ok || mapped.lineIndex !== activeLineIndex || mapped.episodeIndex !== activeMatches[0]) return null

  const episode = activeLine.episodes[mapped.episodeIndex]
  if (!episode || nameKey(episode.name) !== nameKey(history.episodeName)) return null

  const sameSavedLine = saved.sameEpisode && saved.lineIndex === activeLineIndex
  return {
    lineIndex: activeLineIndex,
    episodeIndex: mapped.episodeIndex,
    episodeName: episode.name,
    position: sameSavedLine ? saved.position : 0,
    hasSavedProgress: sameSavedLine && saved.position > 0,
    ...(saved.notice ? { notice: saved.notice } : {})
  }
}
