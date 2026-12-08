import { describe, expect, it } from 'vitest'
import type { MusicTrack } from './types'
import { canDownloadTrack, suggestFileName } from './download'

function track(patch: Partial<MusicTrack>): MusicTrack {
  return {
    id: 'track-1',
    title: '晴天',
    artist: '周杰伦',
    duration: 269,
    source: 'online',
    addedAt: 0,
    ...patch
  }
}

describe('canDownloadTrack', () => {
  it('允许 CC / 公共领域 / 现场档案', () => {
    expect(canDownloadTrack(track({ provider: 'openverse', license: 'CC BY' })).ok).toBe(true)
    expect(canDownloadTrack(track({ provider: 'archive' })).ok).toBe(true)
    expect(canDownloadTrack(track({ provider: 'wikimedia' })).ok).toBe(true)
  })

  it('Audius 只在艺术家开启下载时允许', () => {
    expect(canDownloadTrack(track({ provider: 'audius' })).ok).toBe(false)
    expect(canDownloadTrack(track({ provider: 'audius', downloadable: true })).ok).toBe(true)
  })

  it('网易云与 Apple 试听不允许下载', () => {
    expect(canDownloadTrack(track({ provider: 'netease' })).ok).toBe(false)
    expect(canDownloadTrack(track({ provider: 'itunes', preview: true })).ok).toBe(false)
  })

  it('本地曲目、直播流与未知来源不允许', () => {
    expect(canDownloadTrack(track({ source: 'local', blobKey: 'audio:1' })).ok).toBe(false)
    expect(canDownloadTrack(track({ source: 'radio', radio: true })).ok).toBe(false)
    expect(canDownloadTrack(track({ source: 'online' })).ok).toBe(false)
  })

  it('用户自己添加的直链与自定义音源允许', () => {
    expect(canDownloadTrack(track({ source: 'url' })).ok).toBe(true)
    expect(canDownloadTrack(track({ source: 'online', customSourceId: 'src-1' })).ok).toBe(true)
  })
})

describe('suggestFileName', () => {
  it('清理非法字符并保留可读文件名', () => {
    const name = suggestFileName(
      track({ title: 'A/B: C?', artist: 'Artist*1' }),
      'https://example.com/a.mp3',
      'audio/mpeg'
    )
    expect(name).toBe('Artist_1 - A_B_ C_.mp3')
  })

  it('按 content-type 推断扩展名', () => {
    expect(
      suggestFileName(track({ title: 'Song' }), 'https://example.com/stream', 'audio/flac')
    ).toBe('周杰伦 - Song.flac')
    expect(
      suggestFileName(track({ title: 'Song' }), 'https://example.com/stream', 'audio/mp4')
    ).toBe('周杰伦 - Song.m4a')
  })

  it('没有 content-type 时回退到 URL 后缀', () => {
    expect(suggestFileName(track({ title: 'Song' }), 'https://example.com/a.ogg?x=1')).toBe(
      '周杰伦 - Song.ogg'
    )
  })
})
