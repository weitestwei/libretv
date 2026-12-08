#!/usr/bin/env node
/**
 * 全页面 UI 截图（桌面端，1440x900）。
 * 所有内容使用 mock；HTTP(S) 请求默认被拦截。
 * 用法：npx electron scripts/all-pages-shots.cjs [--out=空目录] [--width=1440] [--height=900]
 * 默认输出到系统临时目录；显式输出目录必须为空。
 */
const { app, BrowserWindow, ipcMain, session } = require('electron')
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
const OUT = outArg ? path.resolve(outArg.slice('--out='.length)) : fs.mkdtempSync(path.join(os.tmpdir(), 'libretv-desktop-ui-'))
fs.mkdirSync(OUT, { recursive: true })
if (fs.readdirSync(OUT).length > 0) throw new Error(`Output directory must be empty: ${OUT}`)
const WIDTH = positiveArg('width', 1440)
const HEIGHT = positiveArg('height', 900)
const knownArgs = new Set(['--out', '--width', '--height'])
for (const arg of process.argv.slice(2)) {
  if (![...knownArgs].some((name) => arg.startsWith(`${name}=`))) throw new Error(`Unknown argument: ${arg}`)
}
console.log('[ui] output:', OUT, `(${WIDTH}x${HEIGHT}, network blocked)`)

const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'libretv-desktop-ui-profile-'))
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

/** 公开 HLS 测试流，用于播放页/直播页截图（画面偏暗，便于看清播放器 UI） */
const HLS_TEST =
  'https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8'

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
  ['哥斯拉大战金刚2', '2024', '科幻片', '4K'],
  ['间谍过家家', '2022', '日本动漫', '全25集'],
  ['葬送的芙莉莲', '2023', '日本动漫', '全28集']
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
  const sources = Array.from({ length: sourceCount }, (_, k) => {
    const src = sourcesAll[(idx + k) % sourcesAll.length]
    return { sourceId: src.id, sourceName: src.name, api: src.api, vod: vodFor(item, idx) }
  })
  return {
    key: item[0],
    name: item[0],
    year: item[1],
    typeName: item[2],
    remarks: item[3],
    pic: svgPoster(item[0], (idx * 37) % 360),
    sources
  }
}

const sourcesAll = sources
const allItems = titles.map((item, idx) => aggItem(item, idx, idx % 3 === 0 ? 3 : idx % 2 === 0 ? 2 : 1))

const settings = {
  requestTimeoutMs: 10000,
  autoNext: true,
  rememberProgress: true,
  adFilter: false,
  defaultUserAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36',
  searchConcurrency: 10,
  stealth: {
    enabled: true,
    hotkey: 'Control+Alt+M',
    panicHotkey: 'Control+Alt+Shift+M',
    template: 'excel',
    hideFromTaskbar: true,
    contentProtection: true,
    muteOnBlur: false,
    resumeOnExit: true,
    trayFallback: true
  }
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

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, payload) => fn(payload))
}

