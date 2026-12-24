/** IPC 通道名与参数负载类型（主进程/预加载/渲染进程共用） */

export const IPC = {
  // 源管理
  sourcesList: 'sources:list',
  sourcesAdd: 'sources:add',
  sourcesUpdate: 'sources:update',
  sourcesRemove: 'sources:remove',
  sourcesTest: 'sources:test',
  sourcesReorder: 'sources:reorder',
  sourcesDiscover: 'sources:discover',
  sourcesSelectRoute: 'sources:select-route',

  // 搜索/详情/发现
  search: 'vod:search',
  searchPage: 'vod:search-page',
  searchProgress: 'vod:search-progress',
  searchCancel: 'vod:search-cancel',
  detail: 'vod:detail',
  home: 'vod:home',
  browse: 'vod:browse',

  // 播放
  resolvePlay: 'play:resolve',
  /** 拖动进度条预热：按秒定位目标分片，提前拉取以缩短松手后的起播等待 */
  seekWarm: 'play:seek-warm',
  /** 起播前预热：拉取播放列表并预取起播位置附近的分片（只接受本代理签发的 URL） */
  prewarm: 'play:prewarm',
  playbackCacheStart: 'play:cache-start',
  playbackCacheUpdate: 'play:cache-update',
  playbackCacheStop: 'play:cache-stop',

  // 收藏 / 历史
  favoritesList: 'favorites:list',
  favoritesToggle: 'favorites:toggle',
  historyList: 'history:list',
  historyGet: 'history:get',
  historyUpsert: 'history:upsert',
  historyRemove: 'history:remove',
  historyClear: 'history:clear',

  // 直播
  liveSourcesList: 'live:sources:list',
  liveSourcesAdd: 'live:sources:add',
  liveSourcesUpdate: 'live:sources:update',
  liveSourcesRemove: 'live:sources:remove',
  liveChannels: 'live:channels',
  liveFavoritesList: 'live:favorites:list',
  liveFavoritesToggle: 'live:favorites:toggle',
  liveChannelAdd: 'live:channel:add',

  // 订阅导入
  importSubscription: 'subscription:import',

  // 音乐自定义音源（主进程读取，绕过渲染层 CORS）
  musicFetch: 'music:fetch-text',
  musicPost: 'music:post-form',
  musicRequest: 'music:request',
  musicProbeAudio: 'music:probe-audio',
  // 在线音乐下载（主进程拉流，绕过音频 CDN 的 CORS 限制）
  musicFetchAudio: 'music:fetch-audio',
  musicSaveAudio: 'music:save-audio',
  musicReleaseAudio: 'music:release-audio',

  // 设置 / 系统
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  proxyInfo: 'system:proxy-info',
  appVersion: 'system:version',
  updateStatus: 'updates:status',
  updateCheck: 'updates:check',
  updateDownload: 'updates:download',
  updateCancel: 'updates:cancel',
  updateInstall: 'updates:install',
  cacheStats: 'system:cache-stats',
  cacheClear: 'system:cache-clear',
  dataClear: 'system:data-clear',
  appReady: 'app:ready',
  windowMinimize: 'window:minimize',
  windowMaximize: 'window:maximize',
  windowClose: 'window:close',
  windowIsMaximized: 'window:is-maximized',
  windowMaximizedChanged: 'window:maximized-changed',

  // 摸鱼 / 隐私应急
  stealthGet: 'stealth:get',
  stealthEnter: 'stealth:enter',
  stealthHide: 'stealth:hide',
  stealthExit: 'stealth:exit',
  stealthRecording: 'stealth:recording',
  stealthEntered: 'stealth:entered',
  stealthExited: 'stealth:exited',
  stealthAutoPause: 'stealth:auto-pause',
  stealthShortcutStatus: 'stealth:shortcut-status'
} as const
