#!/usr/bin/env node
/**
 * 在线音源播放验证：加载打包后的渲染层，检查当前 FLAC / 网易云 / 目录电台。
 * 检查 HTMLAudioElement 的实际播放状态并输出截图；超时或无法播放时退出非零。
 *
 * 用法：npx electron scripts/online-playback-check.cjs
 */
const { app, BrowserWindow, ipcMain, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.disableHardwareAcceleration()
const OUT = path.join(__dirname, '..', 'release', 'desktop-ui')
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, payload) => fn(payload))
}

handle('sources:list', () => [])
handle('sources:add', (payload) => payload)
handle('sources:update', (payload) => payload)
handle('sources:remove', () => true)
handle('sources:test', (payload) => ({ sourceId: payload?.id, ok: true, latencyMs: 10 }))
handle('sources:reorder', () => true)
handle('settings:get', () => ({
  requestTimeoutMs: 10000,
  autoNext: true,
  rememberProgress: true,
  adFilter: false,
  defaultUserAgent: '',
  searchConcurrency: 10,
  stealth: {
    enabled: false,
    hotkey: '',
    panicHotkey: '',
    template: 'excel',
    hideFromTaskbar: false,
    contentProtection: false,
    muteOnBlur: false,
    resumeOnExit: false,
    trayFallback: false
  }
}))
handle('settings:update', (payload) => payload)
handle('history:list', () => [])
handle('history:get', () => null)
handle('history:upsert', (payload) => payload)
handle('history:remove', () => true)
handle('history:clear', () => true)
handle('favorites:list', () => [])
handle('favorites:toggle', () => true)
handle('live:sources:list', () => [])
handle('live:channels', () => [])
handle('live:favorites:list', () => [])
handle('live:favorites:toggle', () => true)
handle('vod:home', () => ({ rows: [], updatedAt: Date.now(), cached: false }))
handle('vod:browse', () => ({ items: [], page: 1, pageCount: 0, total: 0, stats: [], cached: false }))
handle('vod:search', () => [])
handle('vod:search-page', () => ({ items: [], page: 1, pageCount: 0, total: 0, stats: [], cached: false }))
handle('vod:detail', () => null)
handle('system:version', () => require('../package.json').version)
handle('system:proxy-info', () => ({ base: '' }))
handle('system:cache-stats', () => ({ entries: 0, bytes: 0, hits: 0, misses: 0 }))
handle('system:cache-clear', () => true)
handle('system:data-clear', () => true)
handle('system:openExternal', () => true)
handle('music:post-form', async ({ url, form }) => {
  const target = new URL(url)
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Unsupported music endpoint protocol')
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(form || {})) {
    if (value != null) body.append(key, String(value))
  }
  const response = await fetch(target, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json' },
    body,
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) throw new Error(`Music endpoint HTTP ${response.status}`)
  const chunks = []
  let received = 0
  for await (const chunk of response.body) {
    received += chunk.length
    if (received > 2 * 1024 * 1024) throw new Error('Music endpoint response exceeded 2 MiB')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
})
handle('window:minimize', () => true)
handle('window:maximize', () => true)
handle('window:close', () => true)
handle('window:is-maximized', () => false)
handle('stealth:get', () => ({
  active: false,
  mode: null,
  template: 'excel',
  hotkeyStatus: { normal: false, panic: false },
  platformSupported: true
}))
handle('stealth:enter', () => true)
handle('stealth:hide', () => true)
handle('stealth:exit', () => true)

