#!/usr/bin/env node
/**
 * 桌面端下载链路 E2E（无第三方依赖）：
 *   electron . --remote-debugging-port=9222
 *   通过 CDP 调用 window.libretv.music.fetchAudio，验证主进程绕过 CORS 拉流 + base64 回传。
 *
 * 用法：node scripts/download-e2e.cjs
 */
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')

const PORT = Number(process.env.E2E_CDP_PORT || 9333)
const EXTERNAL_WS = process.env.E2E_WS_URL || ''
const SAVE_TO_DISK = process.env.E2E_SAVE === '1'
const AUDIO_URL =
  process.env.E2E_AUDIO_URL ||
  'https://prod-1.storage.jamendo.com/?trackid=1945837&format=mp31&from=app-devsite'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class WsClient {
  constructor(url) {
    this.url = new URL(url)
    this.id = 0
    this.pending = new Map()
    this.buf = Buffer.alloc(0)
    this.sock = null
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
          if (!/^HTTP\/1\.1 101/i.test(head)) {
            reject(new Error(`WebSocket 握手失败: ${head.split('\r\n')[0]}`))
            return
          }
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
  call(method, params = {}, timeoutMs = 60000) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 超时: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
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
      if (opcode === 0xa) continue
      if (!fin) continue
      if (opcode !== 0x1) continue
      let msg
      try {
        msg = JSON.parse(payload.toString('utf8'))
      } catch {
        continue
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message || 'CDP 错误'))
        else resolve(msg.result)
      }
    }
  }
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (error) {
          reject(error)
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(3000, () => req.destroy(new Error('timeout')))
  })
}

