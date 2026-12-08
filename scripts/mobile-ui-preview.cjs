/**
 * 安卓界面预览：用 Electron 以手机尺寸加载 Android Web 构建，
 * 通过 preload 注入 NativeBridge mock。所有 HTTP(S) 请求默认被拦截。
 * 仅用于 UI 截图，不参与打包。
 * 用法：npx electron scripts/mobile-ui-preview.cjs [--out=空目录] [--width=390] [--height=844]
 */
const { app, BrowserWindow, session } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

app.disableHardwareAcceleration()
function positiveArg(name, fallback) {
  const value = process.argv.find((arg) => arg.startsWith(`--${name}=`))
  if (!value) return fallback
  const parsed = Number(value.slice(name.length + 3))
  if (!Number.isSafeInteger(parsed) || parsed < 320 || parsed > 4096) throw new Error(`Invalid --${name}; expected 320..4096`)
  return parsed
}
const outArg = process.argv.find((arg) => arg.startsWith('--out='))
const OUT = outArg ? path.resolve(outArg.slice('--out='.length)) : fs.mkdtempSync(path.join(os.tmpdir(), 'libretv-mobile-ui-'))
fs.mkdirSync(OUT, { recursive: true })
if (fs.readdirSync(OUT).length > 0) throw new Error(`Output directory must be empty: ${OUT}`)
const WIDTH = positiveArg('width', 390)
const HEIGHT = positiveArg('height', 844)
const knownArgs = new Set(['--out', '--width', '--height'])
for (const arg of process.argv.slice(2)) {
  if (![...knownArgs].some((name) => arg.startsWith(`${name}=`))) throw new Error(`Unknown argument: ${arg}`)
}
console.log('[android-ui] output:', OUT, `(${WIDTH}x${HEIGHT}, network blocked)`)
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'libretv-mobile-ui-profile-'))
for (const name of ['userData', 'sessionData', 'logs', 'crashDumps']) {
  const dir = path.join(PROFILE, name)
  fs.mkdirSync(dir, { recursive: true })
  app.setPath(name, dir)
}
app.setAppLogsPath(path.join(PROFILE, 'logs'))
process.once('exit', () => {
  try {
    fs.rmSync(PROFILE, { recursive: true, force: true })
  } catch {}
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const svgPoster = (title, hue) =>
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},55%,28%)"/>
      <stop offset="1" stop-color="hsl(${(hue + 40) % 360},60%,10%)"/>
    </linearGradient>
    <radialGradient id="r" cx="0.6" cy="0.25" r="0.8">
      <stop offset="0" stop-color="hsla(${hue},90%,70%,0.55)"/>
      <stop offset="1" stop-color="hsla(${hue},90%,50%,0)"/>
    </radialGradient>
  </defs>
  <rect width="600" height="900" fill="url(#g)"/>
  <rect width="600" height="900" fill="url(#r)"/>
  <circle cx="470" cy="180" r="140" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="2"/>
  <circle cx="470" cy="180" r="90" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="2"/>
  <text x="46" y="790" fill="rgba(255,255,255,0.92)" font-size="58" font-family="Microsoft YaHei, sans-serif" font-weight="700">${title
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')}</text>
  <text x="48" y="838" fill="rgba(255,255,255,0.45)" font-size="22" font-family="Segoe UI, sans-serif" letter-spacing="6">LIBRETV CINEMA</text>
</svg>`)

const sources = [
  { id: 's1', name: '红牛资源', api: 'https://www.hongniuzy2.com/api.php/provide/vod', enabled: true, createdAt: 1 },
  { id: 's2', name: 'ikun资源', api: 'https://ikunzyapi.com/api.php/provide/vod', enabled: true, createdAt: 2 },
  { id: 's3', name: '创享资源', api: 'https://ys.cxkjg.cn/api/provide/vod', enabled: true, createdAt: 3 },
  { id: 's4', name: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod', enabled: true, createdAt: 4 },
  { id: 's5', name: '魔都资源', api: 'https://www.mdzyapi.com/api.php/provide/vod', enabled: true, createdAt: 5 },
  { id: 's6', name: '非凡API', api: 'https://cj.ffzyapi.com/api.php/provide/vod', enabled: false, createdAt: 6 }
]

const titles = [
  ['仙逆', '2023', '国产动漫', '更新至第162集'],
  ['流浪地球2', '2023', '科幻片', 'HD国语'],
  ['庆余年', '2019', '国产剧', '全46集'],
  ['哪吒之魔童闹海', '2025', '动画片', 'TC抢先版'],
  ['狂飙', '2023', '国产剧', '全39集'],
  ['三体', '2023', '国产剧', '全30集'],
  ['封神第二部', '2025', '奇幻片', 'HD'],
  ['唐探1900', '2025', '喜剧片', 'HD'],
  ['碟中谍8', '2025', '动作片', 'HD'],
  ['漫长的季节', '2023', '国产剧', '全12集'],
  ['繁花', '2023', '国产剧', '全30集'],
  ['沙丘2', '2024', '科幻片', '4K'],
  ['周处除三害', '2023', '动作片', 'HD'],
  ['热辣滚烫', '2024', '喜剧片', 'HD'],
  ['第二十条', '2024', '剧情片', 'HD'],
  ['飞驰人生2', '2024', '喜剧片', 'HD'],
  ['熊出没·逆转时空', '2024', '动画片', 'HD'],
  ['哥斯拉大战金刚2', '2024', '科幻片', '4K']
]

const episodes = Array.from({ length: 24 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0')
  return `第${n}集$https://example.com/vod/${i + 1}.m3u8`
}).join('#')

