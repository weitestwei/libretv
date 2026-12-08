import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack, PersistedMusic } from '../music/types'
import type { useMusicStore as MusicStore } from './music'

interface ResolvedAudio {
  url: string
  duration: number
  title?: string
  format: string
  bitrate: number
}

const mocks = vi.hoisted(() => ({
  archive: vi.fn<(track: MusicTrack, options?: { signal?: AbortSignal }) => Promise<ResolvedAudio | null>>(),
  flac: vi.fn<(track: MusicTrack, options?: { signal?: AbortSignal }) => Promise<ResolvedAudio | null>>(),
  neteaseLyric: vi.fn<(id: string, options?: { signal?: AbortSignal }) => Promise<string>>(),
  flacLyric: vi.fn<(id: string, time?: number | string, sign?: string, options?: { signal?: AbortSignal }) => Promise<string>>(),
  assetUrl: vi.fn<(key?: string) => Promise<string | null>>(),
  persisted: vi.fn<() => PersistedMusic>(),
  persist: vi.fn(),
  removeAsset: vi.fn<() => Promise<void>>(),
  playbackStart: vi.fn<(...args: unknown[]) => Promise<void>>(),
  playbackState: vi.fn<(...args: unknown[]) => Promise<void>>(),
  playbackStop: vi.fn<() => Promise<void>>(),
  setBackground: vi.fn()
}))

vi.mock('../music/online', () => ({
  resolveArchiveTrack: mocks.archive,
  resolveFlacTrack: mocks.flac,
  fetchNeteaseLyric: mocks.neteaseLyric,
  fetchFlacLyric: mocks.flacLyric,
  isResolvableOnlineTrack: (track: MusicTrack) => Boolean(track.url || track.provider)
}))
vi.mock('../music/storage', () => ({
  assetUrl: mocks.assetUrl,
  cachedAssetUrl: vi.fn(),
  loadPersisted: mocks.persisted,
  schedulePersist: mocks.persist,
  removeAsset: mocks.removeAsset,
  putAsset: vi.fn(),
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
  isAudioFile: vi.fn(),
  optimizeCover: vi.fn(),
  parseFileName: vi.fn(),
  probeDuration: vi.fn(),
  readAudioTags: vi.fn()
}))
vi.mock('../music/download', () => ({
  canDownloadTrack: vi.fn(),
  fetchTrackAudio: vi.fn(),
  releaseAudioDownload: vi.fn(),
  saveAudioFile: vi.fn()
}))
vi.mock('../mobile/platform', () => ({ isAndroid: true }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

/** Deliberately permits callbacks captured before removal to be invoked by tests. */
class MockAudio {
  static instances: MockAudio[] = []
  static playResults: Promise<void>[] = []
  preload = ''
  volume = 1
  muted = false
  playbackRate = 1
  paused = true
  currentTime = 0
  duration = Number.NaN
  readyState = 0
  currentSrc = ''
  private source: string | null = null
  private listeners = new Map<string, Set<() => void>>()

  constructor() {
    MockAudio.instances.push(this)
  }

  get src(): string { return this.source ?? '' }
  set src(value: string) { this.source = value }
  getAttribute = vi.fn((name: string) => name === 'src' ? this.source : null)
  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') this.source = null
  })
  addEventListener = vi.fn((type: string, callback: () => void) => {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(callback)
  })
  removeEventListener = vi.fn((type: string, callback: () => void) => {
    this.listeners.get(type)?.delete(callback)
  })
  pause = vi.fn(() => {
    if (this.paused) return
    this.paused = true
    this.emit('pause')
  })
  load = vi.fn(() => {
    this.currentTime = 0
    this.readyState = 0
    this.duration = Number.NaN
    this.paused = true
  })
  play = vi.fn((): Promise<void> => {
    this.paused = false
    this.emit('play')
    return MockAudio.playResults.shift() ?? Promise.resolve()
  })
  callbacks(type: string): Array<() => void> {
    return [...(this.listeners.get(type) ?? [])]
  }
  listenerCount(): number {
    return [...this.listeners.values()].reduce((count, listeners) => count + listeners.size, 0)
  }
  emit(type: string): void {
    if (type === 'loadedmetadata') this.readyState = 1
    for (const callback of this.callbacks(type)) callback()
  }
}

function track(id: string, patch: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    title: id,
    artist: `artist-${id}`,
    duration: 180,
    source: 'url',
    url: `https://audio.test/${id}.mp3`,
    addedAt: 1,
    ...patch
  }
}

