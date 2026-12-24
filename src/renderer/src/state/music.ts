import { create } from 'zustand'
import { isLazyResolveProvider, type AddUrlTrackPayload, type MusicPlaylist, type MusicRecent, type MusicTrack, type PersistedMusic, type RepeatMode } from '../music/types'
import { fetchMusicSourceLyric, resolveMusicSource } from '../music/providers'
import { validateDownloadDuration, validateDownloadHeader } from '../music/downloadSafety'
import {
  BUILTIN_PLAYLISTS,
  BUILTIN_RADIO_IDS,
  DEMO_TRACK_IDS,
  RADIO_STATIONS,
  DEMO_TRACKS,
  hashString,
  paletteIndexFor
} from '../music/catalog'
import { isAudioFile, optimizeCover, parseFileName, probeDuration, readAudioTags } from '../music/id3'
import {
  canDownloadTrack,
  fetchTrackAudio,
  releaseAudioDownload,
  saveAudioFile,
  type AudioDownload
} from '../music/download'
import { insertNext, nextTrackId, prevTrackId } from '../music/queue'
import {
  fetchFlacLyric,
  fetchNeteaseLyric,
  isResolvableOnlineTrack,
  resolveArchiveTrack,
  resolveFlacTrack
} from '../music/online'
import {
  assetUrl,
  cachedAssetUrl,
  isOnlineTrack,
  loadPersisted,
  putAsset,
  removeAsset,
  savePlaybackSession,
  schedulePersist
} from '../music/storage'
import { isAndroid } from '../mobile/platform'

export interface MusicState {
  ready: boolean
  tracks: MusicTrack[]
  playlists: MusicPlaylist[]
  favorites: string[]
  recents: MusicRecent[]
  queue: string[]
  currentId: string | null
  playing: boolean
  buffering: boolean
  position: number
  duration: number
  volume: number
  muted: boolean
  rate: number
  repeat: RepeatMode
  shuffle: boolean
  error: string
  importing: boolean
  importProgress: number
  /** 正在下载到本地的曲目 id */
  downloadingId: string | null
  downloadProgress: number

  init: () => void
  persist: () => void
  importFiles: (files: FileList | File[]) => Promise<number>
  /** 把允许保存的在线曲目下载到本地音乐库（离线可听） */
  downloadTrack: (
    id: string,
    options?: { exportFile?: boolean }
  ) => Promise<{ trackId: string; path?: string | null; duplicate?: boolean }>
  addUrlTrack: (payload: AddUrlTrackPayload) => MusicTrack
  removeTrack: (id: string) => Promise<void>
  toggleFavorite: (id: string) => void
  createPlaylist: (name: string, description?: string) => MusicPlaylist
  renamePlaylist: (id: string, name: string) => void
  deletePlaylist: (id: string) => void
  addToPlaylist: (playlistId: string, trackId: string) => boolean
  removeFromPlaylist: (playlistId: string, trackId: string) => void

  /** 把在线搜索结果加入内存曲库（只保留播放/收藏过的，浏览结果不落盘） */
  addOnlineTracks: (tracks: MusicTrack[]) => void
  playOnlineQueue: (tracks: MusicTrack[], startId?: string) => void
  toggleOnlineFavorite: (track: MusicTrack) => boolean
  /** 用最新同步结果整体替换某个自定义音源的曲目 */
  replaceCustomSourceTracks: (sourceId: string, tracks: MusicTrack[]) => void

  playTrack: (id: string, queue?: string[]) => void
  playQueue: (ids: string[], startId?: string) => void
  playPlaylist: (playlistId: string, shuffle?: boolean) => void
  toggle: () => void
  pause: () => void
  resume: () => void
  /** 关闭底部播放条：停止播放并清空当前曲目（队列保留） */
  closePlayer: () => void
  next: (auto?: boolean) => void
  prev: () => void
  seek: (seconds: number) => void
  setVolume: (volume: number) => void
  toggleMute: () => void
  setRate: (rate: number) => void
  cycleRepeat: () => void
  toggleShuffle: () => void
  playNext: (trackId: string) => void
  removeFromQueue: (trackId: string) => void
  clearQueue: () => void
}