function vodFor(item, idx) {
  return {
    vod_id: 100 + idx,
    vod_name: item[0],
    vod_pic: svgPoster(item[0], (idx * 37) % 360),
    vod_year: item[1],
    vod_remarks: item[3],
    type_name: item[2],
    vod_area: '中国大陆',
    vod_lang: '国语',
    vod_actor: '张若昀 / 李沁 / 陈道明 / 吴刚',
    vod_director: '孙皓',
    vod_content:
      '少年自小在江湖中长大，身世成谜。一次偶然的机遇让他踏入修行之路，从此卷入一场跨越千年的因果纷争。' +
      '在一次次生死考验中，他逐渐揭开自己的身世，也明白了力量与责任的意义。',
    vod_play_from: 'hnyun$$$hnm3u8',
    vod_play_url: `${episodes}$$$${episodes}`
  }
}

function aggItem(item, idx, sourceCount) {
  const list = Array.from({ length: sourceCount }, (_, k) => {
    const src = sources[(idx + k) % sources.length]
    return { sourceId: src.id, sourceName: src.name, api: src.api, vod: vodFor(item, idx) }
  })
  return {
    key: item[0],
    name: item[0],
    year: item[1],
    typeName: item[2],
    remarks: item[3],
    pic: svgPoster(item[0], (idx * 37) % 360),
    sources: list
  }
}

const allItems = titles.map((item, idx) => aggItem(item, idx, idx % 3 === 0 ? 3 : idx % 2 === 0 ? 2 : 1))
const settings = {
  requestTimeoutMs: 10000,
  autoNext: true,
  rememberProgress: true,
  adFilter: false,
  defaultUserAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  searchConcurrency: 10
}
const favorites = allItems.slice(0, 8).map((item, i) => ({
  key: `s1:${100 + i}`,
  title: item.name,
  pic: item.pic,
  sourceId: 's1',
  sourceName: '红牛资源',
  vodId: String(100 + i),
  addedAt: Date.now() - i * 86400000
}))
const history = allItems.slice(0, 4).map((item, i) => ({
  key: `s1:${100 + i}`,
  title: item.name,
  pic: item.pic,
  sourceId: 's1',
  sourceName: '红牛资源',
  vodId: String(100 + i),
  episodeIndex: i + 2,
  episodeName: `第${String(i + 3).padStart(2, '0')}集`,
  lineIndex: 0,
  lineName: 'hnyun',
  position: 620 + i * 300,
  duration: 2400,
  updatedAt: Date.now() - i * 3600000
}))
const stats = sources.map((s, i) => ({
  sourceId: s.id,
  sourceName: s.name,
  count: i < 3 ? 8 - i : 0,
  tookMs: 180 + i * 90,
  ok: i < 5,
  error: i === 5 ? 'HTTP 502' : undefined
}))
const browseResponse = (items, page = 1) => ({
  items,
  page,
  pageCount: 12,
  total: 240,
  stats,
  cached: false
})
const homeResponse = {
  rows: [
    { key: 'latest', title: '最新更新', subtitle: '各源刚刚上架', items: allItems.slice(0, 14) },
    { key: 'movie', title: '热门电影', subtitle: '按播放热度', items: allItems.slice(5, 17) },
    { key: 'tv', title: '热播剧集', subtitle: '追剧不落队', items: allItems.slice(8, 18) }
  ],
  updatedAt: Date.now(),
  cached: false
}
const liveChannels = [
  {
    sourceId: 'live1',
    sourceName: '示例直播源',
    channels: Array.from({ length: 18 }, (_, i) => ({
      id: `c${i}`,
      name: ['CCTV-1 综合', 'CCTV-6 电影', '湖南卫视', '浙江卫视', '东方卫视', '江苏卫视'][i % 6] + (i > 5 ? ` ${i}` : ''),
      url: 'https://example.com/live.m3u8',
      group: ['央视', '卫视', '地方'][i % 3],
      logo: undefined
    }))
  }
]

