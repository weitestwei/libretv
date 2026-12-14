import { describe, expect, it } from 'vitest'
import {
  artworkFailed,
  artworkReady,
  artworkShape,
  isPortraitArtwork,
  measureArtwork
} from './artwork'

describe('isPortraitArtwork', () => {
  it('recognizes poster-shaped images', () => {
    expect(isPortraitArtwork(600, 900)).toBe(true)
  })

  it('keeps landscape and near-square images in the backdrop layout', () => {
    expect(isPortraitArtwork(1600, 900)).toBe(false)
    expect(isPortraitArtwork(100, 112)).toBe(false)
  })

  it('does not classify images without valid dimensions as portrait', () => {
    expect(isPortraitArtwork(0, 900)).toBe(false)
    expect(isPortraitArtwork(600, 0)).toBe(false)
  })
})

describe('artwork layout state', () => {
  it('keeps the measured layout while the next poster is still loading', () => {
    const poster = measureArtwork('https://img.example/a.jpg', 600, 900)
    expect(artworkShape(poster)).toBe('portrait')
    expect(artworkReady(poster, 'https://img.example/a.jpg')).toBe(true)
    // 下一张还没 load：保留竖版占位，避免横幅塌回单列。
    expect(artworkShape(poster)).toBe('portrait')
    expect(artworkReady(poster, 'https://img.example/b.jpg')).toBe(false)
  })

  it('starts in the wide layout and switches once a poster is measured', () => {
    expect(artworkShape(null)).toBe('landscape')
    expect(artworkShape(measureArtwork('b', 1600, 900))).toBe('landscape')
    expect(artworkShape(measureArtwork('b', 600, 900))).toBe('portrait')
  })

  it('reports failure only for the current source and drops the poster panel', () => {
    const failed = { src: 'broken', shape: 'landscape' as const, failed: true }
    expect(artworkFailed(failed, 'broken')).toBe(true)
    expect(artworkFailed(failed, 'other')).toBe(false)
    expect(artworkShape(failed)).toBe('landscape')
    expect(artworkFailed(measureArtwork('ok', 600, 900), 'ok')).toBe(false)
  })
})