function uid(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${random}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function uniqueTracks(tracks: MusicTrack[]): MusicTrack[] {
  const seen = new Set<string>()
  return tracks.filter((track) => {
    if (seen.has(track.id)) return false
    seen.add(track.id)
    return true
  })
}

function snapshot(state: MusicState): PersistedMusic {
  const online = state.tracks.filter(isOnlineTrack)
  const referenced = new Set<string>([
    ...state.favorites,
    ...state.queue,
    ...(state.currentId ? [state.currentId] : []),
    ...state.recents.map((recent) => recent.trackId),
    ...state.playlists.flatMap((playlist) => playlist.trackIds)
  ])
  const referencedOnline = online.filter((track) => referenced.has(track.id))
  const recentOnline = online.filter((track) => !referenced.has(track.id)).slice(-200)

  return {
    version: 1,
    userTracks: state.tracks.filter((track) => !track.builtin && !isOnlineTrack(track)),
    onlineTracks: uniqueTracks([...recentOnline, ...referencedOnline]),
    playlists: state.playlists,
    favorites: state.favorites,
    recents: state.recents,
    volume: state.volume,
    rate: state.rate,
    repeat: state.repeat,
    shuffle: state.shuffle,
    session: {
      currentId: state.currentId,
      queue: state.queue,
      position: state.position,
      updatedAt: Date.now()
    },
    seeded: true
  }
}

export const useMusicStore = create<MusicState>((set, get) => ({
  ready: false,
  tracks: [],
  playlists: [],
  favorites: [],
  recents: [],
  queue: [],
  currentId: null,
  playing: false,
  buffering: false,
  position: 0,
  duration: 0,
  volume: 0.82,
  muted: false,
  rate: 1,
  repeat: 'all',
  shuffle: false,
  error: '',
  importing: false,
  importProgress: 0,
  downloadingId: null,
  downloadProgress: 0,

  init: () => {
    if (get().ready) return
    const persisted = loadPersisted()
    const persistedUser = persisted.userTracks.filter(
      (track) => !DEMO_TRACK_IDS.has(track.id) && !BUILTIN_RADIO_IDS.has(track.id)
    )
    // 兼容旧版本：早期在线曲目可能被写进 userTracks，这里迁回 onlineTracks
    const userTracks = persistedUser.filter((track) => !isOnlineTrack(track))
    const onlineTracks = uniqueTracks([
      ...persisted.onlineTracks,
      ...persistedUser.filter(isOnlineTrack)
    ]).filter((track) => !DEMO_TRACK_IDS.has(track.id) && !BUILTIN_RADIO_IDS.has(track.id))
    const tracks = uniqueTracks([...DEMO_TRACKS, ...RADIO_STATIONS, ...userTracks, ...onlineTracks])
    const playlists = persisted.seeded
      ? persisted.playlists
      : [
          ...BUILTIN_PLAYLISTS,
          ...persisted.playlists.filter(
            (playlist) => !BUILTIN_PLAYLISTS.some((builtin) => builtin.id === playlist.id)
          )
        ]
    const trackIds = new Set(tracks.map((track) => track.id))
    const session = persisted.session
    const currentId =
      session?.currentId && trackIds.has(session.currentId) ? session.currentId : null
    const current = currentId ? tracks.find((track) => track.id === currentId) : undefined
    const queue = (session?.queue ?? []).filter((id) => trackIds.has(id))
    const position =
      current && !current.radio
        ? Math.max(0, Math.min(session?.position ?? 0, current.duration || Infinity))
        : 0

    set({
      tracks,
      playlists,
      favorites: persisted.favorites.filter((id) => trackIds.has(id)),
      recents: persisted.recents.filter((recent) => trackIds.has(recent.trackId)),
      queue: queue.length > 0 ? queue : currentId ? [currentId] : [],
      currentId,
      position,
      duration: current?.duration ?? 0,
      volume: persisted.volume,
      rate: persisted.rate,
      repeat: persisted.repeat,
      shuffle: persisted.shuffle,
      ready: true
    })

    ensureAudio()
    if (current) updateMediaSession(current, false)
    if (!persisted.seeded) get().persist()
  },

  persist: () => {
    schedulePersist(snapshot(get()))
  },

  importFiles: async (files) => {
    const list = Array.from(files).filter(isAudioFile)
    if (list.length === 0) return 0
    set({ importing: true, importProgress: 0 })
    const imported: MusicTrack[] = []
    try {
      for (let index = 0; index < list.length; index += 1) {
        const file = list[index]
        try {
          const duplicated = get().tracks.some(
            (track) =>
              track.source === 'local' &&
              track.fileName === file.name &&
              track.fileSize === file.size
          )
          if (duplicated) continue

          const [tags, duration] = await Promise.all([readAudioTags(file), probeDuration(file)])
          const id = uid('local')
          const blobKey = `audio:${id}`
          await putAsset(blobKey, file)
          let coverKey: string | undefined
          if (tags.cover) {
            coverKey = `cover:${id}`
            await putAsset(coverKey, await optimizeCover(tags.cover))
          }
          const parsed = parseFileName(file.name)
          const track: MusicTrack = {
            id,
            title: tags.title?.trim() || parsed.title,
            artist: tags.artist?.trim() || parsed.artist || '未知歌手',
            album: tags.album?.trim() || undefined,
            duration,
            source: 'local',
            blobKey,
            coverKey,
            lyrics: tags.lyrics,
            gradient: paletteIndexFor(id),
            addedAt: Date.now(),
            fileName: file.name,
            fileSize: file.size
          }
          imported.push(track)
        } catch {
          /* 单个文件失败不影响其余文件 */
        }
        set({ importProgress: (index + 1) / list.length })
      }
      if (imported.length > 0) {
        set((state) => ({ tracks: [...state.tracks, ...imported] }))
        get().persist()
      }
    } finally {
      set({ importing: false })
    }
    return imported.length
  },

  downloadTrack: async (id, options) => {
    const track = get().tracks.find((item) => item.id === id)
    if (!track) throw new Error('歌曲不存在')
    const check = canDownloadTrack(track)
    if (!check.ok) throw new Error(check.reason || '该来源不支持下载')
    if (get().downloadingId) throw new Error('已有歌曲正在下载，请稍候')

    let playable = track
    let src = track.url ?? ''
    if (!src && track.provider === 'archive') {
      const resolved = await resolveArchiveTrack(track)
      if (!resolved) throw new Error('该档案条目没有可下载的音频文件')
      playable = {
        ...track,
        url: resolved.url,
        duration: resolved.duration > 0 ? resolved.duration : track.duration,
        title: resolved.title || track.title,
        album: resolved.title ? track.title : track.album
      }
      src = resolved.url
    }
    if (!src && track.provider === 'flac') {
      const resolved = await resolveFlacTrack(track)
      if (!resolved) throw new Error('该无损歌曲解析下载地址失败，请重试')
      playable = {
        ...track,
        url: resolved.url,
        duration: resolved.duration > 0 ? resolved.duration : track.duration
      }
      src = resolved.url
    }
    let downloadHeaders: Record<string, string> | undefined
    if (!src && track.provider && isLazyResolveProvider(track.provider)) {
      const resolved = await resolveMusicSource(track, { preferLossless: true })
      if (resolved?.url) {
        playable = {
          ...track,
          url: resolved.url,
          quality: resolved.quality || track.quality,
          duration: resolved.duration && resolved.duration > 0 ? resolved.duration : track.duration,
          cover: resolved.cover || track.cover
        }
        src = resolved.url
        downloadHeaders = resolved.headers
      }
    }
    if (!src) throw new Error('音频地址为空')

    set({ downloadingId: id, downloadProgress: 0 })
    let download: AudioDownload | null = null
    try {
      const audio = await fetchTrackAudio(playable, src, (ratio) =>
        set({ downloadProgress: Math.max(0, Math.min(1, ratio)) }), downloadHeaders
      )
      download = audio
      validateDownloadHeader(audio.bytes, audio.contentType)
      await validateDownloadDuration(audio.bytes, audio.contentType, audio.fileName, playable.duration)

      // 同一首歌重复下载时直接复用已有本地条目
      const duplicate = get().tracks.find(
        (item) =>
          item.source === 'local' &&
          item.title === playable.title &&
          item.artist === playable.artist &&
          (item.fileSize === audio.size || Math.abs(item.duration - playable.duration) < 1)
      )
      if (duplicate) {
        let path: string | null = null
        if (options?.exportFile) path = await saveAudioFile(audio, audio.fileName)
        return { trackId: duplicate.id, path, duplicate: true }
      }

      const localId = uid('local')
      const blobKey = `audio:${localId}`
      const blob = new Blob([audio.bytes as unknown as BlobPart], {
        type: audio.contentType || 'audio/mpeg'
      })
      await putAsset(blobKey, blob)

      const localTrack: MusicTrack = {
        id: localId,
        title: playable.title,
        artist: playable.artist,
        album: playable.album,
        duration: playable.duration,
        cover: playable.cover,
        gradient: playable.gradient,
        source: 'local',
        blobKey,
        lyrics: playable.lyrics,
        provider: playable.provider,
        providerId: playable.providerId,
        externalUrl: playable.externalUrl,
        license: playable.license,
        licenseUrl: playable.licenseUrl,
        description: playable.description,
        tags: playable.tags,
        addedAt: Date.now(),
        fileName: download.fileName,
        fileSize: download.size
      }
      set((state) => ({ tracks: [...state.tracks, localTrack] }))
      get().persist()

      let path: string | null = null
      if (options?.exportFile) path = await saveAudioFile(download, download.fileName)
      return { trackId: localId, path }
    } finally {
      releaseAudioDownload(download)
      set({ downloadingId: null, downloadProgress: 0 })
    }
  },

  addUrlTrack: (payload) => {
    const url = payload.url.trim()
    if (!/^https?:\/\//i.test(url)) throw new Error('请输入 http(s) 音频直链')
    const id = uid(payload.radio ? 'radio' : 'url')
    let hostname = '网络音频'
    try {
      hostname = new URL(url).hostname
    } catch {
      /* ignore */
    }
    const track: MusicTrack = {
      id,
      title: payload.title?.trim() || hostname,
      artist: payload.artist?.trim() || (payload.radio ? '自定义电台' : '未知歌手'),
      album: payload.radio ? 'LIVE RADIO' : '网络音频',
      duration: 0,
      source: payload.radio ? 'radio' : 'url',
      url,
      radio: Boolean(payload.radio),
      cover: payload.cover?.trim() || undefined,
      description: payload.description?.trim() || undefined,
      gradient: paletteIndexFor(id),
      addedAt: Date.now()
    }
    set((state) => ({ tracks: [...state.tracks, track] }))
    get().persist()
    return track
  },

  removeTrack: async (id) => {
    const track = get().tracks.find((item) => item.id === id)
    if (!track || track.builtin) return
    if (track.blobKey) await removeAsset(track.blobKey)
    if (track.coverKey) await removeAsset(track.coverKey)
    const wasCurrent = get().currentId === id
    if (wasCurrent) stopAudio()
    set((state) => ({
      tracks: state.tracks.filter((item) => item.id !== id),
      favorites: state.favorites.filter((favorite) => favorite !== id),
      recents: state.recents.filter((recent) => recent.trackId !== id),
      queue: state.queue.filter((queued) => queued !== id),
      playlists: state.playlists.map((playlist) => ({
        ...playlist,
        trackIds: playlist.trackIds.filter((trackId) => trackId !== id)
      })),
      currentId: wasCurrent ? null : state.currentId,
      playing: wasCurrent ? false : state.playing,
      buffering: wasCurrent ? false : state.buffering,
      position: wasCurrent ? 0 : state.position,
      duration: wasCurrent ? 0 : state.duration
    }))
    get().persist()
  },

  toggleFavorite: (id) => {
    if (!get().tracks.some((track) => track.id === id)) return
    set((state) => ({
      favorites: state.favorites.includes(id)
        ? state.favorites.filter((favorite) => favorite !== id)
        : [id, ...state.favorites]
    }))
    get().persist()
  },

  createPlaylist: (name, description) => {
    const id = uid('pl')
    const playlist: MusicPlaylist = {
      id,
      name: name.trim() || '未命名歌单',
      description: description?.trim() || undefined,
      trackIds: [],
      gradient: paletteIndexFor(id),
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    set((state) => ({ playlists: [playlist, ...state.playlists] }))
    get().persist()
    return playlist
  },

  renamePlaylist: (id, name) => {
    const trimmed = name.trim()
    if (!trimmed) return
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === id ? { ...playlist, name: trimmed, updatedAt: Date.now() } : playlist
      )
    }))
    get().persist()
  },

  deletePlaylist: (id) => {
    set((state) => ({ playlists: state.playlists.filter((playlist) => playlist.id !== id) }))
    get().persist()
  },

  addToPlaylist: (playlistId, trackId) => {
    if (!get().tracks.some((track) => track.id === trackId)) return false
    const playlist = get().playlists.find((item) => item.id === playlistId)
    if (!playlist || playlist.trackIds.includes(trackId)) return false
    set((state) => ({
      playlists: state.playlists.map((item) =>
        item.id === playlistId
          ? { ...item, trackIds: [...item.trackIds, trackId], updatedAt: Date.now() }
          : item
      )
    }))
    get().persist()
    return true
  },

  removeFromPlaylist: (playlistId, trackId) => {
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === playlistId
          ? {
              ...playlist,
              trackIds: playlist.trackIds.filter((id) => id !== trackId),
              updatedAt: Date.now()
            }
          : playlist
      )
    }))
    get().persist()
  },

  addOnlineTracks: (items) => {
    const existing = new Set(get().tracks.map((track) => track.id))
    const additions = items.filter(
      (track) => isResolvableOnlineTrack(track) && !existing.has(track.id)
    )
    if (additions.length === 0) return
    set((state) => ({ tracks: [...state.tracks, ...additions] }))
    get().persist()
  },

  playOnlineQueue: (items, startId) => {
    const playable = items.filter((track) => isResolvableOnlineTrack(track))
    if (playable.length === 0) return
    get().addOnlineTracks(playable)
    const ids = playable.map((track) => track.id)
    const start = startId && ids.includes(startId) ? startId : ids[0]
    get().playQueue(ids, start)
  },

  toggleOnlineFavorite: (track) => {
    const willFavorite = !get().favorites.includes(track.id)
    get().addOnlineTracks([track])
    get().toggleFavorite(track.id)
    return willFavorite
  },

  replaceCustomSourceTracks: (sourceId, nextTracks) => {
    const state = get()
    const normalized = nextTracks.map((track) => ({ ...track, customSourceId: sourceId }))
    const previousIds = new Set(
      state.tracks.filter((track) => track.customSourceId === sourceId).map((track) => track.id)
    )
    const nextIds = new Set(normalized.map((track) => track.id))
    const keep = state.tracks.filter((track) => track.customSourceId !== sourceId)
    const keepIds = new Set(keep.map((track) => track.id))
    const additions = normalized.filter((track) => !keepIds.has(track.id))
    const stopped = Boolean(
      state.currentId && previousIds.has(state.currentId) && !nextIds.has(state.currentId)
    )
    if (stopped) stopAudio()

    set({
      tracks: [...keep, ...additions],
      favorites: state.favorites.filter((id) => !previousIds.has(id) || nextIds.has(id)),
      queue: state.queue.filter((id) => !previousIds.has(id) || nextIds.has(id)),
      playlists: state.playlists.map((playlist) => ({
        ...playlist,
        trackIds: playlist.trackIds.filter((id) => !previousIds.has(id) || nextIds.has(id))
      })),
      recents: state.recents.filter(
        (recent) => !previousIds.has(recent.trackId) || nextIds.has(recent.trackId)
      ),
      ...(stopped
        ? { currentId: null, playing: false, buffering: false, position: 0, duration: 0, error: '' }
        : {})
    })
    get().persist()
  },

  playTrack: (id, queue) => {
    const track = get().tracks.find((item) => item.id === id)
    if (!track) return
    const trackIds = new Set(get().tracks.map((item) => item.id))
    let nextQueue = queue ? queue.filter((queued) => trackIds.has(queued)) : get().queue
    if (!nextQueue.includes(id)) nextQueue = [...nextQueue, id]
    if (nextQueue.length === 0) nextQueue = [id]

    set({
      queue: nextQueue,
      currentId: id,
      playing: false,
      position: 0,
      duration: track.duration,
      error: '',
      buffering: true
    })
    // 切歌直通：清节流窗口，新曲首拍立即上报（避免沿用上一首的 1Hz 窗口）
    resetPositionThrottle()
    recordPlay(id)
    void loadAndPlay(track, 0)
  },

  playQueue: (ids, startId) => {
    const trackIds = new Set(get().tracks.map((track) => track.id))
    const queue = ids.filter((id) => trackIds.has(id))
    if (queue.length === 0) return
    const start = startId && queue.includes(startId) ? startId : queue[0]
    get().playTrack(start, queue)
  },

  playPlaylist: (playlistId, shuffle = false) => {
    const playlist = get().playlists.find((item) => item.id === playlistId)
    if (!playlist) return
    const trackIds = new Set(get().tracks.map((track) => track.id))
    const queue = playlist.trackIds.filter((id) => trackIds.has(id))
    if (queue.length === 0) return
    const start = shuffle ? queue[Math.floor(Math.random() * queue.length)] : queue[0]
    get().playTrack(start, queue)
  },

  toggle: () => {
    const state = get()
    if (state.currentId) {
      if (state.playing) state.pause()
      else state.resume()
      return
    }
    const songs = state.tracks.filter((track) => !track.radio)
    if (songs.length > 0) state.playQueue(songs.map((track) => track.id))
  },

  pause: () => {
    // 恢复位置尚未应用（startAt 待 loadedmetadata 落地）时，audio.currentTime 还是 0，
    // 不能用它覆盖 store 里保存的位置——与 timeupdate 的 startAt 守卫同语义
    const pendingRestore = (loadSession?.startAt ?? 0) > 0
    cancelLoadSession()
    audioEl?.pause()
    // 暂停前把节流窗口内未进 store 的真实位置补齐，避免恢复点回退最多 1 秒
    if (audioEl && !pendingRestore) set({ position: audioEl.currentTime })
    resetPositionThrottle()
    set({ playing: false, buffering: false })
    setMediaPlaybackState(false)
    publishPlaybackPlaying(false)
    // 暂停是关键状态：立即把最终位置同步给原生并落小键（主包 persist 仍整包兜底）
    publishPlaybackPosition(false, get().position, get().duration, true)
    writePlaybackSession()
    syncBackgroundMode(false)
    get().persist()
  },

  closePlayer: () => {
    stopAudio()
    resetPositionThrottle()
    set({
      currentId: null,
      playing: false,
      buffering: false,
      position: 0,
      duration: 0,
      error: ''
    })
    // 与主包 persist 同步清掉位置小键，避免关闭后小键带着旧进度/旧曲目复活
    writePlaybackSession()
    get().persist()
  },

  resume: () => {
    const state = get()
    const track = state.currentId
      ? state.tracks.find((item) => item.id === state.currentId)
      : undefined
    if (!track) {
      state.toggle()
      return
    }
    set({ error: '', buffering: true })
    void loadAndPlay(track, track.radio ? 0 : state.position, true)
  },

  next: (auto = false) => {
    const state = get()
    const id = nextTrackId(state.queue, state.currentId, {
      shuffle: state.shuffle,
      repeat: state.repeat,
      auto
    })
    if (!id) {
      if (auto) {
        state.pause()
        set({ position: state.duration })
      }
      return
    }
    if (id === state.currentId) {
      state.seek(0)
      state.resume()
      return
    }
    state.playTrack(id)
  },

  prev: () => {
    const state = get()
    if (audioEl && audioEl.currentTime > 3) {
      state.seek(0)
      return
    }
    const id = prevTrackId(state.queue, state.currentId)
    if (id) state.playTrack(id)
  },

  seek: (seconds) => {
    if (!audioEl || !Number.isFinite(seconds)) return
    const target = Math.max(0, seconds)
    try {
      audioEl.currentTime = target
      set({ position: target })
      // seek 是关键跳转：绕过节流立即同步原生并重置窗口（不写盘，5 秒小键/暂停/主包兜底）
      resetPositionThrottle()
      publishPlaybackPosition(get().playing, target, get().duration, true)
    } catch {
      /* 直播流或尚未加载时忽略 */
    }
  },

  setVolume: (volume) => {
    const value = clamp(volume, 0, 1)
    if (audioEl) {
      audioEl.volume = value
      audioEl.muted = false
    }
    set({ volume: value, muted: false })
    get().persist()
  },

  toggleMute: () => {
    const muted = !get().muted
    if (audioEl) audioEl.muted = muted
    set({ muted })
    get().persist()
  },

  setRate: (rate) => {
    const value = clamp(rate, 0.5, 2)
    if (audioEl) audioEl.playbackRate = value
    set({ rate: value })
    get().persist()
  },

  cycleRepeat: () => {
    const current = get().repeat
    const next: RepeatMode = current === 'off' ? 'all' : current === 'all' ? 'one' : 'off'
    set({ repeat: next })
    get().persist()
  },

  toggleShuffle: () => {
    set((state) => ({ shuffle: !state.shuffle }))
    get().persist()
  },

  playNext: (trackId) => {
    if (!get().tracks.some((track) => track.id === trackId)) return
    set((state) => ({ queue: insertNext(state.queue, state.currentId, trackId) }))
    get().persist()
  },

  removeFromQueue: (trackId) => {
    set((state) => ({ queue: state.queue.filter((id) => id !== trackId) }))
    get().persist()
  },

  clearQueue: () => {
    const currentId = get().currentId
    set({ queue: currentId ? [currentId] : [] })
    get().persist()
  }
}))