const handlers = {
  'sources.list': () => sources,
  'sources.add': (p) => ({ ...p, id: 'new', enabled: true, createdAt: Date.now() }),
  'sources.update': (p) => p,
  'sources.remove': () => true,
  'sources.test': (p) => ({ sourceId: p.id, ok: true, latencyMs: 210 }),
  'sources.reorder': () => true,
  'vod.search': () => allItems,
  'vod.searchPage': () => browseResponse(allItems),
  'vod.home': () => homeResponse,
  'vod.browse': (p) => browseResponse(allItems.slice(0, 14), p.page ?? 1),
  'vod.detail': (p) => vodFor(titles[0], Number(p?.vodId ?? 100) - 100),
  'vod.resolvePlay': (p) => ({ url: p.url, kind: 'hls' }),
  'favorites.list': () => favorites,
  'favorites.toggle': () => true,
  'history.list': () => history,
  'history.get': (p) => history.find((h) => h.key === p.key) ?? null,
  'history.upsert': (p) => ({ ...p, updatedAt: Date.now() }),
  'history.remove': () => true,
  'history.clear': () => true,
  'live.sources.list': () => [],
  'live.channels': () => liveChannels,
  'live.favorites.list': () => [],
  'live.favorites.toggle': () => true,
  'live.channel.add': (p) => ({ ...p, id: 'x' }),
  'live.sources.add': (p) => ({ ...p, id: 'x', enabled: true }),
  'live.sources.update': (p) => p,
  'live.sources.remove': () => true,
  'subscription.import': () => ({ addedSources: [], addedLiveSources: [], skipped: 0 }),
  'settings.get': () => settings,
  'settings.update': (p) => Object.assign(settings, p),
  'system.version': () => '0.4.0',
  'system.cacheStats': () => ({ entries: 12, bytes: 284 * 1024, hits: 34, misses: 6 }),
  'system.cacheClear': () => true,
  'system.clearData': () => true,
  'system.openExternal': () => true,
  'player.play': () => true
}

function makePreload() {
  const preloadPath = path.join(os.tmpdir(), `libretv-mobile-mock-preload-${process.pid}-${Date.now()}.cjs`)
  fs.writeFileSync(
    preloadPath,
    `const handlers = ${JSON.stringify(Object.keys(handlers))}
const data = ${JSON.stringify({ sources, settings, favorites, history, homeResponse, liveChannels, titles, episodes, stats })}
${functionSource()}
window.NativeBridge = {
  invoke(method, argsJson, callbackId) {
    const args = argsJson ? JSON.parse(argsJson) : {}
    let result
    try {
      result = mock(method, args)
    } catch (err) {
      result = { __error: err instanceof Error ? err.message : String(err) }
    }
    setTimeout(() => {
      const ok = !result || !result.__error
      const payload = ok ? { ok: true, data: result } : { ok: false, error: result.__error }
      try { window.__nativeCallback && window.__nativeCallback(callbackId, JSON.stringify(payload)) } catch {}
    }, 8)
  }
}
`
  )
  return preloadPath
}