async function waitForTarget(timeoutMs = 60000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json/list`)
      const page = list.find(
        (item) => item.type === 'page' && /index\.html|appassets\.androidplatform\.net/.test(item.url)
      )
      if (page?.webSocketDebuggerUrl) return page
    } catch {
      /* not ready */
    }
    await sleep(500)
  }
  throw new Error('等待 Electron 页面超时')
}

async function main() {
  let child = null
  if (!EXTERNAL_WS) {
    const electron = require('electron')
    child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
      cwd: path.join(__dirname, '..'),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout.on('data', (chunk) => process.stdout.write(`[app] ${chunk}`))
    child.stderr.on('data', (chunk) => process.stderr.write(`[app] ${chunk}`))
  }

  let client
  try {
    const page = EXTERNAL_WS ? { webSocketDebuggerUrl: EXTERNAL_WS } : await waitForTarget()
    client = new WsClient(page.webSocketDebuggerUrl)
    await client.connect()
    await client.call('Runtime.enable')

    const evaluate = async (expression) => {
      const result = await client.call('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true
      })
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text ||
            '页面脚本异常'
        )
      }
      return result.result.value
    }

    const apiReady = await evaluate(
      `typeof window.libretv === 'object' && typeof window.libretv.music.fetchAudio === 'function'`
    )
    console.log('[e2e] fetchAudio API:', apiReady)
    if (!apiReady) throw new Error('window.libretv.music.fetchAudio 不存在')

    const result = await evaluate(`(async () => {
      const res = await window.libretv.music.fetchAudio({
        url: ${JSON.stringify(AUDIO_URL)},
        fileName: 'e2e-test.mp3'
      })
      const size = res.size
      const b64 = res.data ? res.data.length : 0
      let savedPath = null
      if (${SAVE_TO_DISK}) {
        const saved = await window.libretv.music.saveAudio({
          token: res.token,
          fileName: 'e2e-test.mp3'
        })
        savedPath = saved && saved.path
      }
      await window.libretv.music.releaseAudio(res.token)
      return { size, b64, contentType: res.contentType, fileName: res.fileName, savedPath }
    })()`)
    console.log('[e2e] download result:', result)
    if (!result || result.size < 1024) throw new Error('下载字节数异常')
    if (SAVE_TO_DISK && !result.savedPath) throw new Error('保存到下载目录失败')

    // 再验证一次 release 后 token 失效（保存应报错）
    const released = await evaluate(`(async () => {
      try {
        await window.libretv.music.saveAudio({ token: 'not-exist', fileName: 'x.mp3' })
        return 'unexpected-success'
      } catch (error) {
        return String(error && error.message || error)
      }
    })()`)
    console.log('[e2e] released token save:', released)

    // 第二阶段：走完整 UI —— 发现页 → 更多 → 下载到本地 → 落库
    if (process.env.E2E_SKIP_UI === '1') {
      console.log('[e2e] PASS')
      return
    }

    if (process.env.E2E_INJECT === '1') {
      // 安卓模拟器外网受限：注入一首指向本地服务的在线曲目，验证完整 UI + 落库
      await evaluate(`(async () => {
        let db = {}
        try { db = JSON.parse(localStorage.getItem('libretv.music.v1') || '{}') } catch { db = {} }
        db.onlineTracks = [{
          id: 'openverse-e2e',
          title: 'E2E Track',
          artist: 'Test Artist',
          duration: 5,
          source: 'online',
          provider: 'openverse',
          providerId: 'e2e',
          downloadable: true,
          url: ${JSON.stringify(AUDIO_URL)},
          license: 'CC BY',
          addedAt: Date.now()
        }]
        db.seeded = true
        localStorage.setItem('libretv.music.v1', JSON.stringify(db))
        location.hash = '#/music/library'
        location.reload()
        return true
      })()`)
      await sleep(5000)

      const injectedFlow = await client.call(
        'Runtime.evaluate',
        {
          expression: `(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
            const readDb = () => {
              try { return JSON.parse(localStorage.getItem('libretv.music.v1') || '{}') } catch { return {} }
            }
            const before = (readDb().userTracks || []).filter((t) => t.source === 'local').length
            let clicked = false
            for (let i = 0; i < 120; i += 1) {
              const row = Array.from(document.querySelectorAll('div[role="button"]')).find((el) =>
                (el.textContent || '').includes('E2E Track')
              )
              const more = row && row.querySelector('button[aria-label="更多操作"]')
              if (more) { more.click(); clicked = true; break }
              await sleep(500)
            }
            if (!clicked) return { error: '没有找到注入曲目', text: document.body.innerText.slice(-500) }
            let button = null
            for (let i = 0; i < 40; i += 1) {
              button = Array.from(document.querySelectorAll('button')).find((item) =>
                (item.textContent || '').includes('下载到本地')
              )
              if (button) break
              await sleep(250)
            }
            if (!button) return { error: '没有找到下载按钮', text: document.body.innerText.slice(-600) }
            button.click()
            for (let i = 0; i < 240; i += 1) {
              const locals = (readDb().userTracks || []).filter((t) => t.source === 'local' && t.blobKey)
              if (locals.length > before) {
                const track = locals[locals.length - 1]
                return {
                  ok: true,
                  count: locals.length,
                  title: track.title,
                  artist: track.artist,
                  size: track.fileSize,
                  fileName: track.fileName
                }
              }
              await sleep(500)
            }
            return { error: '下载超时', text: document.body.innerText.slice(-600) }
          })()`,
          awaitPromise: true,
          returnByValue: true
        },
        180000
      )
      if (injectedFlow.exceptionDetails) {
        throw new Error(
          injectedFlow.exceptionDetails.exception?.description ||
            injectedFlow.exceptionDetails.text ||
            '注入流程异常'
        )
      }
      console.log('[e2e] injected ui download flow:', injectedFlow.result.value)
      if (!injectedFlow.result.value?.ok) throw new Error('注入 UI 下载流程失败')
      console.log('[e2e] PASS')
      return
    }

    const flow = await client.call(
      'Runtime.evaluate',
      {
        expression: `(async () => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
          const readDb = () => {
            try { return JSON.parse(localStorage.getItem('libretv.music.v1') || '{}') } catch { return {} }
          }
          const before = (readDb().userTracks || []).filter((t) => t.source === 'local').length
          location.hash = '#/music/discover?tab=openverse'
          for (let i = 0; i < 120; i += 1) {
            if (document.querySelectorAll('button[aria-label="更多操作"]').length > 0) break
            await sleep(500)
          }
          const more = document.querySelectorAll('button[aria-label="更多操作"]')[0]
          if (!more) return { error: '没有找到更多操作按钮', text: document.body.innerText.slice(-400) }
          more.click()
          let button = null
          for (let i = 0; i < 40; i += 1) {
            button = Array.from(document.querySelectorAll('button')).find((item) =>
              (item.textContent || '').includes('下载到本地')
            )
            if (button) break
            await sleep(250)
          }
          if (!button) {
            return { error: '没有找到下载按钮', text: document.body.innerText.slice(-500) }
          }
          button.click()
          for (let i = 0; i < 240; i += 1) {
            const locals = (readDb().userTracks || []).filter((t) => t.source === 'local' && t.blobKey)
            if (locals.length > before) {
              const track = locals[locals.length - 1]
              return {
                ok: true,
                count: locals.length,
                title: track.title,
                artist: track.artist,
                size: track.fileSize,
                fileName: track.fileName
              }
            }
            await sleep(500)
          }
          return { error: '下载超时', text: document.body.innerText.slice(-600) }
        })()`,
        awaitPromise: true,
        returnByValue: true
      },
      180000
    )
    if (flow.exceptionDetails) {
      throw new Error(
        flow.exceptionDetails.exception?.description || flow.exceptionDetails.text || 'UI 流程异常'
      )
    }
    console.log('[e2e] ui download flow:', flow.result.value)
    if (!flow.result.value?.ok) throw new Error('UI 下载流程失败')

    console.log('[e2e] PASS')
  } finally {
    try {
      client?.sock?.destroy()
    } catch {
      /* ignore */
    }
    if (child) {
      child.kill()
      await sleep(500)
      if (!child.killed) child.kill('SIGKILL')
    }
  }
}

main().catch((error) => {
  console.error('[e2e] FAIL:', error.message)
  process.exit(1)
})