// ==================== 音频引擎 ====================

interface LoadSession {
  token: number
  trackId: string
  controller: AbortController
  startAt: number
  cleanupAudio?: () => void
}

let audioEl: HTMLAudioElement | null = null
let loadToken = 0
let loadSession: LoadSession | null = null
let loadedTrackId: string | null = null
let loadedSrc: string | null = null
let lastPositionPersist = 0

/** 暂停、关闭和切歌共用同一失效边界，包括已排队的事件和 play() rejection。 */
function cancelLoadSession(): void {
  loadToken += 1
  const previous = loadSession
  loadSession = null
  previous?.cleanupAudio?.()
  previous?.controller.abort()
}

function isCurrentSession(session: LoadSession): boolean {
  return (
    loadSession === session &&
    session.token === loadToken &&
    !session.controller.signal.aborted &&
    useMusicStore.getState().currentId === session.trackId
  )
}

function isCurrentAudio(session: LoadSession, audio: HTMLAudioElement): boolean {
  return (
    isCurrentSession(session) &&
    audioEl === audio &&
    loadedTrackId === session.trackId &&
    loadedSrc !== null &&
    audio.getAttribute('src') === loadedSrc
  )
}

/** 前台服务是否已拉起，避免每次 timeupdate 都重复 publish 元数据 */
let nativePlaybackStarted = false