function functionSource() {
  return `
function svgPoster(title, hue) {
  return 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(' + hue + ',55%,28%)"/><stop offset="1" stop-color="hsl(' + ((hue + 40) % 360) + ',60%,10%)"/></linearGradient></defs><rect width="600" height="900" fill="url(#g)"/><circle cx="470" cy="180" r="140" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="2"/><text x="46" y="790" fill="rgba(255,255,255,0.92)" font-size="58" font-family="Microsoft YaHei, sans-serif" font-weight="700">' + title + '</text></svg>')
}
function vodFor(item, idx) {
  var ep = data.episodes
  return {
    vod_id: 100 + idx,
    vod_name: item[0],
    vod_pic: svgPoster(item[0], (idx * 37) % 360),
    vod_year: item[1],
    vod_remarks: item[3],
    type_name: item[2],
    vod_area: '中国大陆',
    vod_lang: '国语',
    vod_actor: '张若昀 / 李沁 / 陈道明 / 吴刚',
    vod_director: '孙皓',
    vod_content: '少年自小在江湖中长大，身世成谜。一次偶然的机遇让他踏入修行之路，从此卷入一场跨越千年的因果纷争。在一次次生死考验中，他逐渐揭开自己的身世，也明白了力量与责任的意义。',
    vod_play_from: 'hnyun$$$hnm3u8',
    vod_play_url: ep + '$$$' + ep
  }
}
function mock(method, args) {
  const h = ${JSON.stringify(Object.keys(handlers))}
  if (method === 'sources.list') return data.sources
  if (method === 'vod.home') return data.homeResponse
  if (method === 'vod.browse' || method === 'vod.searchPage') {
    const page = (args && args.page) || 1
    return { items: data.homeResponse.rows.map(function(r){return r.items}).reduce(function(a,b){return a.concat(b)}, []).slice(0, 14), page: page, pageCount: 12, total: 240, stats: data.stats, cached: false }
  }
  if (method === 'vod.detail') return vodFor(data.titles[0], 0)
  if (method === 'vod.resolvePlay') return { url: args.url, kind: 'hls' }
  if (method === 'favorites.list') return data.favorites
  if (method === 'favorites.toggle') return true
  if (method === 'history.list') return data.history
  if (method === 'history.get') return data.history.find(function(x){return x.key === args.key}) || null
  if (method === 'history.upsert') { return Object.assign({}, args, { updatedAt: Date.now() }) }
  if (method === 'history.remove' || method === 'history.clear') return true
  if (method === 'live.channels') return data.liveChannels
  if (method === 'live.sources.list') return []
  if (method === 'live.favorites.list') return []
  if (method === 'live.favorites.toggle') return true
  if (method === 'settings.get') return data.settings
  if (method === 'settings.update') return Object.assign(data.settings, args)
  if (method === 'system.version') return '0.4.0'
  if (method === 'system.cacheStats') return { entries: 12, bytes: 284 * 1024, hits: 34, misses: 6 }
  if (method === 'player.play') return true
  if (method === 'sources.test') return { sourceId: args.id, ok: true, latencyMs: 210 }
  if (method === 'subscription.import') return { addedSources: [], addedLiveSources: [], skipped: 0 }
  return true
}
`
}

