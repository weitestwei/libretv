import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../types'
import {
  DEFAULT_MUSIC_SOURCE_KEYS,
  MUSIC_SOURCE_REGISTRY,
  fetchMusicSourceLyric,
  getMusicSourceAdapter,
  isLazyResolvableProvider,
  resolveMusicSource
} from './index'
import type { MusicSourceAdapter } from './types'
import { createRecordingRequester, installOfflineFetchGuard, jsonResponse, makeTrack } from './testUtils'

describe('providers/index.ts 注册表与分发', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('注册 11 个聚合源描述（不含 flac/itunes/radio-browser/openverse），defaultEnabled 符合约定', () => {
    const keys = Object.keys(MUSIC_SOURCE_REGISTRY)
    expect(keys.sort()).toEqual(
      [
        'netease',
        'kuwo',
        'kugou',
        'fivesing',
        'jamendo',
        'ccmixter',
        'fma',
        'qq',
        'audius',
        'wikimedia',
        'archive'
      ].sort()
    )
    for (const excluded of ['flac', 'itunes', 'radio-browser', 'openverse']) {
      expect(MUSIC_SOURCE_REGISTRY[excluded]).toBeUndefined()
    }
    for (const enabled of ['netease', 'kuwo', 'fivesing', 'jamendo', 'ccmixter', 'fma', 'audius', 'wikimedia']) {
      expect(MUSIC_SOURCE_REGISTRY[enabled].defaultEnabled).toBe(true)
    }
    for (const disabled of ['qq', 'kugou', 'archive']) {
      expect(MUSIC_SOURCE_REGISTRY[disabled].defaultEnabled).toBe(false)
    }
    expect(DEFAULT_MUSIC_SOURCE_KEYS.length).toBe(8)
    expect(DEFAULT_MUSIC_SOURCE_KEYS.every((key) => MUSIC_SOURCE_REGISTRY[key].defaultEnabled)).toBe(true)
  })

  it('getMusicSourceAdapter 支持 DI requester，resolveMusicSource 对未注册 provider 返回 null', async () => {
    const { requester, calls } = createRecordingRequester((req) => {
      const br = new URL(req.url).searchParams.get('br')
      return jsonResponse({ data: { url: `https://kw.test/${br}.mp3`, format: 'mp3', bitrate: br === '128kmp3' ? 128 : 320 } })
    })
    expect(getMusicSourceAdapter('itunes')).toBeUndefined()
    expect(getMusicSourceAdapter('flac')).toBeUndefined()
    expect(resolveMusicSource(makeTrack({ id: 'it-1', provider: 'itunes' }))).toBeNull()
    expect(resolveMusicSource(makeTrack({ id: 'fl-1', provider: 'flac' }))).toBeNull()

    const kwTrack = makeTrack({
      id: 'kuwo-123',
      provider: 'kuwo',
      providerId: '123',
      title: '酷我曲'
    })
    const resolvedPromise = resolveMusicSource(kwTrack, { requester, preferLossless: false })
    expect(resolvedPromise).not.toBeNull()
    const resolved = await resolvedPromise!
    expect(resolved.url).toBe('https://kw.test/320kmp3.mp3')
    expect(calls.length).toBe(1)
  })

  it('isLazyResolvableProvider 标记需要懒解析的源', () => {
    for (const p of ['kuwo', 'qq', 'kugou', 'fivesing', 'fma', 'netease']) {
      expect(isLazyResolvableProvider(p)).toBe(true)
    }
    expect(isLazyResolvableProvider('ccmixter')).toBe(false)
    expect(isLazyResolvableProvider('audius')).toBe(false)
    expect(isLazyResolvableProvider(undefined)).toBe(false)
  })

  it('fetchMusicSourceLyric 返回 string：优先本适配器歌词', async () => {
    const { requester } = createRecordingRequester(() =>
      jsonResponse({ data: { lrclist: [{ time: 1, line: '酷我歌词' }] } })
    )
    const neteaseSearch = vi.fn()
    const fakeNetease = {
      descriptor: MUSIC_SOURCE_REGISTRY.netease,
      search: neteaseSearch,
      resolve: vi.fn()
    } as unknown as MusicSourceAdapter

    const result = await fetchMusicSourceLyric(
      makeTrack({ id: 'kuwo-1', provider: 'kuwo', providerId: '1' }),
      { requester, neteaseAdapter: fakeNetease }
    )
    expect(typeof result).toBe('string')
    expect(result).toContain('[00:01.00]酷我歌词')
    expect(neteaseSearch).not.toHaveBeenCalled()
  })

  it('fetchMusicSourceLyric 跨源网易云匹配：标题归一完全一致且时长差 <= 8 秒', async () => {
    const candidates: MusicTrack[] = [
      makeTrack({ id: 'netease-1', provider: 'netease', title: '别的歌名', duration: 200 }),
      makeTrack({ id: 'netease-2', provider: 'netease', title: '歌名(翻唱)', duration: 200 }),
      makeTrack({ id: 'netease-3', provider: 'netease', title: '歌名', duration: 215 }),
      makeTrack({ id: 'netease-4', provider: 'netease', title: ' 歌 名 ', duration: 205 }),
      makeTrack({ id: 'netease-5', provider: 'netease', title: '歌名', duration: 200 })
    ]
    const lyricsSpy = vi.fn(async (t: MusicTrack) =>
      t.id === 'netease-4' ? '[00:01.00]匹配到的歌词' : ''
    )
    const fakeNetease: MusicSourceAdapter = {
      descriptor: MUSIC_SOURCE_REGISTRY.netease,
      search: vi.fn(async () => candidates),
      resolve: async () => ({ url: 'https://x.test/a.mp3', ext: 'mp3', quality: '128k' }),
      lyrics: lyricsSpy
    }
    const track = makeTrack({
      id: 'kugou-H1',
      provider: 'kugou',
      providerId: 'H1',
      title: '歌名',
      artist: '歌手甲',
      duration: 200
    })

    const result = await fetchMusicSourceLyric(track, { neteaseAdapter: fakeNetease })
    expect(typeof result).toBe('string')
    expect(result).toBe('[00:01.00]匹配到的歌词')
    expect(fakeNetease.search).toHaveBeenCalledWith('歌名 歌手甲', expect.objectContaining({ limit: 5 }))
    expect(lyricsSpy).toHaveBeenCalledTimes(1)
    expect(lyricsSpy.mock.calls[0][0].id).toBe('netease-4')
  })

  it('fetchMusicSourceLyric 拿不到歌词时返回空字符串 ""（非对象）', async () => {
    const fakeNetease: MusicSourceAdapter = {
      descriptor: MUSIC_SOURCE_REGISTRY.netease,
      search: vi.fn(async () => []),
      resolve: async () => ({ url: 'https://x.test/a.mp3', ext: 'mp3', quality: '128k' }),
      lyrics: vi.fn(async () => '')
    }
    const result = await fetchMusicSourceLyric(
      makeTrack({ id: 'kugou-H9', provider: 'kugou', providerId: 'H9', title: '无词曲' }),
      { neteaseAdapter: fakeNetease }
    )
    expect(result).toBe('')
    expect(typeof result).toBe('string')
  })
})