/**
 * 安卓端：播放中保持 WebView 运行，切到后台不中断音乐。
 * 前台服务活跃期间即使暂停也保持 WebView 运行——否则后台 JS 事件被冻结，
 * 通知栏/锁屏发来的播放命令无法送达，音乐无法从通知恢复。
 */
function syncBackgroundMode(active: boolean): void {
  const keep = active || (isAndroid && nativePlaybackStarted)
  try {
    window.libretv.music?.setBackground?.(keep)
  } catch {
    /* 旧版本原生壳没有该能力时忽略 */
  }
}

// ==================== 后台播放前台服务（安卓）====================

/** 取当前曲目封面（远程地址或 IndexedDB 缓存的 objectURL），仅 http(s) 能用于通知大图 */
function playbackCoverOf(track: MusicTrack | undefined): string | undefined {
  if (!track) return undefined
  const cover = track.cover ?? cachedAssetUrl(track.coverKey)
  return cover && cover.startsWith('http') ? cover : undefined
}

/** 把当前曲目 + 播放状态打包，供前台服务显示通知/锁屏 */
function playbackInfo(track: MusicTrack | undefined, playing: boolean) {
  const state = useMusicStore.getState()
  return {
    title: track?.title || 'LibreTV Music',
    artist: track?.artist || '未知艺术家',
    artwork: playbackCoverOf(track),
    duration: Number.isFinite(state.duration) ? state.duration : track?.duration || 0,
    position: Number.isFinite(state.position) ? state.position : 0,
    playing
  }
}