handle('sources:list', () => sources)
handle('sources:add', (p) => ({ ...p, id: 'new', enabled: true, createdAt: Date.now() }))
handle('sources:update', (p) => p)
handle('sources:remove', () => true)
handle('sources:test', (id) => ({ sourceId: id, ok: true, latencyMs: 210 }))
handle('sources:reorder', (ids) => ids)
handle('vod:search', () => allItems)
handle('vod:search-page', () => ({ keyword: '仙逆', ...browseResponse(allItems) }))
handle('vod:home', () => homeResponse)
handle('vod:browse', (p) => browseResponse(allItems.slice(0, 14), p?.page ?? 1))
handle('vod:detail', (p) => vodFor(titles[0], Number(p?.vodId ?? 100) - 100))
handle('play:resolve', () => HLS_TEST)
handle('favorites:list', () => favorites)
handle('favorites:toggle', () => true)
handle('history:list', () => history)
handle('history:get', (key) => history.find((h) => h.key === key) ?? null)
handle('history:upsert', (item) => ({ ...item, updatedAt: Date.now() }))
handle('history:remove', () => true)
handle('history:clear', () => true)
handle('live:sources:list', () => [
  { id: 'live1', name: '示例直播源', url: 'https://example.com/live.m3u8', enabled: true, createdAt: 1 }
])
handle('live:channels', () => [
  {
    sourceId: 'live1',
    sourceName: '示例直播源',
    channels: Array.from({ length: 18 }, (_, i) => ({
      id: `c${i}`,
      name: ['CCTV-1 综合', 'CCTV-6 电影', '湖南卫视', '浙江卫视', '东方卫视', '江苏卫视'][i % 6] + (i > 5 ? ` ${i}` : ''),
      url: HLS_TEST,
      group: ['央视', '卫视', '地方'][i % 3],
      logo: undefined
    }))
  }
])
handle('live:favorites:list', () => [])
handle('live:favorites:toggle', () => true)
handle('live:channel:add', (c) => ({ ...c, id: 'x' }))
handle('live:sources:add', (p) => ({ ...p, id: 'x', enabled: true }))
handle('live:sources:update', (p) => p)
handle('live:sources:remove', () => true)
handle('subscription:import', () => ({ addedSources: [], addedLiveSources: [], skipped: 0 }))
handle('settings:get', () => settings)
handle('settings:update', (patch) => Object.assign(settings, patch))
handle('system:proxy-info', () => ({ base: 'http://127.0.0.1:18080' }))
handle('system:version', () => '0.4.0')
handle('system:cache-stats', () => ({ entries: 12, bytes: 284 * 1024, hits: 34, misses: 6 }))
handle('system:cache-clear', () => true)
handle('system:data-clear', () => true)
handle('system:openExternal', () => true)
handle('window:minimize', () => true)
handle('window:maximize', () => true)
handle('window:close', () => true)
handle('window:is-maximized', () => false)
handle('stealth:get', () => ({
  active: false,
  mode: null,
  template: settings.stealth.template,
  hotkeyStatus: { normal: true, panic: true },
  platformSupported: true
}))
handle('stealth:enter', () => true)
handle('stealth:hide', () => true)
handle('stealth:exit', () => true)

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

  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: true,
    frame: false,
    backgroundColor: '#07090F',
    webPreferences: {
      preload: path.join(__dirname, '..', 'out', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })
  await win.loadFile(path.join(__dirname, '..', 'out', 'renderer', 'index.html'))
  await win.webContents.executeJavaScript(
    "new Promise((resolve)=>{const t=setInterval(()=>{if(document.querySelector('nav')){clearInterval(t);resolve(true)}},100)})"
  )
  await sleep(1200)

  const go = async (hash, wait = 1800) => {
    await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`)
    await sleep(wait)
    await win.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0,0)")
  }
  const snap = async (name) => {
    // 去掉程序化点击留下的焦点环，截图更接近真实浏览状态
    await win.webContents.executeJavaScript(
      "document.activeElement && document.activeElement.blur && document.activeElement.blur()"
    )
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(OUT, name), image.toPNG())
    console.log('[ui]', name)
  }
  const clickText = async (text) => {
    return win.webContents.executeJavaScript(
      `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().includes(${JSON.stringify(text)}));if(b){b.click();return true}return false})()`,
      true
    )
  }
  const clickLabel = async (label) => {
    return win.webContents.executeJavaScript(
      `(()=>{const b=document.querySelector('[aria-label=${JSON.stringify(label)}]');if(b){b.click();return true}return false})()`,
      true
    )
  }
  const waitFor = async (selector, timeout = 25000) => {
    const ok = await win.webContents.executeJavaScript(
      `new Promise((resolve)=>{const started=Date.now();const t=setInterval(()=>{if(document.querySelector(${JSON.stringify(selector)})){clearInterval(t);resolve(true)}else if(Date.now()-started>${timeout}){clearInterval(t);resolve(false)}},150)})`
    )
    return ok
  }
  const waitForDataState = async (selector, attribute, timeout = 25000) => {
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
  const scrollMainTo = async (selector) => {
    await win.webContents.executeJavaScript(
      `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'start'})`
    )
    await sleep(500)
  }
  const playVideo = async () => {
    await win.webContents.executeJavaScript(
      `(()=>{const v=document.querySelector('video');if(!v)return false;try{const p=v.play();if(p&&p.catch)p.catch(()=>{})}catch(e){}return true})()`,
      true
    )
    await sleep(2800)
  }
  /** 跳到正片画面，避免截到测试流开头的黑场/编码信息 */
  const seekVideo = async (seconds) => {
    await win.webContents.executeJavaScript(
      `(()=>{const v=document.querySelector('video');if(!v)return false;try{v.currentTime=${seconds};return true}catch(e){return false}})()`
    )
    await sleep(1400)
  }
  /** Artplayer 的控制栏在鼠标移动后显示，截图前先模拟一次悬停 */
  const showPlayerControls = async () => {
    await win.webContents.executeJavaScript(
      `(()=>{
        const el = document.querySelector('.art-video-player') || document.querySelector('video')
        if (!el) return false
        for (let i = 0; i < 4; i++) {
          el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 700, clientY: 430 }))
          el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 700, clientY: 430 }))
        }
        return true
      })()`
    )
    await sleep(400)
  }

  // ==================== 影视 ====================
  await go('#/')
  await snap('01-home.png')

  await go('#/discover')
  await snap('02-discover.png')

  await go('#/search?q=仙逆')
  await snap('03-search.png')

  await go('#/detail/s1/100')
  await snap('04-detail.png')

  await clickText('切换来源')
  await sleep(900)
  await snap('05-detail-source-sheet.png')

  // 播放页（公开测试流，避免黑色错误态）
  await go('#/watch/s1/100?t=100', 2400)
  await playVideo()
  await seekVideo(100)
  await showPlayerControls()
  await snap('06-player.png')

  await clickText('选集')
  await sleep(800)
  await showPlayerControls()
  await snap('07-player-episodes.png')

  await go('#/live')
  await snap('08-live.png')

  // 直播播放页：sessionStorage 必须先写入
  await win.webContents.executeJavaScript(
    `sessionStorage.setItem('live-play', JSON.stringify({name:'CCTV-6 电影',url:${JSON.stringify(HLS_TEST)},group:'央视'}))`
  )
  await go('#/live-watch', 2400)
  await playVideo()
  await seekVideo(180)
  await showPlayerControls()
  await snap('09-live-player.png')

  await go('#/favorites')
  await snap('10-favorites.png')

  await go('#/history')
  await snap('11-history.png')

  await go('#/sources')
  await snap('12-sources.png')

  await go('#/settings')
  await snap('13-settings.png')

  await go('#/mine')
  await snap('14-mine.png')

  // ==================== 音乐 ====================
  await go('#/music')
  await snap('15-music-home.png')

  // 播放全部，展示播放中状态（MiniPlayer / 侧栏均衡器）
  await clickText('播放全部')
  await sleep(1500)
  await snap('16-music-home-playing.png')

  await go('#/music/library', 1400)
  await snap('17-music-library.png')

  // 收藏前 5 首并试听 3 首，让「收藏 / 最近」页有真实内容
  await win.webContents.executeJavaScript(
    `(()=>{
      const hearts = [...document.querySelectorAll('button[aria-label="收藏"]')].slice(0, 5)
      hearts.forEach((button) => button.click())
      return hearts.length
    })()`,
    true
  )
  await sleep(500)
  for (const title of ['SoundHelix Song 2', 'SoundHelix Song 3', 'SoundHelix Song 4']) {
    await win.webContents.executeJavaScript(
      `(()=>{
        const row = [...document.querySelectorAll('[role="button"]')].find((el) => el.textContent.includes(${JSON.stringify(title)}))
        if (row) { row.click(); return true }
        return false
      })()`,
      true
    )
    await sleep(700)
  }

  await go('#/music/library?tab=playlists', 1400)
  await snap('18-music-library-playlists.png')

  await go('#/music/library?tab=favorites', 1400)
  await snap('19-music-library-favorites.png')

  await go('#/music/library?tab=recent', 1400)
  await snap('20-music-library-recent.png')

  await go('#/music/playlist/builtin-daily', 1400)
  await snap('21-music-playlist-detail.png')

  await go('#/music/radio', 1400)
  await snap('22-music-radio.png')
  await waitForDataState('[data-radio-state]', 'data-radio-state')
  await scrollMainTo('[data-radio-state]')
  await snap('23-music-radio-directory.png')

  await go('#/music/discover?tab=flac', 1800)
  await waitForDataState('[data-online-tab="flac"] [data-online-state]', 'data-online-state')
  await sleep(600)
  await snap('24-music-discover-flac.png')

  await go('#/music/discover?tab=netease', 1800)
  await waitForDataState('[data-online-tab="netease"] [data-online-state]', 'data-online-state')
  await sleep(600)
  await snap('25-music-discover-netease.png')

  await go('#/music/now', 1600)
  await snap('30-music-now-playing.png')

  await clickLabel('播放队列')
  await sleep(900)
  await snap('31-music-queue-sheet.png')

  // ==================== 音乐弹层 ====================
  await go('#/music/library?tab=playlists', 1400)
  await clickText('新建歌单')
  await sleep(900)
  await snap('32-music-create-playlist-dialog.png')

  await go('#/music/library', 1400)
  await clickText('添加网络歌曲')
  await sleep(900)
  await snap('33-music-add-track-dialog.png')

  // ==================== 摸鱼伪装壳 ====================
  await go('#/', 1200)
  const enterDisguise = async (template) => {
    win.webContents.send('stealth:entered', { mode: 'disguise', template })
    const ready = await waitFor('.stealth-shell', 2500)
    if (!ready) console.log('[stealth] overlay did not appear:', template)
    await sleep(400)
  }
  const exitDisguise = async () => {
    win.webContents.send('stealth:exited')
    await waitFor('.stealth-shell', 1500)
    await sleep(300)
  }
  for (const template of ['excel', 'code', 'mail', 'doc']) {
    await enterDisguise(template)
    await snap(`34-stealth-${template}.png`)
    await exitDisguise()
  }

  app.quit()
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
