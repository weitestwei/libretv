import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../music/types'

const mocks = vi.hoisted(() => ({
  resolveSource: vi.fn(),
  sourceLyric: vi.fn(),
  assetUrl: vi.fn(),
  persisted: vi.fn(),
  persist: vi.fn(),
  removeAsset: vi.fn(),
  putAsset: vi.fn(),
  canDownloadTrack: vi.fn(),
  fetchTrackAudio: vi.fn()
}))

vi.mock('../music/online', () => ({
  resolveArchiveTrack: vi.fn(),
  resolveFlacTrack: vi.fn(),
  fetchNeteaseLyric: vi.fn(() => Promise.resolve('')),
  fetchFlacLyric: vi.fn(() => Promise.resolve('')),
  isResolvableOnlineTrack: (track: MusicTrack) => Boolean(track.url || track.provider)
}))

vi.mock('../music/providers', () => ({
  resolveMusicSource: mocks.resolveSource,
  fetchMusicSourceLyric: mocks.sourceLyric
}))

vi.mock('../music/storage', () => ({
  assetUrl: mocks.assetUrl,
  cachedAssetUrl: vi.fn(),
  loadPersisted: mocks.persisted,
  schedulePersist: mocks.persist,
  removeAsset: mocks.removeAsset,
  putAsset: mocks.putAsset,
  isOnlineTrack: (track: MusicTrack) => track.source === 'online'
}))

vi.mock('../music/catalog', () => ({
  BUILTIN_PLAYLISTS: [],
  BUILTIN_RADIO_IDS: new Set(),
  DEMO_TRACK_IDS: new Set(),
  RADIO_STATIONS: [],
  DEMO_TRACKS: [],
  hashString: () => 0,
  paletteIndexFor: () => 0
}))

vi.mock('../music/id3', () => ({
  isAudioFile: vi.fn(() => false),
  optimizeCover: vi.fn(),
  parseFileName: vi.fn(),
  probeDuration: vi.fn(),
  readAudioTags: vi.fn()
}))

vi.mock('../music/download', () => ({
  canDownloadTrack: mocks.canDownloadTrack,
  fetchTrackAudio: mocks.fetchTrackAudio,
  releaseAudioDownload: vi.fn(),
  saveAudioFile: vi.fn()
}))

vi.mock('../mobile/platform', () => ({ isAndroid: false }))

class MockAudio {
  static instances: MockAudio[] = []
  preload = ''
  volume = 1
  muted = false
  playbackRate = 1
  paused = true
  currentTime = 0
  duration = Number.NaN
  readyState = 0
  private source: string | null = null
  private listeners = new Map<string, Set<() => void>>()

  constructor() {
    MockAudio.instances.push(this)
  }

  get src(): string { return this.source ?? '' }
  set src(value: string) { this.source = value }
  getAttribute = vi.fn((name: string) => (name === 'src' ? this.source : null))
  removeAttribute = vi.fn()
  addEventListener = vi.fn((type: string, cb: () => void) => {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(cb)
  })
  removeEventListener = vi.fn((type: string, cb: () => void) => {
    this.listeners.get(type)?.delete(cb)
  })
  pause = vi.fn(() => { this.paused = true })
  load = vi.fn(() => { this.paused = true; this.readyState = 0 })
  play = vi.fn(() => { this.paused = false; this.emit('play'); return Promise.resolve() })
  emit(type: string): void { for (const cb of [...(this.listeners.get(type) ?? [])]) cb() }
}

function makeTrack(id: string, provider: MusicTrack['provider']): MusicTrack {
  return {
    id,
    title: `title-${id}`,
    artist: `artist-${id}`,
    duration: 200,
    source: 'online',
    provider,
    providerId: id,
    addedAt: 1
  }
}

let store: (typeof import('./music'))['useMusicStore'] | undefined

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  MockAudio.instances = []
  mocks.assetUrl.mockResolvedValue('blob:local')
  mocks.sourceLyric.mockResolvedValue('')
  mocks.persisted.mockReturnValue({
    version: 1, userTracks: [], onlineTracks: [], playlists: [], favorites: [], recents: [],
    volume: 0.82, rate: 1, repeat: 'all', shuffle: false, session: null, seeded: true
  })
  vi.stubGlobal('Audio', MockAudio)
  vi.stubGlobal('navigator', { mediaSession: { metadata: null, playbackState: 'none', setActionHandler: vi.fn() } })
  vi.stubGlobal('window', {
    MediaMetadata: class {
      constructor(_value: unknown) {}
    },
    libretv: { music: {} }
  })
  store = (await import('./music')).useMusicStore
})