/** 曲目/元信息变化：拉起或更新前台服务的完整元信息 */
function publishPlaybackMetadata(track: MusicTrack | undefined, playing: boolean): void {
  if (!isAndroid) return
  try {
    const music = window.libretv.music
    if (!music?.playbackStart) return
    const info = playbackInfo(track, playing)
    if (!nativePlaybackStarted) {
      nativePlaybackStarted = true
      void music.playbackStart(info).catch(() => undefined)
    } else {
      void music.playbackState?.({ type: 'metadata', ...info }).catch(() => undefined)
    }
  } catch {
    /* 旧版本原生壳没有该能力时忽略 */
  }
}

/** 仅播放/暂停切换 */
function publishPlaybackPlaying(playing: boolean): void {
  if (!isAndroid || !nativePlaybackStarted) return
  try {
    void window.libretv.music?.playbackState?.({ type: 'playing', playing }).catch(() => undefined)
  } catch {
    /* ignore */
  }
}

/** timeupdate 节流窗口：store 与原生上报最多 1 次/秒（原生约 4Hz → 1Hz） */
const TIMEUPDATE_THROTTLE_MS = 1000
let lastStorePositionAt = 0
let lastNativePositionAt = 0
let lastNativePlaying: boolean | null = null

/** 切歌/暂停恢复直通：重置所有节流时间戳，使下一拍立即上报 */
function resetPositionThrottle(): void {
  lastStorePositionAt = 0
  lastNativePositionAt = 0
  lastPositionPersist = 0
}

