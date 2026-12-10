/* Self-hosted, pre-entry fixture for renderer-smoke-server.mjs. No Electron/native code. */
(() => {
  'use strict'
  const SAMPLE = 'OFFLINE SAMPLE / 离线示例（仅内存，刷新重置）'
  const clone = (value) => structuredClone(value)
  const unavailable = (action) => new Error(`${SAMPLE}：${action}不可用，未执行任何网络或原生操作`)
  const fail = async (action) => { throw unavailable(action) }
  const nothing = () => undefined
  const noEvent = () => nothing
  const nativeFetch = window.fetch.bind(window)
  const mediaUrl = `${location.origin}/__renderer-smoke__/media-unavailable.m3u8`
  const previewParams = new URLSearchParams(location.search)
  const providerErrors = previewParams.get('fixture-error') === 'providers'
  if (previewParams.get('fixture-tv') === '1') {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: `${navigator.userAgent} LibreTVTV/1.0` })
  }

  // Never read/clear existing browser storage or open the real music IndexedDB.
  // These replacements are scoped to this document and disappear on reload.
  function memoryStorage() {
    const entries = new Map()
    return {
      get length() { return entries.size },
      key: (index) => [...entries.keys()][index] ?? null,
      getItem: (key) => entries.get(String(key)) ?? null,
      setItem: (key, value) => { entries.set(String(key), String(value)) },
      removeItem: (key) => { entries.delete(String(key)) },
      clear: () => entries.clear()
    }
  }
  Object.defineProperties(window, {
    localStorage: { configurable: true, value: memoryStorage() },
    sessionStorage: { configurable: true, value: memoryStorage() },
    indexedDB: { configurable: true, value: undefined }
  })

  let sequence = 0
  const id = (prefix) => `fixture-${prefix}-${++sequence}`
  const sources = [
    { id: 's1', name: '离线示例 · 点播', api: 'https://vod.example.invalid/api.php/provide/vod', enabled: true, allowLocalNetwork: false, createdAt: 1 },
    { id: 's2', name: '离线示例 · 局域网点播', api: 'http://192.168.50.10:8080/api.php/provide/vod', enabled: true, allowLocalNetwork: true, createdAt: 2 },
    { id: 's3', name: '离线示例 · 已停用', api: 'https://disabled.example.invalid/api.php/provide/vod', enabled: false, allowLocalNetwork: false, createdAt: 3 }
  ]
  const liveSources = [
    { id: 'live1', name: '离线示例 · 直播', url: 'https://live.example.invalid/sample.m3u', enabled: true, allowLocalNetwork: false, createdAt: 1 },
    { id: 'live2', name: '离线示例 · 局域网直播', url: 'http://192.168.50.20:8080/channels.m3u', enabled: true, allowLocalNetwork: false, createdAt: 2 }
  ]
  const settings = {
    requestTimeoutMs: 10000, autoNext: true, rememberProgress: true, adFilter: false,
    videoCacheContinuous: true, videoCacheMaxMb: 4096,
    defaultUserAgent: 'LibreTV Offline Renderer Preview', searchConcurrency: 10,
    stealth: {
      enabled: true, hotkey: 'Control+Alt+M', panicHotkey: 'Control+Alt+Shift+M', template: 'excel',
      hideFromTaskbar: true, contentProtection: true, muteOnBlur: false, resumeOnExit: true, trayFallback: true
    }
  }

  function httpUrl(value) {
    const target = new URL(String(value ?? '').trim())
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      throw unavailable('此源地址格式')
    }
    return target
  }
  function addSource(list, field, payload) {
    const url = httpUrl(payload[field])
    const headers = payload.headers ?? (payload.referer || payload.userAgent
      ? { referer: payload.referer?.trim() || undefined, userAgent: payload.userAgent?.trim() || undefined }
      : undefined)
    const item = {
      id: id(field === 'api' ? 'vod' : 'live'), name: payload.name?.trim() || url.hostname,
      [field]: url.href, enabled: true, allowLocalNetwork: payload.allowLocalNetwork === true,
      headers: clone(headers), createdAt: Date.now()
    }
    list.push(item)
    return clone(item)
  }
  function updateSource(list, field, patch) {
    const index = list.findIndex((item) => item.id === patch.id)
    if (index < 0) return null
    const previous = list[index]
    const url = patch[field] === undefined ? previous[field] : httpUrl(patch[field]).href
    const changedOrigin = httpUrl(url).origin !== httpUrl(previous[field]).origin
    list[index] = {
      ...previous, ...clone(patch), [field]: url,
      allowLocalNetwork: changedOrigin ? false : patch.allowLocalNetwork === undefined
        ? previous.allowLocalNetwork === true : patch.allowLocalNetwork === true
    }
    return clone(list[index])
  }
  function remove(list, key, value) {
    const index = list.findIndex((item) => item[key] === value)
    if (index >= 0) list.splice(index, 1)
    return true
  }
  function toggle(list, key, payload) {
    if (list.some((item) => item[key] === payload[key])) {
      remove(list, key, payload[key])
      return false
    }
    list.push({ ...clone(payload), addedAt: Date.now() })
    return true
  }

  // Same CMS/aggregation shapes as desktop-ui-shots.cjs, with only self-contained art/media markers.
  const titles = [
    ['仙逆', '2023', '国产动漫', '更新至第162集'], ['流浪地球2', '2023', '科幻片', 'HD国语'],
    ['庆余年', '2019', '国产剧', '全46集'], ['哪吒之魔童闹海', '2025', '动画片', 'HD'],
    ['狂飙', '2023', '国产剧', '全39集'], ['三体', '2023', '国产剧', '全30集'],
    ['封神第二部', '2025', '奇幻片', 'HD'], ['唐探1900', '2025', '喜剧片', 'HD'],
    ['漫长的季节', '2023', '国产剧', '全12集'], ['繁花', '2023', '国产剧', '全30集'],
    ['沙丘2', '2024', '科幻片', '4K'], ['葬送的芙莉莲', '2023', '日本动漫', '全28集']
  ]
  const xml = (value) => String(value).replace(/[<>&"]/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[char])
  function poster(title, index) {
    const hue = (index * 37 + 220) % 360
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue},55%,30%)"/><stop offset="1" stop-color="#090d1b"/></linearGradient></defs><rect width="600" height="900" fill="url(#g)"/><circle cx="455" cy="210" r="165" fill="none" stroke="#ffffff22"/><text x="38" y="750" fill="white" font-family="sans-serif" font-size="40">${xml(title)}</text><text x="38" y="815" fill="#ffffff99" font-family="sans-serif" font-size="23">OFFLINE SAMPLE</text></svg>`)
  }
  const movies = titles.map(([name, year, type, remarks], index) => ({
    vod_id: 100 + index, vod_name: name, vod_pic: poster(name, index), vod_year: year,
    vod_remarks: remarks, type_name: type, vod_area: '中国大陆', vod_lang: '国语',
    vod_actor: '示例演员', vod_director: '示例导演', vod_content: SAMPLE,
    vod_play_from: 'fixture',
    vod_play_url: Array.from({ length: 6 }, (_, episode) => `第${episode + 1}集$${mediaUrl}?episode=${episode + 1}`).join('#')
  }))
  function catalog() {
    const enabled = sources.filter((source) => source.enabled)
    if (!enabled.length) return []
    return movies.map((vod, index) => ({
      key: vod.vod_name, name: vod.vod_name, year: vod.vod_year, typeName: vod.type_name,
      remarks: vod.vod_remarks, pic: vod.vod_pic,
      sources: enabled.slice(0, index % 3 === 0 ? 2 : 1).map((source) => ({
        sourceId: source.id, sourceName: source.name, api: source.api, vod: clone(vod)
      }))
    }))
  }
  function browse(payload = {}) {
    const items = catalog().filter((item) => !payload.keyword || item.name.includes(payload.keyword.trim()))
    const page = Math.max(1, Number(payload.page) || 1)
    return {
      items: items.slice((page - 1) * 12, page * 12), page, pageCount: Math.max(1, Math.ceil(items.length / 12)),
      total: items.length, cached: false,
      stats: sources.filter((source) => source.enabled).map((source) => ({
        sourceId: source.id, sourceName: source.name, count: items.length, tookMs: 0, ok: true
      }))
    }
  }
  const favorites = movies.slice(0, 4).map((movie) => ({
    key: `s1:${movie.vod_id}`, title: movie.vod_name, pic: movie.vod_pic,
    sourceId: 's1', sourceName: sources[0].name, vodId: String(movie.vod_id), addedAt: Date.now()
  }))
  const history = movies.slice(0, 3).map((movie, index) => ({
    ...favorites[index], episodeIndex: index, episodeName: `第${index + 1}集`, lineIndex: 0,
    lineName: 'fixture', position: 620 + index * 300, duration: 2400, updatedAt: Date.now()
  }))
  const channels = ['CCTV-1 综合', 'CCTV-6 电影', '湖南卫视', '浙江卫视', '东方卫视', '江苏卫视'].map((name, index) => ({
    id: `c${index}`, name: `${name} · 离线示例`, url: `${mediaUrl}?channel=${index}`,
    group: index < 2 ? '央视' : '卫视', logo: poster('LIVE SAMPLE', index)
  }))
  const liveFavorites = []
  const manualChannels = []

  // Provider requests are synthetic responses, never forwarded. Everything else fails explicitly.
  const musicTitles = ['晨光序曲', '城市夜航', '深夜代码', '空灵宇宙', '雨后街角', '海边来信', '星空漫步', '午后微风']
  const musicRows = musicTitles.map((title, index) => ({
    id: `sample-${index}`, title: `离线示例 · ${title}`, author: 'LibreTV Sample Artist',
    pic: poster(title, index), url: `${mediaUrl}?track=${index}`, lrc: ''
  }))
  function providerData(target) {
    const knownMeting = new Set(['https://met.liiiu.cn/meting/api', 'https://api.qijieya.cn/meting/', 'https://api.injahow.cn/meting/'])
    if (knownMeting.has(`${target.origin}${target.pathname}`)) {
      const type = target.searchParams.get('type')
      if (type === 'lrc') return { text: '[00:00.00]OFFLINE SAMPLE — no media playback' }
      if (type === 'search' || type === 'playlist') return { json: musicRows }
    }
    if (['https://api.audius.co', 'https://discoveryprovider.audius.co'].includes(target.origin) &&
        ['/v1/tracks/trending', '/v1/tracks/search'].includes(target.pathname)) {
      return { json: { data: musicRows.map((row) => ({
        id: row.id, title: row.title, duration: 180, genre: 'Ambient', is_streamable: true,
        is_downloadable: false, artwork: { '480x480': row.pic }, user: { name: row.author }, description: SAMPLE
      })) } }
    }
    if (target.origin === 'https://itunes.apple.com' && target.pathname === '/search') {
      return { json: { resultCount: musicRows.length, results: musicRows.map((row, index) => ({
        trackId: 100 + index, trackName: row.title, artistName: row.author,
        collectionName: 'OFFLINE SAMPLE', previewUrl: row.url, artworkUrl100: row.pic, trackTimeMillis: 180000
      })) } }
    }
    if (['https://de1.api.radio-browser.info', 'https://nl1.api.radio-browser.info', 'https://at1.api.radio-browser.info'].includes(target.origin) &&
        target.pathname === '/json/stations/search') {
      // The renderer requires HTTPS station URLs. These .invalid markers are never contacted (CSP).
      return { json: musicRows.map((row, index) => ({
        stationuuid: row.id, name: row.title, url_resolved: `https://radio.example.invalid/sample-${index}.mp3`,
        countrycode: 'CN', country: '中国', tags: 'ambient,sample', codec: 'MP3', bitrate: 128, hls: 0, lastcheckok: 1
      })) }
    }
    return null
  }
  function fixtureResponse(data) {
    return new Response(data.text ?? JSON.stringify(data.json), {
      status: 200,
      headers: { 'Content-Type': data.text === undefined ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'X-Renderer-Smoke': 'offline-sample' }
    })
  }
  window.fetch = async (input, init = {}) => {
    const target = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href)
    const signal = init.signal ?? input?.signal
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    if (target.origin === location.origin && target.pathname.startsWith('/assets/') &&
        ['GET', 'HEAD'].includes(String(init.method ?? input?.method ?? 'GET').toUpperCase())) {
      return nativeFetch(input, { ...init, redirect: 'error' })
    }
    const data = providerData(target)
    if (data && !providerErrors) return fixtureResponse(data)
    throw unavailable(data ? '音乐提供商（指定错误态）' : `请求 ${target.origin}${target.pathname}`)
  }

  window.libretv = {
    sources: {
      list: async () => clone(sources),
      add: async (payload) => addSource(sources, 'api', payload),
      update: async (patch) => updateSource(sources, 'api', patch),
      remove: async (sourceId) => remove(sources, 'id', sourceId),
      test: async (sourceId) => ({ sourceId, ok: false, latencyMs: 0, error: `${SAMPLE}：未进行连通性测试` }),
      reorder: async (ids) => {
        sources.sort((a, b) => (ids.includes(a.id) ? ids.indexOf(a.id) : ids.length) - (ids.includes(b.id) ? ids.indexOf(b.id) : ids.length))
        return clone(sources)
      }
    },
    vod: {
      home: async () => ({
        rows: [
          { key: 'latest', title: '最新更新', subtitle: SAMPLE, items: catalog() },
          { key: 'movie', title: '热门电影', subtitle: SAMPLE, items: catalog().slice(1, 9) }
        ], updatedAt: Date.now(), cached: false
      }),
      browse: async (payload) => browse(payload),
      search: async (keyword) => browse({ keyword }).items,
      searchPage: async (payload) => ({ ...browse(payload), keyword: payload.keyword }),
      detail: async (payload) => {
        const movie = movies.find((item) => String(item.vod_id) === String(payload.vodId))
        if (!movie) throw unavailable('此影片示例')
        return clone(movie)
      },
      resolvePlay: () => fail('媒体播放'), warmSeek: async () => false,
      cacheStart: async () => null, cacheUpdate: async () => null, cacheStop: async () => false
    },
    favorites: { list: async () => clone(favorites), toggle: async (payload) => toggle(favorites, 'key', payload) },
    history: {
      list: async () => clone(history), get: async (key) => clone(history.find((item) => item.key === key) ?? null),
      upsert: async (payload) => {
        const item = { ...clone(payload), updatedAt: Date.now() }
        remove(history, 'key', item.key)
        history.unshift(item)
        return clone(item)
      },
      remove: async (key) => remove(history, 'key', key), clear: async () => { history.length = 0; return true }
    },
    live: {
      sourcesList: async () => clone(liveSources),
      sourcesAdd: async (payload) => addSource(liveSources, 'url', payload),
      sourcesUpdate: async (patch) => updateSource(liveSources, 'url', patch),
      sourcesRemove: async (sourceId) => remove(liveSources, 'id', sourceId),
      channels: async () => [
        ...liveSources.filter((source) => source.enabled).map((source) => ({
          sourceId: source.id, sourceName: source.name,
          channels: source.id === 'live1' ? clone(channels) : [],
          ...(source.id === 'live1' ? {} : { error: `${SAMPLE}：未抓取此订阅` })
        })),
        ...(manualChannels.length ? [{ sourceId: 'fixture-manual', sourceName: '离线示例 · 手动频道', channels: clone(manualChannels) }] : [])
      ],
      favoritesList: async () => clone(liveFavorites),
      favoritesToggle: async (payload) => toggle(liveFavorites, 'url', payload),
      channelAdd: async (payload) => {
        const channel = { ...clone(payload), id: id('channel') }
        manualChannels.push(channel)
        return clone(channel)
      }
    },
    subscription: { import: () => fail('订阅导入') },
    settings: {
      get: async () => clone(settings),
      update: async (patch) => {
        const stealth = { ...settings.stealth, ...clone(patch.stealth ?? {}) }
        Object.assign(settings, clone(patch), { stealth })
        return clone(settings)
      }
    },
    system: {
      proxyInfo: async () => ({ base: `${location.origin}/__renderer-smoke__/proxy-unavailable` }),
      appReady: nothing, version: async () => '0.0.0-offline-sample',
      cacheStats: async () => ({ entries: 0, bytes: 0, hits: 0, misses: 0, videoBytes: 0 }), cacheClear: async () => true,
      clearData: async (payload) => {
        if (payload.history) history.length = 0
        if (payload.favorites) favorites.length = 0
        if (payload.liveFavorites) liveFavorites.length = 0
        return true
      },
      openExternal: () => fail('打开外部链接')
    },
    music: {
      setBackground: nothing, playbackStart: async () => undefined,
      playbackState: async () => undefined, playbackStop: async () => undefined,
      fetchText: async (url) => {
        const data = providerData(httpUrl(url))
        if (!data || providerErrors) throw unavailable('音源请求')
        return data.text ?? JSON.stringify(data.json)
      },
      postForm: async (url) => {
        const target = httpUrl(url)
        if (target.origin === 'https://flac.music.hi.cn' && target.pathname === '/ajax.php' &&
            target.searchParams.get('act') === 'search' && !providerErrors) {
          return JSON.stringify({ code: 0, msg: SAMPLE, data: { total: musicRows.length, list: musicRows.map((row) => ({
            id: row.id, name: row.title, artist: row.author, album_name: 'OFFLINE SAMPLE', pic_url: row.pic,
            duration: 180, minfo: [{ level: 'SQ', bitrate: '320', format: 'mp3' }]
          })) } })
        }
        throw unavailable('音乐提供商操作')
      },
      fetchAudio: () => fail('下载音频'), saveAudio: () => fail('另存为音频'), releaseAudio: async () => undefined
    },
    player: { play: () => fail('原生播放器') },
    window: {
      minimize: async () => false, maximize: async () => false, close: async () => false,
      isMaximized: async () => false, onMaximizedChange: noEvent
    },
    stealth: {
      get: async () => ({ active: false, mode: null, template: settings.stealth.template,
        hotkeyStatus: { normal: false, panic: false }, platformSupported: false }),
      enter: async () => false, hide: async () => false, exit: async () => false, setRecording: async () => false,
      onEntered: noEvent, onExited: noEvent, onAutoPause: noEvent, onShortcutStatus: noEvent
    }
  }

  // Block browser navigation/download escape hatches as well as bridge operations.
  window.open = () => { console.warn(SAMPLE, 'External window blocked'); return null }
  document.addEventListener('click', (event) => {
    const anchor = event.target?.closest?.('a[href]')
    if (!anchor) return
    const target = new URL(anchor.href, location.href)
    if (anchor.hasAttribute('download') || target.origin !== location.origin) {
      event.preventDefault()
      console.warn(SAMPLE, 'External navigation/download blocked')
    }
  }, true)
  window.__rendererSmoke = Object.freeze({
    mode: 'offline-sample', target: 'desktop', persistence: 'per-document memory; reload resets',
    providerErrors, snapshot: () => clone({ sources, liveSources, settings, favorites, history, liveFavorites })
  })
  document.addEventListener('DOMContentLoaded', () => {
    document.title = `LibreTV — ${SAMPLE}`
  }, { once: true })
  console.info(SAMPLE)
})()