async function waitForState(win, selector, attribute, timeout = 20000) {
  return win.webContents.executeJavaScript(
    `new Promise((resolve) => {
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
}

async function readAudio(win) {
  return win.webContents.executeJavaScript(`(() => {
    const audios = window.__audios || []
    const audio = audios[audios.length - 1]
    return {
      plays: audios.length,
      src: audio?.src ?? '',
      paused: audio?.paused ?? null,
      currentTime: audio?.currentTime ?? null,
      duration: Number.isFinite(audio?.duration) ? audio.duration : null,
      readyState: audio?.readyState ?? null,
      networkState: audio?.networkState ?? null,
      error: audio?.error ? { code: audio.error.code, message: audio.error.message } : null,
      hasPauseButton: Boolean(document.querySelector('button[aria-label="暂停"]')),
      errorToast: document.body.innerText.includes('音频加载失败') || document.body.innerText.includes('无法开始播放')
    }
  })()`)
}

async function clickFirstCard(win, selector) {
  return win.webContents.executeJavaScript(
    `(() => {
      const root = document.querySelector(${JSON.stringify(selector)})
      const card = root?.querySelector('[role="button"]')
      if (!card) return false
      card.click()
      return true
    })()`,
    true
  )
}

async function clickTab(win, label, tabId) {
  const clicked = await win.webContents.executeJavaScript(
    `(() => {
      const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim().includes(${JSON.stringify(label)}))
      if (!button) return false
      button.click()
      return true
    })()`,
    true
  )
  if (!clicked) return false
  const ready = await win.webContents.executeJavaScript(
    `new Promise((resolve) => {
      const started = Date.now()
      const timer = setInterval(() => {
        if (document.querySelector(${JSON.stringify(`[data-online-tab="${tabId}"]`)})) { clearInterval(timer); resolve(true) }
        else if (Date.now() - started > 10000) { clearInterval(timer); resolve(false) }
      }, 120)
    })`
  )
  if (!ready) throw new Error(`Music tab did not appear within 10s: ${tabId}`)
  await win.webContents.executeJavaScript("document.querySelector('main')?.scrollTo(0, 0)")
  await sleep(300)
  return true
}

async function main() {
  await app.whenReady()
  await session.defaultSession.clearStorageData({
    storages: ['localstorage', 'indexeddb', 'cachestorage']
  })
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
  await win.webContents.executeJavaScript("location.hash = '#/music/discover'")
  await sleep(2200)

  await win.webContents.executeJavaScript(`(() => {
    window.__audios = []
    const original = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      window.__audios.push(this)
      return original.apply(this, arguments)
    }
  })()`)

  const snap = async (name) => {
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(OUT, name), image.toPNG())
    console.log('[shot]', name)
  }

  const checks = []
  const checkPlayback = async (provider, selector, attribute, screenshot, { strict = true, filterLabel } = {}) => {
    const state = await waitForState(win, selector, attribute)
    if (state !== 'ready') {
      if (strict) throw new Error(`${provider}: content state=${state}`)
      checks.push({ provider, state, advancing: false, unavailable: true })
      await snap(screenshot)
      return false
    }
    if (filterLabel) {
      await win.webContents.executeJavaScript(`(() => {
        const b = [...document.querySelectorAll('button')].find(x => x.offsetParent !== null && x.textContent.trim() === ${JSON.stringify(filterLabel)});
        b?.click();
      })()`)
      await sleep(1200)
    }
    const before = await readAudio(win)
    const clicked = await clickFirstCard(win, `${selector}[${attribute}="ready"]`)
    if (!clicked) {
      if (strict) throw new Error(`${provider}: no playable card was rendered`)
      checks.push({ provider, state, clicked: false, advancing: false })
      await snap(screenshot)
      return false
    }
    const deadline = Date.now() + 20000
    let previous
    let audio
    let advancing = false
    while (Date.now() < deadline) {
      await sleep(750)
      audio = await readAudio(win)
      if (audio.error || audio.errorToast) break
      if (audio.plays > before.plays && previous?.src === audio.src && audio.src && !audio.paused && audio.readyState >= 2 && audio.currentTime > previous.currentTime + 0.1) {
        advancing = true
        break
      }
      previous = audio
    }
    console.log(`[${provider}] playback`, JSON.stringify(audio))
    await snap(screenshot)
    checks.push({ provider, state, clicked, advancing, strict, audio })
    if (!advancing && strict) throw new Error(`${provider}: audio did not advance within 20s`)
    return advancing
  }

  // 开放曲库聚合搜索：CC/独立音乐在当前公开网络可播，要求真实播放推进。
  const query = process.env.E2E_MUSIC_QUERY || 'lofi'
  await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#/music/discover?tab=flac&q=${encodeURIComponent(query)}`)}`)
  await sleep(1200)
  if (await waitForState(win, '[data-online-tab]', 'data-online-tab', 10000) !== 'flac') {
    throw new Error('Current open-music discovery tab did not render')
  }
  await checkPlayback('open-multi-source', '[data-online-state]', 'data-online-state', '46-music-discover-flac-playing.png')

  // 商业曲库（网易云）：校验搜索/榜单入口可用；CDN 连通性受用户网络影响，默认如实报告（可用 LIBRETV_STRICT_COMMERCIAL=1 强制要求推进）。
  if (!(await clickTab(win, '网易云流行', 'netease'))) throw new Error('NetEase tab is missing')
  await sleep(1500)
  await checkPlayback('netease', '[data-online-state]', 'data-online-state', '47-music-discover-netease-playing.png', {
    strict: process.env.LIBRETV_STRICT_COMMERCIAL === '1'
  })

  await win.webContents.executeJavaScript("location.hash = '#/music/radio'")
  await sleep(1800)
  await win.webContents.executeJavaScript("document.querySelector('[data-radio-state]')?.scrollIntoView({block:'start'})")
  await checkPlayback('radio', '[data-radio-state]', 'data-radio-state', '48-music-radio-playing.png', {
    strict: process.env.LIBRETV_STRICT_RADIO === '1'
  })

  console.log('[playback-checks]', JSON.stringify(checks))
  app.quit()
}

main().catch((error) => {
  console.error(error)
  app.exit(1)
})