/** 位置小键写入：仅会话字段，不触发主包全量序列化（缺导出/配额异常时静默跳过，主包 persist 兜底） */
function writePlaybackSession(): void {
  try {
    const state = useMusicStore.getState()
    savePlaybackSession({
      currentId: state.currentId,
      queue: state.queue,
      position: state.position,
      updatedAt: Date.now()
    })
  } catch {
    /* 无小键导出（旧构建/测试 mock）或写盘失败时忽略：主包 session 仍为有效兜底 */
  }
}

/** 每秒进度（不重建通知）；playing 变化直通，不受 1Hz 节流限制 */
function publishPlaybackPosition(
  playing: boolean,
  position?: number,
  duration?: number,
  force = false
): void {
  if (!isAndroid || !nativePlaybackStarted) return
  const now = Date.now()
  if (!force && playing === lastNativePlaying && now - lastNativePositionAt < TIMEUPDATE_THROTTLE_MS) {
    return
  }
  lastNativePositionAt = now
  lastNativePlaying = playing
  try {
    const state = useMusicStore.getState()
    const resolvedPosition = Number.isFinite(position) ? (position as number) : state.position
    const resolvedDuration = Number.isFinite(duration) ? (duration as number) : state.duration
    void window.libretv.music?.playbackState
      ?.({
        type: 'position',
        position: Number.isFinite(resolvedPosition) ? resolvedPosition : 0,
        duration: Number.isFinite(resolvedDuration) ? resolvedDuration : 0,
        playing
      })
      .catch(() => undefined)
  } catch {
    /* ignore */
  }
}

/** 关闭播放条：停止前台服务、撤掉通知 */
function stopNativePlayback(): void {
  if (!isAndroid || !nativePlaybackStarted) return
  nativePlaybackStarted = false
  try {
    void window.libretv.music?.playbackStop?.().catch(() => undefined)
  } catch {
    /* ignore */
  }
}

/** 注册原生命令分发：通知/锁屏/蓝牙按键 → 音乐 store 动作（仅安卓） */
function installNativePlaybackCommands(): void {
  if (!isAndroid) return
  try {
    ;(window as unknown as {
      __nativePlaybackCmd?: (command: string, positionMs?: number) => void
    }).__nativePlaybackCmd = (command: string, positionMs?: number): void => {
      const state = useMusicStore.getState()
      switch (command) {
        case 'play':
          state.resume()
          break
        case 'pause':
          state.pause()
          break
        case 'toggle':
          state.toggle()
          break
        case 'next':
          state.next()
          break
        case 'previous':
          state.prev()
          break
        case 'seek':
          if (typeof positionMs === 'number') state.seek(positionMs / 1000)
          break
        case 'stop':
          state.closePlayer()
          break
      }
    }
  } catch {
    /* ignore */
  }
}

installNativePlaybackCommands()

function ensureAudio(): HTMLAudioElement {
  if (audioEl) return audioEl
  const audio = new Audio()
  audio.preload = 'metadata'
  audio.volume = useMusicStore.getState().volume
  audioEl = audio

  const mediaSession = (navigator as unknown as { mediaSession?: MediaSessionLike }).mediaSession
  if (mediaSession) {
    try {
      mediaSession.setActionHandler('play', () => useMusicStore.getState().resume())
      mediaSession.setActionHandler('pause', () => useMusicStore.getState().pause())
      mediaSession.setActionHandler('previoustrack', () => useMusicStore.getState().prev())
      mediaSession.setActionHandler('nexttrack', () => useMusicStore.getState().next())
      mediaSession.setActionHandler('seekbackward', () =>
        useMusicStore.getState().seek(Math.max(0, useMusicStore.getState().position - 10))
      )
      mediaSession.setActionHandler('seekforward', () =>
        useMusicStore.getState().seek(useMusicStore.getState().position + 10)
      )
      mediaSession.setActionHandler('seekto', (details?: unknown) => {
        const seekTime = (details as { seekTime?: unknown } | undefined)?.seekTime
        if (typeof seekTime === 'number') useMusicStore.getState().seek(seekTime)
      })
    } catch {
      /* 部分 WebView 不支持全部 action */
    }
  }

  return audio
}

interface MediaSessionLike {
  metadata: unknown
  playbackState: 'none' | 'paused' | 'playing'
  setActionHandler: (action: string, handler: ((details?: unknown) => void) | null) => void
  setPositionState?: (state?: {
    duration?: number
    playbackRate?: number
    position?: number
  }) => void
}

function setMediaPlaybackState(playing: boolean): void {
  const mediaSession = (navigator as unknown as { mediaSession?: MediaSessionLike }).mediaSession
  if (!mediaSession) return
  try {
    mediaSession.playbackState = playing ? 'playing' : 'paused'
  } catch {
    /* ignore */
  }
}