type DeferredSource = 'archive' | 'flac' | 'local'
const sources: DeferredSource[] = ['archive', 'flac', 'local']

function pendingTrack(source: DeferredSource, id = 'pending'): MusicTrack {
  return track(id, source === 'local'
    ? { source: 'local', blobKey: `audio:${id}`, url: undefined }
    : { source: 'online', provider: source, providerId: id, url: undefined })
}

function resolved(label = 'resolved'): ResolvedAudio {
  return {
    url: `https://audio.test/${label}.mp3`,
    duration: 240,
    title: label,
    format: 'flac',
    bitrate: 2000
  }
}

function pendingResolution(source: DeferredSource) {
  const task = deferred<ResolvedAudio | null>()
  if (source === 'local') {
    mocks.assetUrl.mockImplementationOnce(async () => (await task.promise)?.url ?? null)
  } else {
    mocks[source].mockReturnValueOnce(task.promise)
  }
  return task
}

function signalFor(source: DeferredSource, index = 0): AbortSignal | undefined {
  return source === 'local' ? undefined : mocks[source].mock.calls[index]?.[1]?.signal
}

async function settle(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

let store: typeof MusicStore
let mediaSession: { metadata: unknown; playbackState: string; setActionHandler: ReturnType<typeof vi.fn> }
let metadata: MediaMetadataInit[]

function seed(...tracks: MusicTrack[]): void {
  store.setState({ ready: true, tracks })
}

function audio(): MockAudio {
  expect(MockAudio.instances).toHaveLength(1)
  return MockAudio.instances[0]
}

function nativeCalls() {
  return {
    start: mocks.playbackStart.mock.calls.length,
    state: mocks.playbackState.mock.calls.length,
    stop: mocks.playbackStop.mock.calls.length,
    background: mocks.setBackground.mock.calls.length,
    metadata: metadata.length
  }
}

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  MockAudio.instances = []
  MockAudio.playResults = []
  metadata = []
  mocks.neteaseLyric.mockResolvedValue('')
  mocks.flacLyric.mockResolvedValue('')
  mocks.assetUrl.mockResolvedValue('blob:local')
  mocks.removeAsset.mockResolvedValue()
  mocks.playbackStart.mockResolvedValue()
  mocks.playbackState.mockResolvedValue()
  mocks.playbackStop.mockResolvedValue()
  mocks.persisted.mockReturnValue({
    version: 1, userTracks: [], onlineTracks: [], playlists: [], favorites: [], recents: [],
    volume: 0.82, rate: 1, repeat: 'all', shuffle: false, session: null, seeded: true
  })
  mediaSession = { metadata: null, playbackState: 'none', setActionHandler: vi.fn() }
  vi.stubGlobal('Audio', MockAudio)
  vi.stubGlobal('navigator', { mediaSession })
  vi.stubGlobal('window', {
    libretv: {
      music: {
        playbackStart: mocks.playbackStart,
        playbackState: mocks.playbackState,
        playbackStop: mocks.playbackStop,
        setBackground: mocks.setBackground
      }
    },
    MediaMetadata: class {
      constructor(value: MediaMetadataInit) { metadata.push(value) }
    }
  })
  store = (await import('./music')).useMusicStore
})

afterEach(() => {
  store?.getState().closePlayer()
  vi.unstubAllGlobals()
})

