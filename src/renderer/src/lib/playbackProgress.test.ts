import { describe, expect, it } from 'vitest'
import { resumePosition } from './playbackProgress'

describe('resumePosition', () => {
  const base = {
    enabled: true,
    requestedEpisode: 2,
    requestedLine: 1,
    episodeIndex: 2,
    lineIndex: 1,
    time: '48'
  }

  it('restores a valid position for the requested episode and line', () => {
    expect(resumePosition(base)).toBe(48)
  })

  it('does not restore when progress memory is disabled', () => {
    expect(resumePosition({ ...base, enabled: false })).toBe(0)
  })

  it('does not carry the previous episode or line position forward', () => {
    expect(resumePosition({ ...base, episodeIndex: 3 })).toBe(0)
    expect(resumePosition({ ...base, lineIndex: 0 })).toBe(0)
  })

  it('rejects invalid and non-positive positions', () => {
    expect(resumePosition({ ...base, time: 'NaN' })).toBe(0)
    expect(resumePosition({ ...base, time: '-3' })).toBe(0)
  })
})
