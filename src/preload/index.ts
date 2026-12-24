import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type { SearchPageRequest, SearchPageResponse, SearchProgress } from '@shared/search'
import type { UpdateStatus } from '@shared/updates'
import type { NativePlayParams, ResolvePlayParams, RouteDiscoveryResult, SourceConfig, StealthEnterPayload, StealthHotkeyStatus, VideoCacheStatus } from '@shared/types'
import type { MusicBridgeProbeRequest, MusicBridgeProbeResponse, MusicBridgeRequest, MusicBridgeTextResponse } from '@shared/musicBridge'

const api = {
  sources: {
    list: () => ipcRenderer.invoke(IPC.sourcesList),
    add: (payload: {
      name: string
      api: string
      provider?: SourceConfig['provider']
      referer?: string
      userAgent?: string
      allowLocalNetwork?: boolean
    }) => ipcRenderer.invoke(IPC.sourcesAdd, payload),
    update: (patch: object) => ipcRenderer.invoke(IPC.sourcesUpdate, patch),
    remove: (id: string) => ipcRenderer.invoke(IPC.sourcesRemove, id),
    test: (id: string) => ipcRenderer.invoke(IPC.sourcesTest, id),
    reorder: (ids: string[]) => ipcRenderer.invoke(IPC.sourcesReorder, ids),
    discover: (id: string): Promise<RouteDiscoveryResult> => ipcRenderer.invoke(IPC.sourcesDiscover, id),
    selectRoute: (id: string, routeId: string): Promise<SourceConfig> => ipcRenderer.invoke(IPC.sourcesSelectRoute, { id, routeId })
  },
  vod: {
    search: (keyword: string) => ipcRenderer.invoke(IPC.search, keyword),
    searchPage: (payload: SearchPageRequest): Promise<SearchPageResponse> =>
      ipcRenderer.invoke(IPC.searchPage, payload),
    cancelSearch: (requestId: string): Promise<unknown> => ipcRenderer.invoke(IPC.searchCancel, requestId),
    onSearchProgress: (callback: (progress: SearchProgress) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, progress: SearchProgress): void => callback(progress)
      ipcRenderer.on(IPC.searchProgress, listener)
      return () => ipcRenderer.removeListener(IPC.searchProgress, listener)
    },
    home: (force = false) => ipcRenderer.invoke(IPC.home, { force }),
    browse: (payload: {
      category: 'latest' | 'movie' | 'tv' | 'variety' | 'anime' | 'doc'
      page?: number
      year?: string
      area?: string
      lang?: string
      sort?: 'new' | 'hot' | 'score'
    }) => ipcRenderer.invoke(IPC.browse, payload),
    detail: (payload: { sourceId: string; vodId: string | number; fresh?: boolean }) =>
      ipcRenderer.invoke(IPC.detail, payload),
    resolvePlay: (payload: ResolvePlayParams) => ipcRenderer.invoke(IPC.resolvePlay, payload),
    /** 拖动进度条时提前预热目标分片（不阻塞 UI，失败无副作用） */
    warmSeek: (payload: { mediaUrl: string; position: number }) =>
      ipcRenderer.invoke(IPC.seekWarm, payload) as Promise<boolean>,
    /** 起播前预热：URL 必须是主进程刚签发的代理地址，失败无副作用 */
    prewarmPlayback: (payload: { url: string; position: number }) =>
      ipcRenderer.invoke(IPC.prewarm, payload) as Promise<boolean>,
    cacheStart: (payload: { url: string; position: number }): Promise<string | null> =>
      ipcRenderer.invoke(IPC.playbackCacheStart, payload),
    cacheUpdate: (payload: { sessionId: string; position: number; paused?: boolean }): Promise<VideoCacheStatus | null> =>
      ipcRenderer.invoke(IPC.playbackCacheUpdate, payload),
    cacheStop: (payload: { sessionId: string }): Promise<boolean> =>
      ipcRenderer.invoke(IPC.playbackCacheStop, payload)
  },
  favorites: {
    list: () => ipcRenderer.invoke(IPC.favoritesList),
    toggle: (payload: object) => ipcRenderer.invoke(IPC.favoritesToggle, payload)
  },
  history: {
    list: () => ipcRenderer.invoke(IPC.historyList),
    get: (key: string) => ipcRenderer.invoke(IPC.historyGet, key),
    upsert: (item: object) => ipcRenderer.invoke(IPC.historyUpsert, item),
    remove: (key: string) => ipcRenderer.invoke(IPC.historyRemove, key),
    clear: () => ipcRenderer.invoke(IPC.historyClear)
  },
  live: {
    sourcesList: () => ipcRenderer.invoke(IPC.liveSourcesList),
    sourcesAdd: (payload: { name: string; url: string; allowLocalNetwork?: boolean }) =>
      ipcRenderer.invoke(IPC.liveSourcesAdd, payload),
    sourcesUpdate: (patch: object) => ipcRenderer.invoke(IPC.liveSourcesUpdate, patch),
    sourcesRemove: (id: string) => ipcRenderer.invoke(IPC.liveSourcesRemove, id),
    channels: (forceRefresh = false) => ipcRenderer.invoke(IPC.liveChannels, forceRefresh),
    favoritesList: () => ipcRenderer.invoke(IPC.liveFavoritesList),
    favoritesToggle: (payload: object) => ipcRenderer.invoke(IPC.liveFavoritesToggle, payload),
    channelAdd: (channel: object) => ipcRenderer.invoke(IPC.liveChannelAdd, channel)
  },
  subscription: {
    import: (payload: { text?: string; url?: string }) =>
      ipcRenderer.invoke(IPC.importSubscription, payload)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (patch: object) => ipcRenderer.invoke(IPC.settingsUpdate, patch)
  },
  system: {
    proxyInfo: () => ipcRenderer.invoke(IPC.proxyInfo),
    /** React 首帧提交后通知主进程撤掉 splash */
    appReady: (): void => ipcRenderer.send(IPC.appReady),
    version: () => ipcRenderer.invoke(IPC.appVersion),
    cacheStats: () => ipcRenderer.invoke(IPC.cacheStats),
    cacheClear: () => ipcRenderer.invoke(IPC.cacheClear),
    clearData: (payload: {
      history?: boolean
      favorites?: boolean
      liveFavorites?: boolean
      liveCache?: boolean
    }) => ipcRenderer.invoke(IPC.dataClear, payload),
    openExternal: (url: string) => ipcRenderer.invoke('system:openExternal', url)
  },
  updates: {
    status: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.updateStatus),
    check: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.updateCheck),
    download: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.updateDownload),
    cancel: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.updateCancel),
    install: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.updateInstall)
  },
  /** 音乐播放器（安卓端用于后台保活；桌面端 no-op） */
  music: {
    setBackground: (_active: boolean): void => undefined,
    /** 后台播放前台服务（仅安卓实现；桌面端 no-op，返回 resolved Promise 与安卓桥对齐） */
    playbackStart: (_info: {
      title: string
      artist: string
      artwork?: string
      duration?: number
      position?: number
      playing: boolean
    }): Promise<void> => Promise.resolve(),
    /** 后台播放状态/进度上报（仅安卓实现；桌面端 no-op） */
    playbackState: (_payload: {
      type: 'metadata' | 'playing' | 'position'
      title?: string
      artist?: string
      artwork?: string
      duration?: number
      position?: number
      playing?: boolean
    }): Promise<void> => Promise.resolve(),
    /** 停止后台播放前台服务（仅安卓实现；桌面端 no-op） */
    playbackStop: (): Promise<void> => Promise.resolve(),
    /** 读取自定义音源清单（JSON / M3U / RSS），主进程无 CORS 限制 */
    fetchText: (url: string): Promise<string> => ipcRenderer.invoke(IPC.musicFetch, url),
    /** 发送表单请求，主进程无 CORS 与安全限制 */
    postForm: (url: string, form: Record<string, string | number | undefined>): Promise<string> =>
      ipcRenderer.invoke(IPC.musicPost, { url, form }),
    /** 多音源受控请求（自定义 Referer/Origin/UA/表单，原生层校验公网与安全限制） */
    request: (payload: MusicBridgeRequest): Promise<MusicBridgeTextResponse> =>
      ipcRenderer.invoke(IPC.musicRequest, payload),
    /** 只取音频前 2KB 做文件头与体积预检（识别假音频/HTML 错误页） */
    probeAudio: (payload: MusicBridgeProbeRequest): Promise<MusicBridgeProbeResponse> =>
      ipcRenderer.invoke(IPC.musicProbeAudio, payload),
    /** 下载在线音频字节（主进程拉流，绕过 CORS） */
    fetchAudio: (payload: { url: string; fileName?: string; headers?: Record<string, string> }): Promise<{
      token: string
      /** 桌面端用 base64 传输，避免 TypedArray 跨 contextBridge 的兼容问题 */
      data?: string
      /** 安卓端直接返回字节 */
      bytes?: Uint8Array
      size: number
      contentType?: string
      fileName: string
    }> => ipcRenderer.invoke(IPC.musicFetchAudio, payload),
    /** 把已下载的音频另存为系统文件 */
    saveAudio: (payload: { token: string; fileName: string }): Promise<{ path: string }> =>
      ipcRenderer.invoke(IPC.musicSaveAudio, payload),
    releaseAudio: (token: string): Promise<void> =>
      ipcRenderer.invoke(IPC.musicReleaseAudio, token)
  },
  /** 原生播放器（仅安卓实现；桌面端播放器内嵌在页面中） */
  player: {
    play: (_params: NativePlayParams): Promise<unknown> => Promise.reject(new Error('桌面端不支持原生播放器'))
  },
  window: {
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    maximize: () => ipcRenderer.invoke(IPC.windowMaximize),
    close: () => ipcRenderer.invoke(IPC.windowClose),
    isMaximized: () => ipcRenderer.invoke(IPC.windowIsMaximized),
    /** 监听系统级最大化状态变化，返回取消订阅函数 */
    onMaximizedChange: (callback: (maximized: boolean) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, value: boolean): void => callback(value)
      ipcRenderer.on(IPC.windowMaximizedChanged, listener)
      return () => ipcRenderer.removeListener(IPC.windowMaximizedChanged, listener)
    }
  },
  /** 摸鱼 / 隐私应急（仅桌面端实现） */
  stealth: {
    get: () => ipcRenderer.invoke(IPC.stealthGet),
    enter: () => ipcRenderer.invoke(IPC.stealthEnter),
    hide: () => ipcRenderer.invoke(IPC.stealthHide),
    exit: () => ipcRenderer.invoke(IPC.stealthExit),
    /** 录制快捷键期间临时挂起全局快捷键 */
    setRecording: (recording: boolean) => ipcRenderer.invoke(IPC.stealthRecording, recording),
    onEntered: (callback: (payload: StealthEnterPayload) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: StealthEnterPayload): void =>
        callback(payload)
      ipcRenderer.on(IPC.stealthEntered, listener)
      return () => ipcRenderer.removeListener(IPC.stealthEntered, listener)
    },
    onExited: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on(IPC.stealthExited, listener)
      return () => ipcRenderer.removeListener(IPC.stealthExited, listener)
    },
    onAutoPause: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on(IPC.stealthAutoPause, listener)
      return () => ipcRenderer.removeListener(IPC.stealthAutoPause, listener)
    },
    onShortcutStatus: (callback: (status: StealthHotkeyStatus) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: StealthHotkeyStatus): void =>
        callback(status)
      ipcRenderer.on(IPC.stealthShortcutStatus, listener)
      return () => ipcRenderer.removeListener(IPC.stealthShortcutStatus, listener)
    }
  }
}

contextBridge.exposeInMainWorld('libretv', api)

export type LibretvApi = typeof api
