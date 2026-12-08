export interface ResumePositionInput {
  enabled: boolean
  requestedEpisode: number
  requestedLine: number
  episodeIndex: number
  lineIndex: number
  time: string | null
}

export function resumePosition(input: ResumePositionInput): number {
  if (!input.enabled) return 0
  if (input.requestedEpisode !== input.episodeIndex || input.requestedLine !== input.lineIndex) return 0
  const position = Number(input.time ?? 0)
  return Number.isFinite(position) && position > 0 ? position : 0
}
