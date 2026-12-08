/**
 * Offline Android Web UI contract smoke in a desktop Electron host, NOT device/WebView E2E.
 * Uses the existing android assets build and a synthetic NativeBridge; no real sources.
 * Run: node scripts/android-web-smoke.cjs (uses the installed Electron, never downloads it).
 * Gate checks: --fault=search-response | --fault=source-update | --fault=search-timeout
 * Every injected fault must exit nonzero. No screenshots or repository reports are written.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { fileURLToPath } = require('node:url')

const ROOT = path.resolve(__dirname, '..')
const BUILD = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'web')
const STEP_MS = 8000
const HOST_MS = 40000
const PROCESS_MS = 45000
const PROFILE_ARG = '--android-web-smoke-profile='
const profileArg = process.argv.find((arg) => arg.startsWith(PROFILE_ARG))
const faultArg = process.argv.find((arg) => arg.startsWith('--fault='))
const fault = faultArg?.slice('--fault='.length) ?? ''
const faults = ['', 'search-response', 'source-update', 'search-timeout']

// Set these BEFORE ready, including when invoked with `electron script.cjs`.
function isolate(app, root) {
  for (const name of ['userData', 'sessionData', 'logs', 'crashDumps']) {
    const dir = path.join(root, name)
    fs.mkdirSync(dir, { recursive: true })
    app.setPath(name, dir)
  }
  app.setAppLogsPath(path.join(root, 'logs'))
  app.commandLine.appendSwitch('user-data-dir', path.join(root, 'userData'))
  app.commandLine.appendSwitch('disable-background-networking')
  app.commandLine.appendSwitch('disable-component-update')
  app.commandLine.appendSwitch('no-pings')
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
  app.disableHardwareAcceleration()
}

// A separate supervisor bounds even host startup/hangs and removes the profile AFTER exit.
function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'libretv-android-web-smoke-'))
  const launcherApp = process.versions.electron ? require('electron').app : null
  if (launcherApp) isolate(launcherApp, path.join(profile, 'launcher'))
  let child
  let timer
  let timedOut = false
  let finished = false
  async function finish(code, error) {
    if (finished) return
    finished = true
    clearTimeout(timer)
    if (error) console.error('[FAIL]', error.message)
    try {
      await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      console.log('[smoke] Temporary profile removed')
    } catch (err) {
      console.error('[FAIL] Cannot remove temporary profile:', profile, err.message)
      code = 1
    }
    if (launcherApp) launcherApp.exit(code)
    else process.exitCode = code
  }
  try {
    assert(faults.includes(fault), `Unknown fault: ${fault}`)
    const options = process.argv.slice(2)
    assert(options.every((arg) => arg === faultArg), 'Only --fault=<mode> is supported')
    const electron = launcherApp ? process.execPath : require(path.join(ROOT, 'node_modules', 'electron'))
    assert(fs.existsSync(electron), 'Installed Electron executable is missing; install it before running this test')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    child = spawn(electron, [
      `--user-data-dir=${path.join(profile, 'host', 'userData')}`,
      __filename,
      `${PROFILE_ARG}${path.join(profile, 'host')}`,
      ...options
    ], { env, stdio: 'inherit', windowsHide: true })
    timer = setTimeout(() => {
      timedOut = true
      console.error(`[FAIL] Electron process exceeded ${PROCESS_MS}ms hard deadline`)
      child.kill('SIGKILL')
    }, PROCESS_MS)
    child.once('error', (err) => void finish(1, err))
    child.once('close', (code, signal) => {
      const failed = timedOut || signal || code !== 0
      void finish(failed ? 1 : 0, failed ? new Error(`Electron host exited: code=${code}, signal=${signal}`) : null)
    })
  } catch (err) {
    void finish(1, err)
  }
}

async function smoke(profile) {
  const { app, BrowserWindow, session } = require('electron')
  isolate(app, profile)
  const hostErrors = []
  let win
  let last
  let finished = false
  function finish(error) {
    if (finished) return
    finished = true
    clearTimeout(deadline)
    if (error) {
      console.error('[FAIL]', error.stack || error)
      if (last) console.error('[state]', JSON.stringify({ hash: last.hash, text: last.text.slice(0, 1200), bridge: last.bridge }))
      if (hostErrors.length) console.error('[host]', JSON.stringify(hostErrors))
    } else {
      console.log('[PASS] Offline Android Web UI contract smoke (desktop Electron only; no device, WebView or signing claim)')
    }
    app.exit(error ? 1 : 0)
  }
  const deadline = setTimeout(() => finish(new Error(`Smoke exceeded ${HOST_MS}ms hard deadline`)), HOST_MS)
  app.on('window-all-closed', () => finish(new Error('Smoke window closed before completion')))
  try {
    assert(faults.includes(fault), `Unknown fault: ${fault}`)
    assert(fs.existsSync(path.join(BUILD, 'index.html')), 'Android Web build missing: run node scripts/build-android-web.mjs first')
    const buildRoot = fs.realpathSync(BUILD)
    await app.whenReady()
    const assets = new Set()
    function offline(ses) {
      ses.enableNetworkEmulation({ offline: true })
      ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      ses.setPermissionCheckHandler(() => false)
      ses.webRequest.onBeforeRequest((details, callback) => {
        let allowed = false
        try {
          const url = new URL(details.url)
          if (url.protocol === 'file:' && !url.host) {
            const insideBuild = (file) => {
              const relative = path.relative(buildRoot, file)
              return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
            }
            // Reject network shares/outside files before touching the filesystem; check symlinks too.
            const file = fileURLToPath(url)
            allowed = insideBuild(file) && insideBuild(fs.realpathSync(file))
            if (allowed) assets.add(path.relative(buildRoot, file))
          } else allowed = url.protocol === 'data:' || url.protocol === 'blob:'
        } catch { /* Missing/outside-build files also fail closed. */ }
        callback({ cancel: !allowed })
        if (!allowed) hostErrors.push(`Blocked non-fixture request: ${details.url}`)
      })
      ses.webRequest.onErrorOccurred((details) => hostErrors.push(`Resource failed: ${details.error} ${details.url}`))
    }
    offline(session.defaultSession)
    const ses = session.fromPartition(`android-web-smoke-${process.pid}`, { cache: false })
    offline(ses)
    win = new BrowserWindow({
      width: 390,
      height: 844,
      show: false,
      webPreferences: {
        session: ses,
        contextIsolation: false,
        sandbox: false,
        nodeIntegration: false,
        backgroundThrottling: false,
        preload: path.join(__dirname, 'fixture', 'android-web-smoke-preload.cjs'),
        additionalArguments: [`--android-web-smoke-fault=${fault}`]
      }
    })
    win.webContents.on('console-message', (event) => {
      // The unchanged build includes this unsupported-in-meta directive; it is not a JS error.
      if (event.message === "The Content Security Policy directive 'frame-ancestors' is ignored when delivered via a <meta> element.") return
      if (event.level === 'error') hostErrors.push(`Console: ${event.message}`)
    })
    win.webContents.on('preload-error', (_event, _file, error) => hostErrors.push(`Preload: ${error.message}`))
    win.webContents.on('render-process-gone', (_event, details) => finish(new Error(`Renderer gone: ${details.reason}`)))
    win.webContents.on('unresponsive', () => finish(new Error('Renderer unresponsive')))
    win.webContents.setWindowOpenHandler(({ url }) => {
      hostErrors.push(`Blocked window.open: ${url}`)
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      hostErrors.push(`Blocked navigation: ${url}`)
    })
    const evaluate = (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`)
    async function inspect() {
      last = await evaluate(() => ({
        platform: document.documentElement.dataset.platform,
        hash: location.hash,
        nav: [...document.querySelectorAll('nav a')].map((a) => [a.textContent.trim(), a.getAttribute('href')]),
        text: document.querySelector('main')?.innerText ?? '',
        cards: [...document.querySelectorAll('main .mobile-grid button > p')].map((p) => p.textContent.trim()),
        switches: [...document.querySelectorAll('main [role="switch"]')].map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-checked')]),
        bridge: window.__androidWebSmoke?.snapshot()
      }))
      assert.equal(hostErrors.length, 0, hostErrors.join('\n'))
      assert(last.bridge, 'Fixture preload did not run')
      assert.deepEqual(last.bridge.failures, [], 'Bridge/renderer errors')
      return last
    }
    async function waitFor(label, predicate) {
      const end = Date.now() + STEP_MS
      do {
        const state = await inspect()
        if (predicate(state)) return state
        await new Promise((resolve) => setTimeout(resolve, 50))
      } while (Date.now() < end)
      throw new Error(`Timed out after ${STEP_MS}ms: ${label}`)
    }
    async function click(selector, text) {
      await evaluate((selector, text) => {
        const matches = [...document.querySelectorAll(selector)].filter((el) => text == null || el.textContent.trim() === text)
        if (matches.length !== 1 || matches[0].disabled) throw new Error(`Expected one enabled control: ${selector} ${text ?? ''}; got ${matches.length}`)
        matches[0].scrollIntoView({ block: 'center' })
        matches[0].click()
      }, selector, text)
    }
    const calls = (state, method) => state.bridge.calls.filter((call) => call.method === method)
    const switchValue = (state, name) => state.switches.find(([label]) => label === `启用 ${name}`)?.[1]
    const sourceName = '离线夹具源一'
    const keyword = '离线合约'
    await win.loadFile(path.join(buildRoot, 'index.html'))
    let state = await waitFor('nonempty home and app.ready', (s) => s.text.includes('离线首页影片') && calls(s, 'app.ready').some((c) => c.replied))
    assert.equal(state.platform, 'android')
    assert.deepEqual(state.nav, [['首页', '#/'], ['发现', '#/discover'], ['直播', '#/live'], ['音乐', '#/music'], ['我的', '#/mine']])
    assert(state.bridge.sessions > 0, 'Android postMessage session handshake missing')
    assert(calls(state, 'vod.home').some((call) => call.args.force === false && call.replied), 'Home must use vod.home({force:false})')
    assert(state.text.includes('离线首页榜单'), 'Home row missing')
    assert(!state.text.includes('首页内容加载失败'), 'Home rendered an error state')
    console.log('[PASS] Android platform, five navigation destinations and nonempty fixture home')

    await click('main button[aria-label="搜索"]')
    await waitFor('search input', (s) => s.hash === '#/search' && s.text.includes('大家都在搜'))
    await evaluate((keyword) => {
      const input = document.querySelector('main input[enterkeyhint="search"]')
      if (!input) throw new Error('Search input missing')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, keyword)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, keyword)
    await click('main button', '搜索')
    state = await waitFor('page 1 search result card and source statistics', (s) => s.cards.includes('离线搜索影片一') && s.text.includes('2/2 个源响应'))
    assert.deepEqual(calls(state, 'vod.searchPage').map((call) => ({ keyword: call.args.keyword, page: call.args.page })), [{ keyword, page: 1 }])
    assert(calls(state, 'vod.searchPage').every((call) => /^[\w-]{1,128}$/.test(call.args.requestId)), 'Search must identify requests for cancellation')
    assert.equal(calls(state, 'vod.search').length, 0, 'Legacy vod.search must not satisfy this test')
    await click('main button', '加载更多')
    state = await waitFor('page 2 merged search results', (s) => s.cards.length === 2 && s.cards.includes('离线搜索影片二'))
    assert.deepEqual(state.cards, ['离线搜索影片一', '离线搜索影片二'])
    assert.deepEqual(calls(state, 'vod.searchPage').map((call) => ({ keyword: call.args.keyword, page: call.args.page })), [{ keyword, page: 1 }, { keyword, page: 2 }])
    assert(!state.text.includes('加载更多'), 'Known final page must stop pagination')
    console.log('[PASS] Search UI submits cancellable page requests, renders items/stats and stops after page 2')

    async function openSources() {
      await click('nav a[href="#/mine"]')
      await waitFor('source management entry', (s) => s.hash === '#/mine' && s.text.includes('打开源管理'))
      await click('main a[href="#/sources"]', '打开源管理')
      return waitFor('source management switches', (s) => s.hash === '#/sources' && s.switches.length === 2)
    }
    state = await openSources()
    assert.equal(switchValue(state, sourceName), 'true')
    await click(`main [role="switch"][aria-label="启用 ${sourceName}"]`)
    state = await waitFor('source update callback and disabled switch', (s) => calls(s, 'sources.update').some((c) => c.replied) && switchValue(s, sourceName) === 'false')
    assert.deepEqual(calls(state, 'sources.update').map((call) => call.args), [{ id: 'offline-vod-1', enabled: false }])
    const reads = calls(state, 'sources.list').length
    await click('nav a[href="#/"]')
    await waitFor('return home', (s) => s.hash === '#/' && s.text.includes('离线首页影片'))
    state = await openSources()
    assert(calls(state, 'sources.list').length > reads, 'Source state was not reread')
    assert.equal(switchValue(state, sourceName), 'false', 'Source change must survive a page remount, not just optimistic UI')
    assert.deepEqual(state.bridge.sources.map((source) => source.enabled), [false, true], 'Only the selected fixture source must change')
    assert.equal(switchValue(state, '离线夹具源二'), 'true')
    assert.equal(state.bridge.pending, 0, 'Unanswered fixture calls')
    assert([...assets].some((asset) => asset.endsWith('.js')) && [...assets].some((asset) => asset.endsWith('.css')), 'Built JS/CSS were not loaded')
    console.log('[PASS] Source switch updates the bridge and survives leaving/reopening source management')
    finish()
  } catch (err) {
    finish(err)
  }
}

if (process.versions.electron && profileArg) {
  smoke(profileArg.slice(PROFILE_ARG.length)).catch((err) => {
    console.error('[FAIL]', err.stack || err)
    require('electron').app.exit(1)
  })
} else launch()
