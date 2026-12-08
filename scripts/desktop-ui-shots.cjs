#!/usr/bin/env node
/**
 * 桌面端 UI 截图。
 * CMS / 播放数据使用离线 mock；在线发现与 Radio Browser 目录会访问真实公开接口，
 * 接口不可达时截图会保留可重试的错误态。
 * 用法：npx electron scripts/desktop-ui-shots.cjs
 * 输出：release/desktop-ui/*.png
 */
const { app, BrowserWindow, ipcMain, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.disableHardwareAcceleration()

const OUT = path.join(__dirname, '..', 'release', 'desktop-ui')
fs.mkdirSync(OUT, { recursive: true })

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

const svgBackdrop = (title, hue) =>
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},50%,26%)"/>
      <stop offset="1" stop-color="hsl(${(hue + 60) % 360},55%,8%)"/>
    </linearGradient>
    <radialGradient id="r" cx="0.7" cy="0.2" r="0.8">
      <stop offset="0" stop-color="hsla(${hue},95%,72%,0.5)"/>
      <stop offset="1" stop-color="hsla(${hue},95%,50%,0)"/>
    </radialGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#g)"/>
  <rect width="1600" height="900" fill="url(#r)"/>
  <text x="80" y="700" fill="rgba(255,255,255,0.08)" font-size="220" font-family="Microsoft YaHei, sans-serif" font-weight="800">${title
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')}</text>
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
handle('play:resolve', () => 'https://example.com/index.m3u8')
handle('favorites:list', () => favorites)
handle('favorites:toggle', () => true)
handle('history:list', () => history)
handle('history:get', (key) => history.find((h) => h.key === key) ?? null)
handle('history:upsert', (item) => ({ ...item, updatedAt: Date.now() }))
handle('history:remove', () => true)
handle('history:clear', () => true)
handle('live:sources:list', () => [])
handle('live:channels', () => [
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
  // 音乐模块使用 localStorage/IndexedDB，清空后截图才能稳定复现首次启动状态
  await session.defaultSession.clearStorageData({ storages: ['localstorage', 'indexeddb', 'cachestorage'] })
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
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

  const go = async (hash) => {
    await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`)
    await sleep(2000)
    await win.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0,0)")
  }
  const snap = async (name) => {
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(OUT, name), image.toPNG())
    console.log('[ui]', name)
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

  await go('#/discover?cat=movie')
  await snap('02-discover.png')

  await go('#/search?q=仙逆')
  await snap('03-search.png')

  await go('#/detail/s1/100')
  await snap('04-detail.png')

  await win.webContents.executeJavaScript(
    `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('切换来源'));b&&b.click()})()`
  )
  await sleep(800)
  await snap('05-detail-source-sheet.png')

  await go('#/favorites')
  await snap('06-favorites.png')

  await go('#/history')
  await snap('07-history.png')

  await go('#/live')
  await snap('08-live.png')

  await go('#/sources')
  await snap('09-sources.png')

  await go('#/settings')
  await snap('10-settings.png')

  await go('#/')
  await sleep(400)
  await snap('11-home-final.png')

  // ---- 音乐模块 ----
  await go('#/music')
  await snap('30-music-home.png')

  // 用真实点击触发播放（userGesture=true 避免自动播放策略拦截）
  await win.webContents.executeJavaScript(
    `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('播放全部'));b&&b.click()})()`,
    true
  )
  await sleep(1600)
  await snap('31-music-home-playing.png')

  await go('#/music/library')
  await snap('32-music-library.png')

  await go('#/music/library?tab=playlists')
  await snap('33-music-playlists.png')

  await go('#/music/radio')
  await snap('34-music-radio.png')

  // 全球电台目录（滚动到目录区，等待真实接口返回）
  await waitForDataState('[data-radio-state]', 'data-radio-state')
  await win.webContents.executeJavaScript(
    "document.querySelector('[data-radio-state]')?.scrollIntoView({block:'start'})"
  )
  await sleep(500)
  await snap('38-music-radio-directory.png')

  // 在线发现：Audius 全曲 + Apple 官方试听
  await go('#/music/discover')
  await waitForDataState('[data-online-state]', 'data-online-state')
  await sleep(500)
  await snap('39-music-discover.png')

  // 旧的 Apple / Openverse / Archive / Wikimedia 标签已下线，截图只覆盖当前在线发现。

  await go('#/music/now')
  await sleep(1200)
  await snap('35-music-now.png')

  await go('#/')

  // ---- 多窗口尺寸：验证任意缩放下的自适应 ----
  const checkOverflow = async (label) => {
    const info = await win.webContents.executeJavaScript(`(() => {
      const main = document.querySelector('main')
      if (!main) return null
      const bound = main.getBoundingClientRect()
      const bad = []
      for (const el of main.querySelectorAll('*')) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.right > bound.right + 1) {
          bad.push((el.className && String(el.className).slice(0, 60)) || el.tagName)
        }
      }
      return { clientWidth: main.clientWidth, scrollWidth: main.scrollWidth, overflow: bad.slice(0, 6) }
    })()`)
    console.log(`[layout] ${label}`, JSON.stringify(info))
  }

  const resize = async (width, height) => {
    // 大尺寸截图后窗口可能被系统最大化，setSize 不会自动还原
    if (win.isMaximized()) win.unmaximize()
    win.setSize(width, height)
    await sleep(500)
    await win.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0,0)")
  }

  const sizes = [
    [1100, 760],
    [900, 640],
    [720, 520],
    [560, 420],
    [480, 360],
    [400, 300]
  ]

  for (const [w, h] of sizes) {
    await resize(w, h)
    await go('#/')
    await checkOverflow(`home ${w}x${h}`)
    await snap(`12-home-${w}x${h}.png`)
  }

  await resize(720, 520)
  await go('#/sources')
  await checkOverflow('sources 720x520')
  await snap('13-sources-720x520.png')

  await resize(560, 420)
  await go('#/sources')
  await checkOverflow('sources 560x420')
  await snap('14-sources-560x420.png')

  await resize(560, 420)
  await go('#/detail/s1/100')
  await checkOverflow('detail 560x420')
  await snap('15-detail-560x420.png')

  await resize(480, 360)
  await go('#/detail/s1/100')
  await checkOverflow('detail 480x360')
  await snap('16-detail-480x360.png')

  // 播放页选集面板：窄窗下应为右侧浮层而非挤压视频区
  await resize(900, 640)
  await go('#/watch/s1/100')
  await win.webContents.executeJavaScript(
    `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('选集'));b&&b.click()})()`
  )
  await sleep(600)
  await checkOverflow('player 900x640')
  await snap('17-player-900x640.png')

  await resize(480, 360)
  await go('#/search?q=仙逆')
  await checkOverflow('search 480x360')
  await snap('18-search-480x360.png')

  await go('#/live')
  await checkOverflow('live 480x360')
  await snap('19-live-480x360.png')

  await go('#/history')
  await checkOverflow('history 480x360')
  await snap('20-history-480x360.png')

  await resize(400, 300)
  await go('#/discover?cat=movie')
  await checkOverflow('discover 400x300')
  await snap('21-discover-400x300.png')

  await go('#/sources')
  await checkOverflow('sources 400x300')
  await snap('22-sources-400x300.png')

  await go('#/settings')
  await checkOverflow('settings 400x300')
  await snap('23-settings-400x300.png')

  await go('#/music')
  await checkOverflow('music 400x300')
  await snap('36-music-home-400x300.png')

  await go('#/music/now')
  await sleep(500)
  await snap('37-music-now-400x300.png')

  await go('#/music/discover')
  await sleep(1500)
  await checkOverflow('music discover 400x300')
  await snap('45-music-discover-400x300.png')

  await resize(1920, 1080)
  await go('#/')
  await checkOverflow('home 1920x1080')
  await snap('24-home-1920x1080.png')

  // ---- 摸鱼模式伪装壳（通过真实的 stealth:entered 事件驱动） ----
  const enterDisguise = async (template) => {
    win.webContents.send('stealth:entered', { mode: 'disguise', template })
    // 等伪装层真正挂载，避免第一次切换时截到旧页面
    const ready = await win.webContents.executeJavaScript(
      `new Promise((resolve)=>{
        const started = Date.now()
        const timer = setInterval(() => {
          if (document.querySelector('.stealth-shell')) {
            clearInterval(timer); resolve(true)
          } else if (Date.now() - started > 2500) {
            clearInterval(timer); resolve(false)
          }
        }, 50)
      })`
    )
    if (!ready) console.log('[stealth] overlay did not appear:', template)
    await sleep(350)
  }
  const exitDisguise = async () => {
    win.webContents.send('stealth:exited')
    await win.webContents.executeJavaScript(
      `new Promise((resolve)=>{
        const started = Date.now()
        const timer = setInterval(() => {
          if (!document.querySelector('.stealth-shell')) {
            clearInterval(timer); resolve(true)
          } else if (Date.now() - started > 1500) {
            clearInterval(timer); resolve(false)
          }
        }, 50)
      })`
    )
    await sleep(250)
  }

  await resize(1360, 860)
  await go('#/')
  for (const template of ['excel', 'code', 'mail', 'doc']) {
    await enterDisguise(template)
    await snap(`25-stealth-${template}.png`)
    await exitDisguise()
  }

  await resize(400, 300)
  await enterDisguise('excel')
  await snap('26-stealth-excel-400x300.png')
  await exitDisguise()
  await enterDisguise('code')
  await snap('27-stealth-code-400x300.png')
  await exitDisguise()

  await resize(760, 560)
  await enterDisguise('mail')
  await snap('28-stealth-mail-760x560.png')
  await exitDisguise()
  await enterDisguise('doc')
  await snap('29-stealth-doc-760x560.png')
  await exitDisguise()

  app.quit()
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
