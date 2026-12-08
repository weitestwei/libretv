import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PERSISTED, flushPersist, loadPersisted, schedulePersist } from './storage'
import { ONLINE_PROVIDERS, isOnlineProvider, type MusicTrack } from './types'

const STORAGE_KEY = 'libretv.music.v1'

function track(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    title: `Song ${id}`,
    artist: 'Artist',
    source: 'online',
    provider: 'audius',
    url: `https://example.com/${id}.mp3`,
    duration: 120,
    addedAt: 1000,
    ...overrides
  }
}

function load(raw: unknown): ReturnType<typeof loadPersisted> {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(raw))
  return loadPersisted()
}

beforeEach(() => {
  vi.useFakeTimers()
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value)
  })
})

afterEach(() => {
  flushPersist()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('OnlineProvider', () => {
  it('常量中的每个 provider 都能通过守卫并被持久化恢复', () => {
    for (const provider of ONLINE_PROVIDERS) expect(isOnlineProvider(provider)).toBe(true)
    const value = load({
      onlineTracks: ONLINE_PROVIDERS.map((provider) => track(provider, { provider }))
    })
    expect(value.onlineTracks.map((item) => item.provider)).toEqual([...ONLINE_PROVIDERS])
  })

  it('拒绝未知或类型错误的 provider，其他有效曲目字段仍可恢复', () => {
    for (const provider of [undefined, null, 1, {}, [], 'unknown', 'NETEASE']) {
      expect(isOnlineProvider(provider)).toBe(false)
    }
    expect(load({ onlineTracks: [{ ...track('unknown'), provider: 'unknown' }] }).onlineTracks[0])
      .toMatchObject({ id: 'unknown', provider: undefined })
  })
})

describe('loadPersisted', () => {
  it('没有数据或 JSON 已损坏时返回默认值', () => {
    expect(loadPersisted()).toEqual(DEFAULT_PERSISTED)
    localStorage.setItem(STORAGE_KEY, '{broken')
    expect(loadPersisted()).toEqual(DEFAULT_PERSISTED)
    expect(load(null)).toEqual(DEFAULT_PERSISTED)
  })

  it.each(['archive', 'flac'] as const)('%s 可无 URL 凭 providerId 恢复', (provider) => {
    const value = load({
      onlineTracks: [
        track('valid', { provider, providerId: 'song-1', url: '' }),
        track('missing-id', { provider, url: undefined }),
        track('empty-id', { provider, providerId: '   ', url: '   ' }),
        { ...track('number-id', { provider, url: undefined }), providerId: 42 }
      ]
    })
    expect(value.onlineTracks).toHaveLength(1)
    expect(value.onlineTracks[0]).toMatchObject({
      id: 'valid',
      provider,
      providerId: 'song-1',
      url: undefined
    })
  })

  it('其他 provider 仍需 URL，本地曲目仍需 blobKey', () => {
    const value = load({
      onlineTracks: [track('netease', { provider: 'netease', providerId: '1', url: '' })],
      userTracks: [
        track('missing-blob', { source: 'local', provider: 'flac', providerId: '2' }),
        track('local', { source: 'local', url: undefined, blobKey: 'audio:local' })
      ]
    })
    expect(value.onlineTracks).toEqual([])
    expect(value.userTracks.map((item) => item.id)).toEqual(['local'])
  })

  it.each([123456, '123456'])('完整保留 FLAC 元数据与 time=%s 并支持保存往返', (time) => {
    const flacMeta = {
      time,
      sign: 'signed-value',
      minfo: [
        { level: 'lossless', bitrate: '2000', format: 'flac', size: '20MB' },
        { level: 'high', bitrate: '320', format: 'mp3' }
      ],
      bitrate: '2000',
      format: 'flac'
    }
    const value = load({
      onlineTracks: [track('flac-1', { provider: 'flac', providerId: '1', url: '', flacMeta })],
      userTracks: [track('downloaded', { source: 'local', blobKey: 'audio:1', flacMeta })]
    })
    expect(value.onlineTracks[0].flacMeta).toEqual(flacMeta)
    expect(value.userTracks[0].flacMeta).toEqual(flacMeta)
    schedulePersist(value)
    vi.advanceTimersByTime(250)
    const restored = loadPersisted()
    expect(restored.onlineTracks[0].flacMeta).toEqual(flacMeta)
    expect(restored.userTracks[0].flacMeta).toEqual(flacMeta)
    expect(restored.onlineTracks[0].provider).toBe('flac')
  })

  it('逐字段过滤损坏的 FLAC 元数据与不完整的音质条目', () => {
    const value = load({
      onlineTracks: [{
        ...track('bad-meta', { provider: 'flac' }),
        flacMeta: {
          time: Infinity,
          sign: { value: 'invalid' },
          bitrate: 320,
          format: false,
          ignored: 'unknown',
          minfo: [
            null,
            [],
            'bad',
            {},
            { level: 'high', bitrate: 320, format: 'mp3' },
            { level: 'high', bitrate: '320', format: '' },
            { level: ' ', bitrate: '320', format: 'mp3' },
            { level: 'high', bitrate: '320', format: 'mp3', size: 10, extra: true }
          ]
        }
      }]
    })
    expect(value.onlineTracks[0].flacMeta).toEqual({
      time: undefined,
      sign: undefined,
      bitrate: undefined,
      format: undefined,
      minfo: [{ level: 'high', bitrate: '320', format: 'mp3', size: undefined }]
    })
  })

  it.each([null, [], 'invalid', 42, { time: {}, sign: [], minfo: 'invalid' }])(
    '丢弃无效的 FLAC 元数据 %j，不丢弃有效曲目',
    (flacMeta) => {
      const value = load({ onlineTracks: [{ ...track('valid'), flacMeta }] })
      expect(value.onlineTracks).toHaveLength(1)
      expect(value.onlineTracks[0].flacMeta).toBeUndefined()
    }
  )
})

describe('onlineTracks 引用优先裁剪', () => {
  const referenced = ['favorite', 'queue', 'current', 'recent', 'playlist'].map((id) => track(id))
  const cached = Array.from({ length: 600 }, (_, index) => track(`cached-${index}`))

  function referencedValue(): ReturnType<typeof loadPersisted> {
    return {
      ...DEFAULT_PERSISTED,
      onlineTracks: [...referenced, ...cached],
      favorites: ['favorite'],
      session: { currentId: 'current', queue: ['queue'], position: 10, updatedAt: 1000 },
      recents: [{ trackId: 'recent', playedAt: 1000, count: 1 }],
      playlists: [{
        id: 'playlist-1',
        name: 'Playlist',
        trackIds: ['playlist'],
        createdAt: 1000,
        updatedAt: 1000
      }]
    }
  }

  function expectReferencedFirst(value: ReturnType<typeof loadPersisted>): void {
    expect(value.onlineTracks.map((item) => item.id)).toEqual([
      ...referenced.map((item) => item.id),
      ...cached.slice(-495).map((item) => item.id)
    ])
  }

  it('读取时保留 favorites/queue/current/recents/playlists 引用及最新缓存', () => {
    expectReferencedFirst(load(referencedValue()))
  })

  it('写入时采用相同规则，且不修改调用方数据', () => {
    const value = referencedValue()
    schedulePersist(value)
    flushPersist()
    expectReferencedFirst(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
    expect(value.onlineTracks).toHaveLength(605)
    expectReferencedFirst(loadPersisted())
  })

  it.each([500, 501])('%i 首引用曲目全部保留并裁掉全部非引用曲目', (count) => {
    const protectedTracks = Array.from({ length: count }, (_, index) => track(`ref-${index}`))
    const value = load({
      onlineTracks: [...protectedTracks, ...cached],
      favorites: protectedTracks.map((item) => item.id)
    })
    expect(value.onlineTracks.map((item) => item.id)).toEqual(protectedTracks.map((item) => item.id))
  })

  it('无引用时只保留最新的 500 首', () => {
    const value = load({ onlineTracks: cached })
    expect(value.onlineTracks.map((item) => item.id)).toEqual(cached.slice(-500).map((item) => item.id))
  })
})

describe('schedulePersist', () => {
  it('防抖保存最后一次提交，并可显式 flush', () => {
    schedulePersist({ ...DEFAULT_PERSISTED, volume: 0.2 })
    vi.advanceTimersByTime(200)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    schedulePersist({ ...DEFAULT_PERSISTED, volume: 0.7 })
    vi.advanceTimersByTime(249)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    vi.advanceTimersByTime(1)
    expect(loadPersisted().volume).toBe(0.7)
    schedulePersist({ ...DEFAULT_PERSISTED, volume: 0.5 })
    flushPersist()
    expect(loadPersisted().volume).toBe(0.5)
  })
})