async function main() {
  await app.whenReady()
  await session.defaultSession.clearStorageData({ storages: ['localstorage', 'indexeddb', 'cachestorage'] })
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    let blocked = false
    try {
      blocked = /^https?:$/.test(new URL(details.url).protocol)
    } catch {
      blocked = true
    }
    callback({ cancel: blocked })
  })
  const preload = makePreload()
  process.once('exit', () => {
    try {
      fs.rmSync(preload, { force: true })
    } catch {}
  })
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: true,
    backgroundColor: '#06080f',
    webPreferences: {
      preload,
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })
  await win.loadFile(path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'web', 'index.html'))
  await sleep(2200)
  const snap = async (name) => {
    await win.webContents.executeJavaScript(
      "document.activeElement && document.activeElement.blur && document.activeElement.blur()"
    )
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(OUT, name), image.toPNG())
    console.log('[android-ui]', name)
  }
  const clickText = async (text) =>
    win.webContents.executeJavaScript(
      `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().includes(${JSON.stringify(text)}));if(b){b.click();return true}return false})()`,
      true
    )
  const clickLabel = async (label) =>
    win.webContents.executeJavaScript(
      `(()=>{const b=document.querySelector('[aria-label=${JSON.stringify(label)}]');if(b){b.click();return true}return false})()`,
      true
    )
  const go = async (hash) => {
    await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`)
    await sleep(1600)
    await win.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0,0)")
    await sleep(250)
  }
  const waitForDataState = async (selector, attribute, timeout = 20000) => {
    const state = await win.webContents.executeJavaScript(
      `new Promise((resolve)=>{
        const started = Date.now()
        const timer = setInterval(() => {
          const el = document.querySelector(${JSON.stringify(selector)})
          const value = el && el.getAttribute(${JSON.stringify(attribute)})
          if (value && value !== 'loading') {
            clearInterval(timer); resolve(value)
          } else if (Date.now() - started > ${timeout}) {
            clearInterval(timer); resolve('timeout')
          }
        }, 250)
      })`
    )
    console.log('[state]', selector, state)
    return state
  }

  await go('#/')
  await snap('01-home.png')
  await win.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0,520)")
  await sleep(350)
  await snap('01b-home-grid.png')
  await win.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0,0)")
  await go('#/discover')
  await snap('02-discover.png')
  await go('#/search?q=仙逆')
  await snap('03-search.png')
  await go('#/detail/s1/100')
  await snap('04-detail.png')
  await go('#/history')
  await snap('05-history.png')
  await go('#/sources')
  await snap('06-sources.png')
  await go('#/mine')
  await snap('07-mine.png')
  await go('#/settings')
  await snap('08-settings.png')
  await go('#/live')
  await snap('09-live.png')
  await go('#/favorites')
  await snap('10-favorites.png')

  // ---- 音乐模块 ----
  await go('#/music')
  await snap('11-music-home.png')
  await win.webContents.executeJavaScript(
    `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('播放全部'));b&&b.click()})()`,
    true
  )
  await sleep(1400)
  await snap('12-music-home-playing.png')
  await go('#/music/library')
  await snap('13-music-library.png')
  await go('#/music/radio')
  await snap('14-music-radio.png')
  await go('#/music/now')
  await sleep(900)
  await snap('15-music-now.png')

  // 歌单详情
  await go('#/music/playlist/builtin-daily')
  await snap('23-music-playlist-detail.png')

  // 我的音乐分页：先收藏 5 首、试听 2 首，保证收藏/最近有内容
  await go('#/music/library')
  await win.webContents.executeJavaScript(
    `(()=>{
      const hearts = [...document.querySelectorAll('button[aria-label="收藏"]')].slice(0, 5)
      hearts.forEach((button) => button.click())
      return hearts.length
    })()`,
    true
  )
  await sleep(400)
  for (const title of ['SoundHelix Song 2', 'SoundHelix Song 3']) {
    await win.webContents.executeJavaScript(
      `(()=>{
        const row = [...document.querySelectorAll('[role="button"]')].find((el) => el.textContent.includes(${JSON.stringify(title)}))
        if (row) { row.click(); return true }
        return false
      })()`,
      true
    )
    await sleep(600)
  }
  await go('#/music/library?tab=playlists')
  await snap('24-music-library-playlists.png')
  await go('#/music/library?tab=favorites')
  await snap('25-music-library-favorites.png')
  await go('#/music/library?tab=recent')
  await snap('26-music-library-recent.png')

  // 播放队列
  await go('#/music/now')
  await clickLabel('播放队列')
  await sleep(800)
  await snap('27-music-queue-sheet.png')

  // 音乐弹层
  await go('#/music/library?tab=playlists')
  await clickText('新建歌单')
  await sleep(800)
  await snap('28-music-create-playlist-dialog.png')
  await go('#/music/library')
  await clickText('添加网络歌曲')
  await sleep(800)
  await snap('29-music-add-track-dialog.png')

  // 全球电台目录
  await go('#/music/radio')
  await waitForDataState('[data-radio-state]', 'data-radio-state')
  await win.webContents.executeJavaScript(
    "document.querySelector('[data-radio-state]')?.scrollIntoView({block:'start'})"
  )
  await sleep(400)
  await snap('18-music-radio-directory.png')

  // 当前在线发现标签；有界数据等待允许截图保留网络错误态。
  await go('#/music/discover?tab=flac')
  await waitForDataState('[data-online-tab="flac"] [data-online-state]', 'data-online-state')
  await sleep(500)
  await snap('16-music-discover-flac.png')

  await go('#/music/discover?tab=netease')
  await waitForDataState('[data-online-tab="netease"] [data-online-state]', 'data-online-state')
  await sleep(500)
  await snap('17-music-discover-netease.png')
  app.quit()
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
