#!/usr/bin/env node
/**
 * 安卓端页面截图（复用已安装的 debug 包与 WebView CDP）。
 * 用法：node scripts/android-ui-shots.cjs [--distribution=legacy|github]
 */
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const OUT = path.join(__dirname, '..', 'release', 'android-ui')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const adb = (args) => execFileSync('adb', args, { maxBuffer: 128 * 1024 * 1024 })
const adbText = (args) => execFileSync('adb', args, { encoding: 'utf8' }).trim()

function shot(name) {
  try {
    const xml = adbText(['shell', 'uiautomator dump /sdcard/ui.xml; cat /sdcard/ui.xml'])
    if (/isn't responding|无响应/.test(xml)) {
      const m = xml.match(/text="Wait"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
      if (m) {
        adb(['shell', 'input', 'tap', String(Math.round((+m[1] + +m[3]) / 2)), String(Math.round((+m[2] + +m[4]) / 2))])
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900)
      }
    }
  } catch {}
  fs.writeFileSync(path.join(OUT, name), adb(['exec-out', 'screencap', '-p']))
  console.log('[ui]', name)
}

async function main() {
  const { extractDistribution } = await import('./release-targets.mjs')
  const { distribution, args } = extractDistribution(process.argv.slice(2))
  const usage = '用法：node scripts/android-ui-shots.cjs [--distribution=legacy|github]'
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage)
    return
  }
  if (args.length !== 0) throw new Error(usage)
  const PKG = distribution.applicationId
  const ACTIVITY = `${PKG}/com.libretv.mobile.MainActivity`
  fs.mkdirSync(OUT, { recursive: true })
  console.log(`[ui] 发行目标: ${distribution.name}; 包名: ${PKG}`)
  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  await sleep(4000)
  const pid = adbText(['shell', 'pidof', PKG])
  adb(['forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`])

  let page
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9222/json/list')).json()
      page = list.find((p) => p.url.includes('assets/web/index.html'))
      if (page) break
    } catch {}
    await sleep(700)
  }
  if (!page) throw new Error('未找到 WebView 调试页面')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    }
  }
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
    return r.result?.value
  }
  const waitText = async (text, timeout = 60000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (await evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`)) return true
      await sleep(900)
    }
    return false
  }
  const go = async (hash, waitFor) => {
    await evaluate(`location.hash = ${JSON.stringify(hash)}`)
    if (waitFor) await waitText(waitFor)
    await sleep(1400)
  }

  let history = []
  try {
    history = JSON.parse(adbText(['shell', 'run-as', PKG, 'cat', 'files/libretv-data.json'])).history || []
  } catch {}

  await go('#/', '最新更新')
  shot('01-home.png')

  await go('#/discover?cat=movie', '已加载')
  shot('02-discover.png')

  await go('#/search?q=仙逆', '聚合到')
  shot('03-search.png')

  if (history[0]) {
    await go(`#/detail/${history[0].sourceId}/${history[0].vodId}`, '播放线路')
    shot('04-detail.png')
  }

  await go('#/history', '观看历史')
  shot('05-history.png')

  await go('#/sources', '源管理')
  shot('06-sources.png')

  await go('#/mine', '快捷功能')
  shot('07-mine.png')

  await go('#/settings', '外观')
  shot('08-settings.png')

  await go('#/live', '频道')
  shot('09-live.png')

  ws.close()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