afterEach(() => {
  store?.getState().closePlayer()
  vi.unstubAllGlobals()
})

describe('懒解析商业源播放', () => {
  it('对无 url 的 kuwo 曲目调用 resolveMusicSource，使用解析出的新地址播放并补齐歌词', async () => {
    const track = makeTrack('kw-1', 'kuwo')
    mocks.resolveSource.mockResolvedValueOnce({
      url: 'https://audio-cdn.example/kw-1.flac',
      ext: 'flac',
      quality: 'flac',
      duration: 205,
      headers: { Referer: 'https://www.kuwo.cn/' }
    })
    mocks.sourceLyric.mockResolvedValueOnce('[00:01.00]测试歌词')

    store!.getState().addOnlineTracks([track])
    store!.getState().playOnlineQueue([track], track.id)
    await vi.waitFor(() => expect(MockAudio.instances[0]?.play).toHaveBeenCalled())

    expect(mocks.resolveSource).toHaveBeenCalledTimes(1)
    expect(mocks.resolveSource.mock.calls[0]?.[0]).toMatchObject({ id: 'kw-1', provider: 'kuwo' })
    expect(MockAudio.instances[0]?.src).toBe('https://audio-cdn.example/kw-1.flac')
    expect(store!.getState().playing).toBe(true)
    const updated = store!.getState().tracks.find((item) => item.id === 'kw-1')
    expect(updated?.quality).toBe('flac')
    await vi.waitFor(() => expect(store!.getState().tracks.find((item) => item.id === 'kw-1')?.lyrics).toBe('[00:01.00]测试歌词'))
  })

  it('懒解析进行中切到另一首时中止旧解析请求，迟到结果不会覆盖新曲目', async () => {
    let rejectFirst: (reason: unknown) => void = () => undefined
    const firstSignal: { current?: AbortSignal } = {}
    mocks.resolveSource
      .mockImplementationOnce((_track, options: { signal?: AbortSignal } = {}) => {
        firstSignal.current = options.signal
        return new Promise((_resolve, reject) => { rejectFirst = reject })
      })
      .mockResolvedValueOnce({ url: 'https://audio-cdn.example/second.mp3', ext: 'mp3', quality: '320k' })

    const first = makeTrack('kw-1', 'kuwo')
    const second = makeTrack('kw-2', 'kuwo')
    store!.getState().addOnlineTracks([first, second])
    store!.getState().playOnlineQueue([first], first.id)
    await vi.waitFor(() => expect(mocks.resolveSource).toHaveBeenCalledTimes(1))

    store!.getState().playOnlineQueue([second], second.id)
    await vi.waitFor(() => expect(MockAudio.instances.some((a) => a.src === 'https://audio-cdn.example/second.mp3')).toBe(true))
    expect(firstSignal.current?.aborted).toBe(true)

    rejectFirst(new Error('旧解析已取消'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const current = store!.getState()
    expect(current.currentId).toBe('kw-2')
    expect(current.playing).toBe(true)
  })

  it('持久化恢复时若残留了上次会话的旧直链，播放前仍强制重新解析而不使用旧地址', async () => {
    const stale = { ...makeTrack('kw-stale', 'kuwo'), url: 'https://expired-cdn.example/old.mp3' }
    mocks.resolveSource.mockResolvedValueOnce({
      url: 'https://fresh-cdn.example/new.mp3',
      ext: 'mp3',
      quality: '320k'
    })
    store!.getState().addOnlineTracks([stale])
    store!.getState().playOnlineQueue([stale], stale.id)
    await vi.waitFor(() => expect(mocks.resolveSource).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(MockAudio.instances.some((a) => a.src === 'https://fresh-cdn.example/new.mp3')).toBe(true))
  })

  it('懒解析返回空时给出明确错误且不播放', async () => {
    const track = makeTrack('qq-1', 'qq')
    mocks.resolveSource.mockResolvedValueOnce(null)
    store!.getState().addOnlineTracks([track])
    store!.getState().playOnlineQueue([track], track.id)
    await vi.waitFor(() => expect(store!.getState().playing).toBe(false))
    expect(MockAudio.instances.every((a) => a.play.mock.calls.length === 0)).toBe(true)
    expect(store!.getState().error).toBeTruthy()
  })
})
