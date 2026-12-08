#!/usr/bin/env node
/**
 * 安卓模拟器 E2E（无第三方依赖）：
 *   1. 启动 App，截图首页 / 底部导航
 *   2. 通过 WebView CDP 读取 6 个 v3 默认源、测活、搜索「仙逆」
 *   3. 打开真实剧集 → ExoPlayer 原生播放 → 截图
 *   4. 返回后通过 run-as 读取 libretv-data.json，校验进度回写
 *
 * 前置：adb 可用、debug 包已安装并启动、模拟器已联网。
 * 用法：node scripts/android-e2e.cjs [输出目录] [--distribution=legacy|github]
 */
const { execFileSync, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const http = require('node:http')
const net = require('node:net')
const fs = require('node:fs')
const path = require('node:path')

let OUT
let PKG
let ACTIVITY
let PLAYER_ACTIVITY
const SERIAL = process.env.ANDROID_SERIAL || ''
const KEYWORD = process.env.E2E_KEYWORD || '仙逆'

const log = (...a) => console.log('[e2e]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function adb(args, opts = {}) {
  const full = SERIAL ? ['-s', SERIAL, ...args] : args
  return execFileSync('adb', full, { maxBuffer: 128 * 1024 * 1024, ...opts })
}
function adbText(args) {
  return adb(args, { encoding: 'utf8' }).trim()
}
function hasPlayerActivity(text) {
  // dumpsys shortens the class only when its namespace matches the legacy applicationId.
  return text.includes(PLAYER_ACTIVITY) ||
    (PKG === 'com.libretv.mobile' && text.includes('com.libretv.mobile/.PlayerActivity'))
}
async function waitFor(label, fn, timeoutMs = 60000, interval = 1000) {
  const started = Date.now()
  let lastErr
  while (Date.now() - started < timeoutMs) {
    try {
      const v = await fn()
      if (v) return v
    } catch (e) {
      lastErr = e
    }
    await sleep(interval)
  }
  throw new Error(`等待超时: ${label}${lastErr ? ` (${lastErr.message})` : ''}`)
}
function syncSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** 低配模拟器常弹 “System UI isn't responding”，截图前先点 Wait 清掉 */
function dismissAnrDialog() {
  try {
    adb(['shell', 'uiautomator', 'dump', '/sdcard/ui.xml'])
    const xml = adbText(['shell', 'cat', '/sdcard/ui.xml'])
    if (!/isn't responding|无响应/i.test(xml)) return
    const m =
      xml.match(/text="Wait"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) ||
      xml.match(/text="等待"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    if (!m) return
    const x = Math.round((Number(m[1]) + Number(m[3])) / 2)
    const y = Math.round((Number(m[2]) + Number(m[4])) / 2)
    adb(['shell', 'input', 'tap', String(x), String(y)])
    syncSleep(900)
  } catch {
    /* 没有弹层时忽略 */
  }
}

function shot(name) {
  dismissAnrDialog()
  const p = path.join(OUT, name)
  fs.writeFileSync(p, adb(['exec-out', 'screencap', '-p']))
  log('截图', p)
  return p
}

// ---------------- 极简 WebSocket 客户端（CDP 用） ----------------
class WsClient {
  constructor(url) {
    this.url = new URL(url)
    this.id = 0
    this.pending = new Map()
    this.buf = Buffer.alloc(0)
    this.fragOpcode = 0
    this.fragParts = []
    this.sock = null
    this.onEvent = null
  }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64')
      const sock = net.connect(Number(this.url.port || 80), this.url.hostname)
      this.sock = sock
      let handshake = Buffer.alloc(0)
      let upgraded = false
      sock.on('error', reject)
      sock.on('connect', () => {
        sock.write(
          `GET ${this.url.pathname}${this.url.search} HTTP/1.1\r\n` +
            `Host: ${this.url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
        )
      })
      sock.on('data', (chunk) => {
        if (!upgraded) {
          handshake = Buffer.concat([handshake, chunk])
          const idx = handshake.indexOf('\r\n\r\n')
          if (idx === -1) return
          const head = handshake.subarray(0, idx).toString('latin1')
          if (!/^HTTP\/1\.1 101/i.test(head)) return reject(new Error(`WebSocket 握手失败: ${head.split('\r\n')[0]}`))
          upgraded = true
          this.buf = handshake.subarray(idx + 4)
          resolve()
          this._drain()
          return
        }
        this.buf = Buffer.concat([this.buf, chunk])
        this._drain()
      })
      sock.on('close', () => {
        for (const { reject: rj } of this.pending.values()) rj(new Error('WebSocket 已关闭'))
        this.pending.clear()
      })
    })
  }
  _frame(opcode, payload) {
    const mask = crypto.randomBytes(4)
    const len = payload.length
    let header
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | len])
    } else if (len < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    const masked = Buffer.alloc(len)
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3]
    return Buffer.concat([header, mask, masked])
  }
  sendRaw(obj) {
    this.sock.write(this._frame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')))
  }
  call(method, params = {}, timeoutMs = 45000) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 超时: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v) },
        reject: (e) => { clearTimeout(timer); reject(e) }
      })
      this.sendRaw({ id, method, params })
    })
  }
  _drain() {
    for (;;) {
      if (this.buf.length < 2) return
      const b0 = this.buf[0]
      const b1 = this.buf[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      let len = b1 & 0x7f
      let off = 2
      if (len === 126) {
        if (this.buf.length < 4) return
        len = this.buf.readUInt16BE(2)
        off = 4
      } else if (len === 127) {
        if (this.buf.length < 10) return
        len = Number(this.buf.readBigUInt64BE(2))
        off = 10
      }
      const masked = (b1 & 0x80) !== 0
      const maskOff = off
      if (masked) off += 4
      if (this.buf.length < off + len) return
      let payload = this.buf.subarray(off, off + len)
      if (masked) {
        const mask = this.buf.subarray(maskOff, maskOff + 4)
        payload = Buffer.from(payload)
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
      }
      this.buf = this.buf.subarray(off + len)
      if (opcode === 0x8) {
        this.sock.end()
        return
      }
      if (opcode === 0x9) {
        this.sock.write(this._frame(0xa, payload))
        continue
      }
      if (opcode === 0x0) {
        this.fragParts.push(payload)
        if (!fin) continue
        const full = Buffer.concat(this.fragParts)
        this.fragParts = []
        const op = this.fragOpcode
        this.fragOpcode = 0
        this._message(op, full)
        continue
      }
      if (!fin) {
        this.fragOpcode = opcode
        this.fragParts = [payload]
        continue
      }
      this._message(opcode, payload)
    }
  }
  _message(opcode, payload) {
    if (opcode !== 0x1) return
    let msg
    try {
      msg = JSON.parse(payload.toString('utf8'))
    } catch {
      return
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else resolve(msg.result)
    } else if (msg.method && this.onEvent) {
      this.onEvent(msg)
    }
  }
}

function httpJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = ''
        res.on('data', (c) => (data += c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(data))
          } catch (e) {
            reject(e)
          }
        })
      })
      .on('error', reject)
  })
}

// ---------------- 主流程 ----------------
async function main() {
  const { extractDistribution } = await import('./release-targets.mjs')
  const { distribution, args } = extractDistribution(process.argv.slice(2))
  const usage = '用法：node scripts/android-e2e.cjs [输出目录] [--distribution=legacy|github]'
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage)
    return
  }
  if (args.length > 1 || args.some((arg) => arg.startsWith('--'))) throw new Error(usage)
  OUT = path.resolve(args[0] || path.join(__dirname, '..', '.tmp', 'e2e'))
  PKG = distribution.applicationId
  ACTIVITY = `${PKG}/com.libretv.mobile.MainActivity`
  PLAYER_ACTIVITY = `${PKG}/com.libretv.mobile.PlayerActivity`
  fs.mkdirSync(OUT, { recursive: true })
  log(`发行目标: ${distribution.name}; 包名: ${PKG}`)
  log('等待设备…')
  adb(['wait-for-device'])
  await waitFor('系统启动完成', () => adbText(['shell', 'getprop', 'sys.boot_completed']) === '1', 180000, 2000)
  log('设备就绪:', adbText(['shell', 'getprop', 'ro.product.model']))

  // 确保 App 已安装并启动（E2E_RESET=1 时清空数据，保证默认源/历史初始状态）
  const installed = adbText(['shell', 'pm', 'list', 'packages', PKG]).includes(PKG)
  if (!installed) throw new Error(`未安装 ${PKG}，请先安装此发行目标的 Debug APK`)
  if (process.env.E2E_RESET === '1') adb(['shell', 'pm', 'clear', PKG])
  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  await sleep(2500)

  // 等 WebView 远程调试 socket
  const sockName = await waitFor(
    'WebView 调试 socket',
    () => {
      const pid = adbText(['shell', 'pidof', PKG])
      if (!pid) return null
      const unix = adbText(['shell', 'cat', '/proc/net/unix'])
      const name = `webview_devtools_remote_${pid}`
      return unix.includes(name) ? name : null
    },
    60000,
    1000
  )
  adb(['forward', 'tcp:9222', `localabstract:${sockName}`])
  const pages = await waitFor(
    'DevTools 页面列表',
    async () => {
      const list = await httpJson('http://127.0.0.1:9222/json/list')
      return list.find((p) => p.url.includes('assets/web/index.html')) ? list : null
    },
    30000,
    1000
  )
  const page = pages.find((p) => p.url.includes('assets/web/index.html'))
  log('CDP 页面:', page.url)

  const ws = new WsClient(page.webSocketDebuggerUrl)
  await ws.connect()
  await ws.call('Runtime.enable')
  const evaluate = async (expression, timeoutMs = 60000) => {
    const r = await ws.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    }, timeoutMs)
    if (r.exceptionDetails) {
      const d = r.exceptionDetails
      throw new Error(`JS 异常: ${d.text || ''} ${d.exception?.description || ''}`)
    }
    return r.result?.value
  }

  // 1. 界面加载完成
  await waitFor('React 界面', async () => (await evaluate('document.readyState')) === 'complete' && (await evaluate('typeof window.libretv === "object"')), 30000, 500)
  await sleep(1200)
  const platform = await evaluate('document.documentElement.dataset.platform || ""')
  const navLabels = await evaluate(`Array.from(document.querySelectorAll('nav a')).map(a=>a.textContent.trim()).filter(Boolean)`)
  log('platform =', platform, '| 底部导航 =', navLabels.join(' / '))
  if (platform !== 'android') throw new Error('未启用 android 平台标记')
  for (const label of ['首页', '发现', '直播', '音乐', '我的']) {
    if (!navLabels.includes(label)) throw new Error(`底部导航缺少: ${label}`)
  }
  await waitFor(
    '首页榜单/空状态',
    () => evaluate(`document.body.innerText.includes('热门电影') || document.body.innerText.includes('最新更新') || document.body.innerText.includes('剧集热播') || document.body.innerText.includes('暂时没有加载到内容')`),
    90000,
    1500
  )
  await sleep(800)
  shot('01-home.png')

  // 2. 默认源（JS 桥 → Kotlin Store）
  const sources = await evaluate('window.libretv.sources.list()')
  log('默认源:', sources.map((s) => s.name).join(' / '))
  if (sources.length === 0) throw new Error('默认源为空')
  await evaluate(`location.hash = '#/sources'`)
  await sleep(1500)
  shot('02-sources.png')

  // 2.1 发现页（真实分类浏览）
  await evaluate(`location.hash = '#/discover?cat=movie'`)
  await waitFor(
    '发现页内容',
    () => evaluate(`document.body.innerText.includes('已加载') || document.body.innerText.includes('没有加载到内容')`),
    90000,
    1500
  )
  await sleep(800)
  shot('02b-discover.png')

  // 3. 测活（真实网络）；源站波动只记录，不作为硬性失败条件
  for (const name of ['红牛资源', '光速资源']) {
    const src = sources.find((s) => s.name === name)
    if (!src) continue
    const t0 = Date.now()
    const r = await evaluate(`window.libretv.sources.test(${JSON.stringify(src.id)})`, 90000)
    log(`测活 ${name}: ok=${r.ok} latency=${r.latencyMs}ms ${r.error || ''} (${Date.now() - t0}ms)`)
  }

  // 4. 搜索真实关键词（UI 深链 → 自动搜索）；关键词在部分源无结果时不阻塞播放验证
  await evaluate(`location.hash = '#/search?q=' + encodeURIComponent(${JSON.stringify(KEYWORD)})`)
  await sleep(6000)
  shot('03-search.png')

  // 5. 从首页榜单里挑一个当前源真实可播的条目（避免固定关键词在部分源无结果）
  const home = await evaluate('window.libretv.vod.home({})', 120000)
  const homeCards = (home.rows || []).flatMap((r) => r.items || [])
  // 模拟器网络下红牛/光速/ikun 经常超时，优先挑已知可达的源
  const preferred = ['非凡API', '魔都资源', '创享资源']
  let card = homeCards.find((c) => (c.sources || []).some((s) => preferred.includes(s.sourceName)))
  if (!card) card = homeCards.find((c) => (c.sources || []).length > 0)
  if (!card) {
    const searchCards = await evaluate(`window.libretv.vod.search({ keyword: ${JSON.stringify(KEYWORD)} })`, 120000)
    card = searchCards[0]
  }
  if (!card) throw new Error('首页与聚合搜索都没有可用条目')
  const pick = card.sources.find((s) => preferred.includes(s.sourceName)) || card.sources[0]
  log(`选中: ${card.name} (${pick.sourceName}) sourceId=${pick.sourceId} vodId=${pick.vod.vod_id}`)

  // 5. 打开真实剧集 → 原生播放器
  const watchHash = `#/watch/${pick.sourceId}/${pick.vod.vod_id}?ep=0`

  /** 关掉可能挡住播放器的系统弹层：沉浸式 "Got it" 与 System UI ANR 对话框 */
  function dismissSystemOverlays() {
    try {
      adb(['shell', 'uiautomator', 'dump', '/sdcard/ui.xml'])
      const xml = adbText(['shell', 'cat', '/sdcard/ui.xml'])
      if (xml.includes('Got it')) {
        const m = xml.match(/text="Got it"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
        if (m) {
          const x = Math.round((Number(m[1]) + Number(m[3])) / 2)
          const y = Math.round((Number(m[2]) + Number(m[4])) / 2)
          adb(['shell', 'input', 'tap', String(x), String(y)])
          log('已关闭系统全屏提示', x, y)
        }
      }
      // 低内存模拟器偶发 System UI ANR：点 "Wait" 继续，避免其遮挡返回首页
      if (/isn't responding|无响应|Wait/i.test(xml)) {
        const w = xml.match(/text="Wait"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
        if (w) {
          const x = Math.round((Number(w[1]) + Number(w[3])) / 2)
          const y = Math.round((Number(w[2]) + Number(w[4])) / 2)
          adb(['shell', 'input', 'tap', String(x), String(y)])
          log('已关闭系统 ANR 弹窗（Wait）', x, y)
        }
      }
    } catch {
      /* 无提示时忽略 */
    }
  }

  function readHistory() {
    const data = adbText(['shell', 'run-as', PKG, 'cat', 'files/libretv-data.json'])
    const db = JSON.parse(data)
    return (db.history || []).find((h) => h.key === `${pick.sourceId}:${pick.vod.vod_id}`)
  }

  let lastFocus = ''
  let lastFatal = []

  async function playOnce(tag, waitMs) {
    // 先离开播放路由，确保二次进入时路由/守卫都会重新触发
    await evaluate(`location.hash = '#/'`)
    await sleep(700)
    await evaluate(`location.hash = ${JSON.stringify(watchHash)}`)
    await waitFor(
      'PlayerActivity 启动',
      () => hasPlayerActivity(adbText(['shell', 'dumpsys', 'activity', 'activities'])),
      60000,
      1000
    )
    log('原生播放器已启动，等待解码缓冲…')
    dismissSystemOverlays()
    await sleep(waitMs)
    dismissSystemOverlays()
    shot(`04-player${tag}.png`)

    // 快进手势：中心区域横向右滑（+约 73 秒），验证 seek 后能继续播放
    adb(['shell', 'input', 'swipe', '180', '640', '620', '640', '300'])
    log('已发送快进手势')
    await sleep(6000)
    shot(`04a-player${tag}-after-seek.png`)

    await sleep(8000)
    shot(`04b-player${tag}-later.png`)
    const acts = adbText(['shell', 'dumpsys', 'activity', 'activities'])
    const focus = acts.split(/\r?\n/).find((l) => /topResumedActivity|ResumedActivity/.test(l)) || ''
    lastFocus = focus.trim()
    log('前台 Activity:', lastFocus)
    if (!hasPlayerActivity(focus)) throw new Error('播放器不在前台')

    const logs = adbText(['shell', 'logcat', '-d', '-t', '400'])
    const fatal = logs.split(/\r?\n/).filter((l) => /FATAL EXCEPTION|PlaybackException/.test(l))
    lastFatal = fatal
    if (fatal.length) log('播放器日志异常行:\n' + fatal.slice(0, 10).join('\n'))

    adb(['shell', 'input', 'keyevent', 'KEYCODE_BACK'])
    await sleep(2500)
    dismissSystemOverlays()
    return readHistory()
  }

  // 6. 返回后校验进度回写；首轮缓冲不足则延长等待重试一次
  let hist = await playOnce('', 18000)
  log('历史记录:', hist ? `${hist.title} ep=${hist.episodeIndex} position=${hist.position}s duration=${hist.duration}s` : '无')
  if (!hist || !(hist.position > 5)) {
    log('首轮未达到 5 秒播放进度，延长等待后重试…')
    hist = await playOnce('-retry', 60000)
    log('重试历史记录:', hist ? `${hist.title} ep=${hist.episodeIndex} position=${hist.position}s duration=${hist.duration}s` : '无')
  }
  if (!hist) throw new Error('播放后未回写历史记录')
  // 快进手势应把进度推到 60 秒以后（无快进时约 30 秒）
  if (!(hist.position > 60)) throw new Error(`快进后进度未明显前进 (position=${hist.position})`)

  // 7. 首页「继续观看」
  await evaluate(`location.hash = '#/'`)
  await sleep(1500)
  const homeText = await evaluate('document.body.innerText')
  if (!homeText.includes(card.name)) throw new Error('首页未显示继续观看记录')
  shot('05-continue-watching.png')

  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
    distribution: distribution.name,
    applicationId: PKG,
    keyword: KEYWORD,
    sources: sources.map((s) => s.name),
    nav: navLabels,
    selected: { title: card.name, sourceName: pick.sourceName, sourceId: pick.sourceId, vodId: pick.vod.vod_id },
    history: hist,
    playerForeground: lastFocus,
    playerErrorLines: lastFatal
  }, null, 2))
  log('E2E 全部通过 ✅')
  ws.sock.end()
}

main().catch((e) => {
  console.error('[e2e] 失败:', e.stack || e.message)
  if (OUT) {
    try {
      shot('99-failure.png')
    } catch {}
  }
  process.exit(1)
})