function updateMediaSession(track: MusicTrack, playing: boolean): void {
  const mediaSession = (navigator as unknown as { mediaSession?: MediaSessionLike }).mediaSession
  if (!mediaSession) return
  try {
    const cover = track.cover ?? cachedAssetUrl(track.coverKey)
    const Metadata = (window as unknown as { MediaMetadata?: typeof MediaMetadata }).MediaMetadata
    if (Metadata) {
      mediaSession.metadata = new Metadata({
        title: track.title,
        artist: track.artist,
        album: track.album ?? (track.radio ? 'LIVE RADIO' : 'LibreTV Music'),
        artwork: cover
          ? [{ src: cover, sizes: '512x512', type: cover.startsWith('data:image/png') ? 'image/png' : 'image/jpeg' }]
          : []
      })
    }
    mediaSession.playbackState = playing ? 'playing' : 'paused'
  } catch {
    /* ignore */
  }
}

/** 每次绑定都捕获 session；移除监听之外，已排队的旧回调也必须校验身份。 */
function bindAudioSession(audio: HTMLAudioElement, session: LoadSession): () => void {
  const listeners: Array<[string, () => void]> = []
  const on = (type: string, handler: () => void): (() => void) => {
    const listener = (): void => {
      if (isCurrentAudio(session, audio) && (!audio.currentSrc || audio.currentSrc === audio.src)) {
        handler()
      }
    }
    listeners.push([type, listener])
    audio.addEventListener(type, listener)
    return listener
  }
  session.cleanupAudio = () => {
    for (const [type, listener] of listeners) audio.removeEventListener(type, listener)
  }

  on('timeupdate', () => {
    // 恢复位置尚未应用时，不用加载初期的 0 覆盖持久化的位置。
    if (session.startAt > 0) return
    const state = useMusicStore.getState()
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration
    const now = Date.now()
    // store 更新降频至 1Hz：进度条/歌词以 1Hz 跳动换取整树渲染收敛；
    // duration 变化（元数据刚就绪）不节流，避免进度条先按旧时长算错。
    const durationChanged = duration !== state.duration
    if (durationChanged || now - lastStorePositionAt >= TIMEUPDATE_THROTTLE_MS) {
      lastStorePositionAt = now
      useMusicStore.setState({ position: audio.currentTime, duration })
      publishPlaybackPosition(!audio.paused)
    }
    // 位置每 5 秒只写会话小键，不再全量序列化含歌词的曲库主包
    if (now - lastPositionPersist > 5000) {
      lastPositionPersist = now
      writePlaybackSession()
    }
  })

  const metadataReady = on('loadedmetadata', () => {
    audio.removeEventListener('loadedmetadata', metadataReady)
    if (session.startAt > 0) {
      try {
        audio.currentTime = session.startAt
      } catch {
        /* 直播流或 WebView 尚不可 seek 时忽略 */
      }
      session.startAt = 0
    }
    const state = useMusicStore.getState()
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration
    let track = state.tracks.find((item) => item.id === session.trackId)
    useMusicStore.setState({ duration })
    // 网易云公共接口的 VIP 曲目只给 30~45 秒试听：播放时按真实时长补标。
    const isPreview = Boolean(track && track.provider === 'netease' && duration > 0 && duration < 65)
    if (track && duration > 0 && (Math.abs(track.duration - duration) > 1 || (isPreview && !track.preview))) {
      track = { ...track, duration, preview: track.preview || isPreview }
      const updated = track
      useMusicStore.setState((current) => ({
        tracks: current.tracks.map((item) => item.id === updated.id ? updated : item)
      }))
      useMusicStore.getState().persist()
    }
    if (!isCurrentAudio(session, audio)) return
    if (track) updateMediaSession(track, !audio.paused)
    publishPlaybackMetadata(track, !audio.paused)
  })

  const playing = (): void => {
    if (audio.paused) return
    useMusicStore.setState({ playing: true, buffering: false, error: '' })
    setMediaPlaybackState(true)
    syncBackgroundMode(true)
    publishPlaybackPlaying(true)
  }
  on('play', playing)
  on('playing', playing)
  on('pause', () => {
    if (!audio.paused) return
    useMusicStore.setState({ playing: false })
    setMediaPlaybackState(false)
    syncBackgroundMode(false)
    publishPlaybackPlaying(false)
  })
  const waiting = (): void => {
    if (!audio.paused) useMusicStore.setState({ buffering: true })
  }
  on('waiting', waiting)
  on('stalled', waiting)
  on('canplay', () => useMusicStore.setState({ buffering: false }))
  on('ended', () => useMusicStore.getState().next(true))
  on('error', () => {
    const track = useMusicStore.getState().tracks.find((item) => item.id === session.trackId)
    cancelLoadSession()
    loadedTrackId = null
    loadedSrc = null
    audio.pause()
    useMusicStore.setState({
      playing: false,
      buffering: false,
      error:
        track?.provider === 'netease'
          ? '网易云音频被当前网络拦截（搜索可用、CDN 不可达）。请切换网络或关闭代理后重试。'
          : track?.radio
            ? '电台连接中断，请稍后重试'
            : '音频加载失败，请检查地址或网络'
    })
    setMediaPlaybackState(false)
    publishPlaybackPlaying(false)
    syncBackgroundMode(false)
  })
  return metadataReady
}