describe('music state loading lifecycle', () => {
  for (const source of sources) {
    describe(source, () => {
      it.each(['pause', 'close', 'switch'] as const)('%s cancels resolution and ignores a late result', async (action) => {
        const pending = pendingTrack(source)
        const task = pendingResolution(source)
        seed(track('old'), pending, track('next'))
        store.getState().playTrack('old')
        await settle()
        const engine = audio()
        store.getState().playTrack(pending.id)
        expect(engine.paused).toBe(true)
        expect(store.getState()).toMatchObject({ playing: false, buffering: true })
        const signal = signalFor(source)
        if (source !== 'local') expect(signal?.aborted).toBe(false)

        if (action === 'pause') store.getState().pause()
        else if (action === 'close') store.getState().closePlayer()
        else store.getState().playTrack('next')
        if (signal) expect(signal.aborted).toBe(true)
        const before = store.getState()
        const nativeBefore = nativeCalls()
        const playCount = engine.play.mock.calls.length

        task.resolve(resolved('stale'))
        await settle()

        expect(store.getState()).toBe(before)
        expect(store.getState().tracks.find((item) => item.id === pending.id)).toEqual(pending)
        expect(engine.play).toHaveBeenCalledTimes(playCount)
        expect(nativeCalls()).toEqual(nativeBefore)
        if (action === 'switch') {
          expect(engine.src).toBe('https://audio.test/next.mp3')
          expect(store.getState()).toMatchObject({ currentId: 'next', playing: true, error: '' })
        } else {
          for (const event of ['play', 'playing', 'waiting', 'stalled', 'loadedmetadata', 'error', 'ended']) engine.emit(event)
          expect(engine.listenerCount()).toBe(0)
          expect(store.getState()).toBe(before)
          expect(store.getState()).toMatchObject({ playing: false, buffering: false })
          if (action === 'close') {
            expect(store.getState().currentId).toBeNull()
            expect(engine.getAttribute('src')).toBeNull()
            expect(mocks.playbackStop).toHaveBeenCalledTimes(1)
          }
        }
      })

      it.each(['pause', 'close', 'switch'] as const)('%s ignores a late resolver rejection', async (action) => {
        const task = pendingResolution(source)
        seed(pendingTrack(source), track('next'))
        store.getState().playTrack('pending')
        if (action === 'pause') store.getState().pause()
        else if (action === 'close') store.getState().closePlayer()
        else store.getState().playTrack('next')
        const before = store.getState()
        const nativeBefore = nativeCalls()
        task.reject(new Error('cancelled resolver rejected late'))
        await settle()
        expect(store.getState()).toBe(before)
        expect(store.getState().error).toBe('')
        expect(nativeCalls()).toEqual(nativeBefore)
      })

      it.each(['resolve', 'reject'] as const)('A → B → A ignores old A %s by session, not id', async (outcome) => {
        const old = pendingResolution(source)
        const current = pendingResolution(source)
        seed(pendingTrack(source, 'A'), track('B'))
        store.getState().playTrack('A')
        const oldSignal = signalFor(source)
        store.getState().playTrack('B')
        store.getState().playTrack('A')
        expect(oldSignal?.aborted ?? true).toBe(true)
        const before = store.getState()
        const nativeBefore = nativeCalls()
        if (outcome === 'resolve') old.resolve(resolved('old-A'))
        else old.reject(new Error('old-A resolver failed'))
        await settle()

        expect(store.getState()).toBe(before)
        expect(store.getState()).toMatchObject({ currentId: 'A', playing: false, buffering: true, error: '' })
        expect(nativeCalls()).toEqual(nativeBefore)
        current.resolve(resolved('new-A'))
        await settle()
        expect(audio().src).toBe('https://audio.test/new-A.mp3')
        expect(store.getState()).toMatchObject({ currentId: 'A', playing: true, buffering: false, error: '' })
        expect(audio().play).toHaveBeenCalledTimes(2)
      })

      it('resume restarts a cancelled resolver without playing the previous track src', async () => {
        const old = pendingResolution(source)
        const current = pendingResolution(source)
        seed(track('previous'), pendingTrack(source))
        store.getState().playTrack('previous')
        await settle()
        const engine = audio()
        store.getState().playTrack('pending')
        store.getState().pause()
        store.getState().resume()
        expect(engine.src).toBe('https://audio.test/previous.mp3')
        expect(engine.paused).toBe(true)
        expect(engine.play).toHaveBeenCalledTimes(1)
        if (source !== 'local') {
          expect(signalFor(source, 0)?.aborted).toBe(true)
          expect(signalFor(source, 1)?.aborted).toBe(false)
        } else expect(mocks.assetUrl).toHaveBeenCalledTimes(2)

        old.resolve(resolved('cancelled'))
        await settle()
        expect(engine.play).toHaveBeenCalledTimes(1)
        expect(engine.paused).toBe(true)
        current.resolve(resolved('current'))
        await settle()
        expect(engine.play).toHaveBeenCalledTimes(2)
        expect(engine.src).toBe('https://audio.test/current.mp3')
        expect(store.getState()).toMatchObject({ currentId: 'pending', playing: true, buffering: false, error: '' })
      })

      it('reports a current resolver failure and can retry with resume', async () => {
        const failed = pendingResolution(source)
        const retried = pendingResolution(source)
        seed(pendingTrack(source))
        store.getState().playTrack('pending')
        failed.reject(new Error('current resolver failed'))
        await settle()
        expect(store.getState()).toMatchObject({ playing: false, buffering: false, error: 'current resolver failed' })
        expect(mocks.playbackStart).not.toHaveBeenCalled()
        store.getState().resume()
        retried.resolve(resolved('retry'))
        await settle()
        expect(audio().src).toBe('https://audio.test/retry.mp3')
        expect(store.getState()).toMatchObject({ playing: true, buffering: false, error: '' })
      })
    })
  }

  it.each(['url', ...sources] as const)('pause and resume reuse the loaded %s source and preserve position', async (source) => {
    const current = source === 'url' ? track('A') : pendingTrack(source, 'A')
    if (source === 'archive' || source === 'flac') mocks[source].mockResolvedValue(resolved('A'))
    seed(current)
    store.getState().playTrack('A')
    await settle()
    const engine = audio()
    engine.duration = 240
    engine.emit('loadedmetadata')
    engine.currentTime = 42
    engine.emit('timeupdate')
    const src = engine.src
    const loadCount = engine.load.mock.calls.length
    store.getState().pause()
    expect(engine.listenerCount()).toBe(0)
    expect(store.getState()).toMatchObject({ position: 42, playing: false, buffering: false })
    store.getState().resume()
    await settle()
    expect(engine.src).toBe(src)
    expect(engine.load).toHaveBeenCalledTimes(loadCount)
    expect(engine.play).toHaveBeenCalledTimes(2)
    expect(engine.currentTime).toBe(42)
    expect(store.getState()).toMatchObject({ currentId: 'A', position: 42, playing: true, error: '' })
    if (source === 'archive' || source === 'flac') expect(mocks[source]).toHaveBeenCalledTimes(1)
    if (source === 'local') expect(mocks.assetUrl).toHaveBeenCalledTimes(1)
  })

  it.each(['pause', 'close', 'switch'] as const)('removes restored-position metadata callbacks on %s, including queued callbacks', async (action) => {
    seed(track('A'), track('B', { duration: 200 }))
    store.setState({ currentId: 'A', queue: ['A', 'B'], position: 75 })
    store.getState().resume()
    const engine = audio()
    const oldCallbacks = engine.callbacks('loadedmetadata')
    expect(oldCallbacks).toHaveLength(1)
    if (action === 'pause') store.getState().pause()
    else if (action === 'close') store.getState().closePlayer()
    else store.getState().playTrack('B')
    const before = store.getState()
    const nativeBefore = nativeCalls()
    engine.duration = 999
    for (const callback of oldCallbacks) callback()
    await settle()
    expect(engine.currentTime).toBe(0)
    expect(store.getState()).toBe(before)
    expect(nativeCalls()).toEqual(nativeBefore)
    expect(engine.callbacks('loadedmetadata')).toHaveLength(action === 'switch' ? 1 : 0)
  })

  it('resume after pausing before metadata still applies the saved position once', async () => {
    seed(track('A'))
    store.setState({ currentId: 'A', queue: ['A'], position: 64 })
    store.getState().resume()
    const engine = audio()
    const stale = engine.callbacks('loadedmetadata')[0]
    store.getState().pause()
    store.getState().resume()
    stale()
    expect(engine.currentTime).toBe(0)
    engine.emit('timeupdate')
    expect(store.getState().position).toBe(64)
    engine.duration = 210
    engine.emit('loadedmetadata')
    expect(engine.currentTime).toBe(64)
    expect(engine.callbacks('loadedmetadata')).toHaveLength(0)
    engine.currentTime = 70
    engine.emit('loadedmetadata')
    engine.emit('timeupdate')
    await settle()
    expect(engine.currentTime).toBe(70)
    expect(store.getState()).toMatchObject({ position: 70, duration: 210, playing: true })
  })

  it.each(['pause', 'close', 'switch', 'resume', 'A-B-A'] as const)('ignores stale audio.play rejection after %s', async (action) => {
    const oldPlay = deferred<void>()
    MockAudio.playResults.push(oldPlay.promise)
    seed(track('A'), track('B'))
    store.getState().playTrack('A')
    if (action === 'pause') store.getState().pause()
    else if (action === 'close') store.getState().closePlayer()
    else if (action === 'resume') {
      store.getState().pause()
      store.getState().resume()
    } else {
      store.getState().playTrack('B')
      if (action === 'A-B-A') store.getState().playTrack('A')
    }
    const before = store.getState()
    const nativeBefore = nativeCalls()
    oldPlay.reject(new Error('stale play rejection'))
    await settle()
    expect(store.getState()).toBe(before)
    expect(store.getState().error).toBe('')
    expect(nativeCalls()).toEqual(nativeBefore)
  })

  it('reports a current audio.play rejection, rejects later events, and supports retry', async () => {
    const currentPlay = deferred<void>()
    MockAudio.playResults.push(currentPlay.promise)
    seed(track('A'))
    store.getState().playTrack('A')
    const engine = audio()
    const queuedPlay = engine.callbacks('play')[0]
    currentPlay.reject(new Error('NotAllowedError: user gesture required'))
    await settle()
    expect(store.getState()).toMatchObject({ playing: false, buffering: false, error: '点击播放按钮开始收听' })
    queuedPlay()
    engine.emit('playing')
    expect(store.getState().playing).toBe(false)
    store.getState().resume()
    await settle()
    expect(store.getState()).toMatchObject({ playing: true, buffering: false, error: '' })
  })

  it('ignores all callbacks of the previous audio session while the next track resolves', async () => {
    const task = pendingResolution('archive')
    seed(track('A'), pendingTrack('archive', 'B'))
    store.getState().playTrack('A')
    const engine = audio()
    const events = ['play', 'playing', 'pause', 'waiting', 'stalled', 'canplay', 'ended', 'error', 'loadedmetadata', 'timeupdate']
    const queued = events.flatMap((event) => engine.callbacks(event))
    expect(queued).toHaveLength(events.length)
    store.getState().playTrack('B')
    const before = store.getState()
    const nativeBefore = nativeCalls()
    engine.currentTime = 99
    engine.duration = 999
    for (const callback of queued) callback()
    expect(engine.listenerCount()).toBe(0)
    expect(store.getState()).toBe(before)
    expect(nativeCalls()).toEqual(nativeBefore)
    task.resolve(resolved('B'))
    await settle()
    expect(store.getState()).toMatchObject({ currentId: 'B', playing: true, error: '' })
  })

  it('ignores media events while currentSrc still identifies the previous resource', async () => {
    seed(track('A'), track('B'))
    store.getState().playTrack('A')
    const engine = audio()
    engine.currentSrc = engine.src
    store.getState().playTrack('B')
    const before = store.getState()
    const nativeBefore = nativeCalls()
    engine.duration = 999
    engine.currentTime = 99
    for (const event of ['loadedmetadata', 'play', 'playing', 'pause', 'waiting', 'stalled', 'timeupdate', 'error', 'ended']) engine.emit(event)
    expect(store.getState()).toBe(before)
    expect(nativeCalls()).toEqual(nativeBefore)
    engine.currentSrc = engine.src
    engine.duration = 200
    engine.currentTime = 0
    engine.emit('loadedmetadata')
    engine.emit('playing')
    await settle()
    expect(store.getState()).toMatchObject({ currentId: 'B', playing: true, duration: 200, position: 0, error: '' })
  })

  it.each(['netease', 'flac'] as const)('cancels %s lyrics and ignores old results on A → B → A', async (provider) => {
    const old = deferred<string>()
    const current = deferred<string>()
    const lyricMock = provider === 'netease' ? mocks.neteaseLyric : mocks.flacLyric
    lyricMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    seed(track('A', { provider, providerId: 'song-A', source: 'online' }), track('B'))
    store.getState().playTrack('A')
    const firstArgs = lyricMock.mock.calls[0]
    const options = firstArgs[firstArgs.length - 1] as { signal: AbortSignal }
    store.getState().playTrack('B')
    store.getState().playTrack('A')
    expect(options.signal.aborted).toBe(true)
    old.resolve('[00:00.00]old lyric')
    await settle()
    expect(store.getState().tracks.find((item) => item.id === 'A')?.lyrics).toBeUndefined()
    current.resolve('[00:00.00]current lyric')
    await settle()
    expect(store.getState().tracks.find((item) => item.id === 'A')?.lyrics).toBe('[00:00.00]current lyric')
  })

  it('current metadata, buffering and time updates still commit and update native playback', async () => {
    seed(track('A', { source: 'online', provider: 'netease', providerId: 'A' }))
    store.getState().playTrack('A')
    const engine = audio()
    engine.duration = 35
    engine.emit('loadedmetadata')
    expect(store.getState().duration).toBe(35)
    expect(store.getState().tracks[0]).toMatchObject({ duration: 35, preview: true })
    expect(engine.callbacks('loadedmetadata')).toHaveLength(0)
    expect(metadata.at(-1)?.title).toBe('A')
    expect(mocks.playbackState).toHaveBeenCalledWith(expect.objectContaining({ type: 'metadata', title: 'A', duration: 35 }))
    engine.emit('waiting')
    expect(store.getState().buffering).toBe(true)
    engine.emit('canplay')
    expect(store.getState().buffering).toBe(false)
    engine.currentTime = 12
    engine.emit('timeupdate')
    expect(store.getState().position).toBe(12)
    expect(mocks.playbackState).toHaveBeenCalledWith(expect.objectContaining({ type: 'position', position: 12, playing: true }))
    await settle()
  })

  it('current audio errors retire the session and cannot be overwritten by queued play events', async () => {
    seed(track('A'))
    store.getState().playTrack('A')
    const engine = audio()
    const oldPlay = engine.callbacks('play')[0]
    engine.emit('error')
    expect(store.getState()).toMatchObject({ playing: false, buffering: false, error: '音频加载失败，请检查地址或网络' })
    expect(engine.listenerCount()).toBe(0)
    expect(engine.paused).toBe(true)
    oldPlay()
    expect(store.getState().playing).toBe(false)
    store.getState().resume()
    await settle()
    expect(engine.load).toHaveBeenCalledTimes(2)
    expect(store.getState()).toMatchObject({ playing: true, error: '' })
  })

  it('repeat-one and repeat-off use the same playback session lifecycle', async () => {
    seed(track('A'))
    store.getState().playTrack('A')
    const engine = audio()
    store.setState({ repeat: 'one' })
    engine.currentTime = 180
    engine.paused = true
    const oldEnded = engine.callbacks('ended')[0]
    engine.emit('ended')
    await settle()
    expect(engine.currentTime).toBe(0)
    expect(engine.play).toHaveBeenCalledTimes(2)
    expect(store.getState().playing).toBe(true)
    oldEnded()
    expect(engine.play).toHaveBeenCalledTimes(2)
    store.setState({ repeat: 'off' })
    engine.currentTime = 180
    engine.paused = true
    engine.emit('ended')
    await settle()
    expect(store.getState()).toMatchObject({ currentId: 'A', position: 180, playing: false, buffering: false })
    expect(engine.listenerCount()).toBe(0)
  })

  it('initializes and resumes a persisted current track without autoplay during init', async () => {
    const current = track('saved')
    mocks.persisted.mockReturnValue({
      version: 1, userTracks: [current], onlineTracks: [], playlists: [], favorites: [], recents: [],
      volume: 0.4, rate: 1.25, repeat: 'off', shuffle: false, seeded: true,
      session: { currentId: 'saved', queue: ['saved'], position: 48, updatedAt: 1 }
    })
    store.getState().init()
    const engine = audio()
    expect(engine.play).not.toHaveBeenCalled()
    expect(store.getState()).toMatchObject({ ready: true, currentId: 'saved', position: 48, playing: false })
    store.getState().resume()
    engine.emit('loadedmetadata')
    await settle()
    expect(engine.currentTime).toBe(48)
    expect(engine.volume).toBe(0.4)
    expect(engine.playbackRate).toBe(1.25)
    expect(store.getState().playing).toBe(true)
  })

  it('handles aborted lyric rejection without changing playback or producing an unhandled rejection', async () => {
    const lyric = deferred<string>()
    mocks.flacLyric.mockReturnValueOnce(lyric.promise)
    seed(track('A', { provider: 'flac', providerId: 'A' }))
    store.getState().playTrack('A')
    store.getState().closePlayer()
    const before = store.getState()
    lyric.reject(new Error('aborted lyric'))
    await settle()
    expect(store.getState()).toBe(before)
  })

  it.each(['remove', 'replace-source'] as const)('%s cancels loading when it removes the current track', async (action) => {
    const task = pendingResolution('archive')
    seed({ ...pendingTrack('archive'), customSourceId: 'custom' })
    store.getState().playTrack('pending')
    const signal = signalFor('archive')
    if (action === 'remove') await store.getState().removeTrack('pending')
    else store.getState().replaceCustomSourceTracks('custom', [])
    expect(signal?.aborted).toBe(true)
    const before = store.getState()
    task.resolve(resolved('removed'))
    await settle()
    expect(store.getState()).toBe(before)
    expect(store.getState()).toMatchObject({ currentId: null, playing: false, buffering: false })
    expect(MockAudio.instances).toHaveLength(0)
    expect(mocks.playbackStart).not.toHaveBeenCalled()
  })
})
