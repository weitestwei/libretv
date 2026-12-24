import { describe, expect, it } from 'vitest'
import {
  isAudioExt,
  normalizeExt,
  normalizeQuality,
  qualityFrom,
  qualityLabel,
  qualityRank
} from './quality'

describe('providers/quality.ts', () => {
  it('normalizeQuality 归一各种格式与码率写法', () => {
    expect(normalizeQuality('flac')).toBe('flac')
    expect(normalizeQuality('FLAC')).toBe('flac')
    expect(normalizeQuality('320kflac')).toBe('flac')
    expect(normalizeQuality('无损')).toBe('flac')
    expect(normalizeQuality('lossless')).toBe('flac')
    expect(normalizeQuality('wav')).toBe('flac')
    expect(normalizeQuality(999000)).toBe('flac')
    expect(normalizeQuality('999000')).toBe('flac')
    expect(normalizeQuality('320000')).toBe('320k')
    expect(normalizeQuality('320kmp3')).toBe('320k')
    expect(normalizeQuality(320)).toBe('320k')
    expect(normalizeQuality('320k')).toBe('320k')
    expect(normalizeQuality('192')).toBe('192k')
    expect(normalizeQuality('192kbps')).toBe('192k')
    expect(normalizeQuality(192000)).toBe('192k')
    expect(normalizeQuality('128k')).toBe('128k')
    expect(normalizeQuality(128000)).toBe('128k')
    expect(normalizeQuality(64)).toBe('128k')
    expect(normalizeQuality('1280k')).toBe('unknown')
    expect(normalizeQuality('unknown')).toBe('unknown')
    expect(normalizeQuality('')).toBe('unknown')
    expect(normalizeQuality(null)).toBe('unknown')
    expect(normalizeQuality(undefined)).toBe('unknown')
  })

  it('qualityRank 与 qualityLabel 档位正确', () => {
    expect(qualityRank('flac')).toBeGreaterThan(qualityRank('320k'))
    expect(qualityRank('320k')).toBeGreaterThan(qualityRank('192k'))
    expect(qualityRank('192k')).toBeGreaterThan(qualityRank('128k'))
    expect(qualityRank('128k')).toBeGreaterThan(qualityRank('unknown'))
    expect(qualityLabel('flac')).toBe('无损')
    expect(qualityLabel('320k')).toBe('320K')
    expect(qualityLabel('192k')).toBe('192K')
    expect(qualityLabel('128k')).toBe('128K')
    expect(qualityLabel('unknown')).toBe('未知')
  })

  it('normalizeExt / qualityFrom / isAudioExt', () => {
    expect(normalizeExt('.MP3')).toBe('mp3')
    expect(normalizeExt('.oga')).toBe('ogg')
    expect(normalizeExt('M4A')).toBe('m4a')
    expect(normalizeExt('')).toBe('mp3')
    expect(qualityFrom('flac', 300)).toBe('flac')
    expect(qualityFrom('.flac')).toBe('flac')
    expect(qualityFrom('mp3', 320)).toBe('320k')
    expect(qualityFrom('mp3', 256)).toBe('320k')
    expect(qualityFrom('mp3', 192)).toBe('192k')
    expect(qualityFrom('mp3', 128)).toBe('128k')
    expect(qualityFrom('mp3')).toBe('unknown')
    expect(isAudioExt('mp3')).toBe(true)
    expect(isAudioExt('.flac')).toBe(true)
    expect(isAudioExt('ogg')).toBe(true)
    expect(isAudioExt('exe')).toBe(false)
    expect(isAudioExt('jpg')).toBe(false)
    expect(isAudioExt('')).toBe(false)
    expect(isAudioExt(null)).toBe(false)
  })
})