async function loadAndPlay(track: MusicTrack, startAt: number, reuseLoaded = false): Promise<void> {
  // src 存在不代表属于当前曲目：解析 B 时，audio 可能仍保留 A 的地址。
  const reuse = Boolean(
    reuseLoaded && audioEl && loadedTrackId === track.id && loadedSrc &&
    audioEl.getAttribute('src') === loadedSrc
  )
  cancelLoadSession()
  audioEl?.pause()
  setMediaPlaybackState(false)
  publishPlaybackPlaying(false)
  syncBackgroundMode(false)
  const session: LoadSession = {
    token: loadToken,
    trackId: track.id,
    controller: new AbortController(),
    startAt: track.radio ? 0 : startAt
  }
  loadSession = session
  let startingPlayback = false

  try {
    let playable = track
    // 强制懒解析的商业源不使用上次会话持久化的旧 CDN URL（直链有有效期），统一在下方重新解析
    const mustReResolve = Boolean(
      !reuse &&
      track.source !== 'local' &&
      track.provider &&
      track.provider !== 'netease' &&
      track.provider !== 'archive' &&
      track.provider !== 'flac' &&
      isLazyResolveProvider(track.provider)
    )
    let src = reuse
      ? loadedSrc
      : track.source === 'local' && track.blobKey
        ? await assetUrl(track.blobKey)
        : mustReResolve
          ? ''
          : track.url ?? ''
    if (!isCurrentSession(session)) return

    if (!src && track.provider === 'archive') {
      const resolved = await resolveArchiveTrack(track, { signal: session.controller.signal })
      if (!isCurrentSession(session)) return
      if (!resolved) throw new Error('该档案条目没有可播放的音频文件')
      playable = {
        ...track,
        url: resolved.url,
        duration: resolved.duration > 0 ? resolved.duration : track.duration,
        title: resolved.title || track.title,
        album: resolved.title ? track.title : track.album
      }
      src = resolved.url
    }

    if (!src && track.provider === 'flac') {
      const resolved = await resolveFlacTrack(track, { signal: session.controller.signal })
      if (!isCurrentSession(session)) return
      if (!resolved) throw new Error('解析音频播放地址失败，请稍后重试')
      playable = {
        ...track,
        url: resolved.url,
        duration: resolved.duration > 0 ? resolved.duration : track.duration
      }
      src = resolved.url
    }

    if (!src && track.provider && isLazyResolveProvider(track.provider)) {
      const resolved = await resolveMusicSource(track, {
        signal: session.controller.signal,
        preferLossless: true
      })
      if (!isCurrentSession(session)) return
      if (resolved?.url) {
        playable = {
          ...track,
          url: resolved.url,
          quality: resolved.quality || track.quality,
          duration: resolved.duration && resolved.duration > 0 ? resolved.duration : track.duration,
          cover: resolved.cover || track.cover
        }
        src = resolved.url
      }
    }

    if (!src) {
      throw new Error(track.source === 'local' ? '本地音频已丢失，请重新导入' : '音频地址为空')
    }
    if (!isCurrentSession(session)) return
    if (playable !== track) {
      useMusicStore.setState((state) => ({
        tracks: state.tracks.map((item) => item.id === track.id ? playable : item),
        duration: playable.duration
      }))
    }
    if (!isCurrentSession(session)) return

    const audio = ensureAudio()
    const state = useMusicStore.getState()
    loadedTrackId = track.id
    loadedSrc = src
    if (!reuse) audio.src = src
    audio.volume = state.volume
    audio.muted = state.muted
    audio.playbackRate = state.rate
    // 新曲/恢复播放的第一拍必须立即进 store 并上报原生，不吃上一首的节流窗口
    resetPositionThrottle()
    const metadataReady = bindAudioSession(audio, session)
    if (!reuse) audio.load()
    else if (audio.readyState >= 1) metadataReady()
    if (!isCurrentAudio(session, audio)) return

    const isMusicSourceProvider = Boolean(
      track.provider &&
      isLazyResolveProvider(track.provider) &&
      track.provider !== 'netease' &&
      track.provider !== 'flac'
    )
    const lyrics = !track.lyrics
      ? track.provider === 'netease' && track.providerId
        ? fetchNeteaseLyric(track.providerId, { signal: session.controller.signal })
        : track.provider === 'flac' && track.providerId
          ? fetchFlacLyric(track.providerId, track.flacMeta?.time, track.flacMeta?.sign, {
              signal: session.controller.signal
            })
          : isMusicSourceProvider
            ? fetchMusicSourceLyric(track, { signal: session.controller.signal })
            : undefined
      : undefined
    void lyrics?.then((lrc) => {
      if (!lrc || !isCurrentSession(session)) return
      useMusicStore.setState((current) => ({
        tracks: current.tracks.map((item) => item.id === track.id ? { ...item, lyrics: lrc } : item)
      }))
    }).catch(() => undefined)

    updateMediaSession(playable, true)
    publishPlaybackMetadata(playable, true)
    startingPlayback = true
    await audio.play()
  } catch (error) {
    // 包括 A→B→A 的旧 A rejection，不能仅比较 currentId。
    if (!isCurrentSession(session)) return
    cancelLoadSession()
    audioEl?.pause()
    const message = errorText(error)
    useMusicStore.setState({
      playing: false,
      buffering: false,
      error: startingPlayback
        ? /notallowed|gesture/i.test(message) ? '点击播放按钮开始收听' : '无法开始播放，请重试'
        : message
    })
    setMediaPlaybackState(false)
    publishPlaybackPlaying(false)
    syncBackgroundMode(false)
  }
}

function stopAudio(): void {
  cancelLoadSession()
  loadedTrackId = null
  loadedSrc = null
  setMediaPlaybackState(false)
  stopNativePlayback()
  syncBackgroundMode(false)
  if (!audioEl) return
  try {
    audioEl.pause()
    audioEl.removeAttribute('src')
    audioEl.load()
  } catch {
    /* 某些 WebView 上 load() 可能抛错，忽略即可 */
  }
}

function recordPlay(trackId: string): void {
  useMusicStore.setState((state) => {
    const existing = state.recents.find((recent) => recent.trackId === trackId)
    const next: MusicRecent = {
      trackId,
      playedAt: Date.now(),
      count: (existing?.count ?? 0) + 1
    }
    return {
      recents: [next, ...state.recents.filter((recent) => recent.trackId !== trackId)].slice(0, 50)
    }
  })
  useMusicStore.getState().persist()
}

// ==================== 派生工具 ====================

export function trackById(tracks: MusicTrack[], id: string | null): MusicTrack | undefined {
  if (!id) return undefined
  return tracks.find((track) => track.id === id)
}

export function trackGradient(track: MusicTrack | undefined): number {
  if (!track) return 0
  return typeof track.gradient === 'number' ? track.gradient : hashString(track.id) % 12
}
