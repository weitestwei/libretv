#!/usr/bin/env node
/**
 * 卡顿诊断：定位「加载进度条老是卡」的真实原因
 *
 * 对每个目标（源+影片+集）：
 *  1. 解析出媒体播放列表（含 HTML 播放页自动跟随）
 *  2. 顺序下载 N 个分片（复用 TCP 连接，模拟播放器的连续拉流）
 *  3. 报告：视频流所需码率 vs 实测吞吐、每个分片(下载耗时/时长)倍数、
 *     新连接开销、3 并发聚合吞吐（看源站是否按连接限速）
 * 用法: node scripts/stutter-diagnose.mjs [目标序号]
 */
import https from 'node:https'
import http from 'node:http'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const TIMEOUT = Number(process.env.TIMEOUT_MS || 30000)
const SEQ_COUNT = Number(process.env.SEQ_COUNT || 12) // 顺序测多少个分片
const SKIP = Number(process.env.SKIP || 3) // 跳过开头几个分片（避开片头广告）

// 用户实际看过/卡过的内容 + 高画质代表
const TARGETS = [
  {
    name: '仙逆 第162集 @ 光速资源(gsm3u8)',
    api: 'https://api.guangsuapi.com/api.php/provide/vod',
    wd: '仙逆',
    ep: 161,
    line: 1
  },
  {
    name: '仙逆 第162集 @ 量子资源(lzm3u8)',
    api: 'https://cj.lziapi.com/api.php/provide/vod',
    wd: '仙逆',
    ep: 161,
    line: 0
  },
  {
    name: '功夫女足 @ 非凡资源(bfzym3u8)',
    api: 'https://bfzyapi.com/api.php/provide/vod',
    wd: '功夫女足',
    ep: 0,
    line: 0
  },
  {
    name: '哪吒之魔童闹海 @ 量子资源(lzm3u8)',
    api: 'https://cj.lziapi.com/api.php/provide/vod',
    wd: '哪吒之魔童闹海',
    ep: 0,
    line: 0
  },
  {
    name: '哪吒之魔童闹海 @ 魔都资源(modum3u8)',
    api: 'https://www.mdzyapi.com/api.php/provide/vod',
    wd: '哪吒之魔童闹海',
    ep: 0,
    line: 0
  },
  {
    name: '哪吒之魔童闹海 @ 非凡API(ffm3u8)',
    api: 'https://cj.ffzyapi.com/api.php/provide/vod',
    wd: '哪吒之魔童闹海',
    ep: 0,
    line: 1
  }
]

// ---------------- 基础请求（可测时） ----------------

function timedRequest(url, { agent, referer, headers = {}, collect = false } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const mod = url.startsWith('https:') ? https : http
    const req = mod.request(
      url,
      {
        method: 'GET',
        agent,
        headers: {
          'User-Agent': UA,
          Accept: '*/*',
          ...(referer ? { Referer: referer } : {}),
          ...headers
        },
        timeout: TIMEOUT
      },
      (res) => {
        const ttfbMs = Date.now() - started
        let bytes = 0
        let firstChunkMs = -1
        const chunks = []
        res.on('data', (c) => {
          if (firstChunkMs < 0) firstChunkMs = Date.now() - started
          bytes += c.length
          if (collect) chunks.push(c)
        })
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            ttfbMs,
            firstChunkMs,
            totalMs: Date.now() - started,
            bytes,
            remotePort: res.socket?.remotePort,
            location: res.headers.location,
            contentType: res.headers['content-type'],
            text: collect ? Buffer.concat(chunks).toString('utf-8') : undefined
          })
        )
        res.on('error', () => resolve({ status: 0, error: 'resp error', bytes, totalMs: Date.now() - started }))
      }
    )
    req.on('timeout', () => req.destroy(new Error('超时')))
    req.on('error', (e) => resolve({ status: 0, error: e.message, bytes: 0, totalMs: Date.now() - started }))
    req.end()
  })
}

async function fetchText(url, { referer, agent } = {}) {
  let current = url
  for (let i = 0; i < 4; i++) {
    const r = await timedRequest(current, { referer, agent, collect: true })
    if ([301, 302, 303, 307, 308].includes(r.status) && r.location) {
      current = new URL(r.location, current).toString()
      continue
    }
    if (r.status !== 200) return { ok: false, status: r.status, error: r.error || `HTTP ${r.status}` }
    return { ok: true, ...r }
  }
  return { ok: false, error: '重定向过多' }
}

// ---------------- HTML 提取 m3u8（与主进程同逻辑） ----------------

function extractM3U8FromHtml(html, pageUrl) {
  const normalized = html.replace(/\\\//g, '/')
  const quoted = /(["'`])([^"'`\s<>]{4,600}?\.m3u8[^"'`\s<>]*?)\1/gi
  const bare = /([^\s"'`<>()]{4,600}?\.m3u8[^\s"'`<>()]*)/gi
  const seen = new Set()
  const tryExtract = (raw) => {
    let c = raw.trim()
    if (!c || seen.has(c)) return null
    seen.add(c)
    c = c.replace(/^(?:url|src|vid|video|source)\s*[:=]\s*/i, '')
    if (!c.includes('.m3u8')) return null
    try {
      const abs = new URL(c, pageUrl)
      return abs.protocol === 'http:' || abs.protocol === 'https:' ? abs.toString() : null
    } catch {
      return null
    }
  }
  for (const re of [quoted, bare]) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(normalized)) !== null) {
      const r = tryExtract(m[2] ?? m[1] ?? m[0])
      if (r) return r
    }
  }
  return null
}

// ---------------- 苹果CMS ----------------

function parsePlay(vod) {
  const froms = String(vod.vod_play_from || '').split('$$$')
  const urls = String(vod.vod_play_url || '').split('$$$')
  const lines = []
  for (let i = 0; i < Math.max(froms.length, urls.length); i++) {
    const eps = String(urls[i] || '')
      .split('#')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((seg) => {
        const d = seg.indexOf('$')
        return d === -1 ? { name: `第${i + 1}集`, url: seg } : { name: seg.slice(0, d), url: seg.slice(d + 1) }
      })
      .filter((e) => /^https?:\/\//.test(e.url))
    if (eps.length) lines.push({ name: (froms[i] || `线路${i + 1}`).trim(), episodes: eps })
  }
  return lines
}

// ---------------- 播放列表解析 ----------------

function parseMaster(text) {
  const variants = []
  const lines = text.split('\n').map((l) => l.trim())
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/i)?.[1] || 0)
      const res = lines[i].match(/RESOLUTION=([^\s,]+)/i)?.[1]
      const codecs = lines[i].match(/CODECS="([^"]+)"/i)?.[1]
      const next = lines[i + 1]
      if (next && !next.startsWith('#')) variants.push({ bandwidth: bw, resolution: res, codecs, url: next })
    }
  }
  return variants
}

function parseMedia(text, baseUrl) {
  const segs = []
  let dur = 0
  for (const raw of text.split('\n')) {
    const l = raw.trim()
    if (l.startsWith('#EXTINF:')) {
      dur = Number(l.slice(8).split(',')[0]) || 0
    } else if (l && !l.startsWith('#')) {
      try {
        segs.push({ url: new URL(l, baseUrl).toString(), dur })
      } catch {
        /* ignore */
      }
      dur = 0
    }
  }
  return segs
}

/** 拉取播放列表（自动跟随 HTML 播放页），返回最终 URL 与文本 */

// ---------------- 主检测 ----------------

function fmtMb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1)
}

async function diagnose(target) {
  const out = { name: target.name, notes: [] }
  const origin = new URL(target.api).origin + '/'
  const keepAlive = new https.Agent({ keepAlive: true, maxSockets: 6, keepAliveTimeout: 30000 })
  const freshAgent = new https.Agent({ keepAlive: false })

  try {
    // 1. 搜索取播放地址
    const u = new URL(target.api)
    u.searchParams.set('ac', 'detail')
    u.searchParams.set('wd', target.wd)
    const sBody = await fetchText(u.toString(), { agent: keepAlive })
    if (!sBody.ok) throw new Error(`搜索失败 ${sBody.error}`)
    const j = JSON.parse(sBody.text)
    const hit = (j.list || []).find((x) => String(x.vod_name) === target.wd) || (j.list || [])[0]
    if (!hit) throw new Error('无搜索结果')
    const lines = parsePlay(hit)
    const line = lines[target.line] ?? lines[0]
    const epIndex = Math.min(target.ep, line.episodes.length - 1)
    const ep = line.episodes[epIndex]
    out.lineInfo = `${line.name} | ${ep.name}`

    // 2. 解析播放列表（可能经过 HTML）
    let r = await fetchText(ep.url, { referer: origin, agent: keepAlive })
    let finalUrl = ep.url
    if (r.ok && (r.contentType?.includes('html') || !String(r.text).includes('#EXTM3U'))) {
      const m3u8 = extractM3U8FromHtml(String(r.text), ep.url)
      if (m3u8) {
        r = await fetchText(m3u8, { referer: origin, agent: keepAlive })
        finalUrl = m3u8
        out.notes.push(`HTML播放页 → 提取 ${m3u8.slice(0, 70)}`)
      }
    }
    if (!r.ok || !String(r.text).includes('#EXTM3U')) {
      throw new Error(`列表拉取失败 ${r.error || '非m3u8 (' + (r.contentType || r.status) + ')'}`)
    }

    // 3. 若是主列表，取最高画质变体
    let media = r.text
    let mediaUrl = finalUrl
    const variants = parseMaster(media)
    if (variants.length) {
      variants.sort((a, b) => b.bandwidth - a.bandwidth)
      out.variants = variants.map(
        (v) => `${v.resolution || '?'}@${(v.bandwidth / 1e6).toFixed(1)}Mbps`
      )
      const best = variants[0]
      const vUrl = new URL(best.url, finalUrl).toString()
      const vr = await fetchText(vUrl, { referer: origin, agent: keepAlive })
      if (!vr.ok) throw new Error(`变体列表失败 ${vr.error}`)
      media = vr.text
      mediaUrl = vUrl
      out.picked = `${best.resolution || '?'} (标注${(best.bandwidth / 1e6).toFixed(1)}Mbps)`
    }

    const segs = parseMedia(media, mediaUrl)
    if (!segs.length) throw new Error('媒体列表无分片')
    const avgDur = segs.reduce((s, x) => s + x.dur, 0) / segs.length
    out.mediaInfo = `分片 ${segs.length} 个, 平均 ${avgDur.toFixed(1)}s/个`

    // 4. 顺序下载（复用连接）——模拟播放器连续拉流
    const start = Math.min(SKIP, Math.max(0, segs.length - SEQ_COUNT))
    const picked = segs.slice(start, start + SEQ_COUNT)
    let sumBytes = 0
    let sumDur = 0
    let sumMs = 0
    const slow = []
    const ports = new Set()
    for (const s of picked) {
      const dr = await timedRequest(s.url, { agent: keepAlive, referer: origin })
      if (dr.status !== 200 && dr.status !== 206) throw new Error(`分片 HTTP ${dr.status} ${dr.error || ''}`)
      ports.add(dr.remotePort)
      sumBytes += dr.bytes
      sumDur += s.dur
      sumMs += dr.totalMs
      if (dr.totalMs > s.dur * 1000) slow.push(`${s.dur}s片用时${(dr.totalMs / 1000).toFixed(1)}s`)
    }
    const requiredMbps = (sumBytes * 8) / sumDur / 1e6
    const achieved = (sumBytes * 8) / (sumMs / 1000) / 1e6

    // 5. 新连接开销（不带 keep-alive）
    const fresh = await timedRequest(segs[Math.min(start + SEQ_COUNT + 2, segs.length - 1)].url, {
      agent: freshAgent,
      referer: origin
    })

    // 6. 3 并发（新连接）看源站是否按连接限速
    const parStart = Math.min(start + SEQ_COUNT, Math.max(0, segs.length - 6))
    const parSegs = segs.slice(parStart, parStart + 3)
    const parAgent = new https.Agent({ keepAlive: false, maxSockets: 3 })
    const t0 = Date.now()
    const parRes = await Promise.all(
      parSegs.map((s) => timedRequest(s.url, { agent: parAgent, referer: origin }))
    )
    const parMs = Date.now() - t0
    const parBytes = parRes.reduce((s, r) => s + r.bytes, 0)
    const parMbps = (parBytes * 8) / (parMs / 1000) / 1e6

    out.seq = {
      count: picked.length,
      mb: (sumBytes / 1024 / 1024).toFixed(1),
      wallSec: (sumMs / 1000).toFixed(1),
      requiredMbps: requiredMbps.toFixed(1),
      achievedMbps: achieved.toFixed(1),
      ratio: (achieved / requiredMbps).toFixed(2),
      slow,
      connections: ports.size
    }
    out.fresh = {
      ttfbMs: fresh.ttfbMs,
      totalMs: fresh.totalMs,
      mb: (fresh.bytes / 1024 / 1024).toFixed(1)
    }
    out.par3 = { mbps: parMbps.toFixed(1), wallSec: (parMs / 1000).toFixed(1) }
    return out
  } catch (e) {
    out.error = e.message
    return out
  } finally {
    keepAlive.destroy()
    freshAgent.destroy()
  }
}

async function main() {
  const only = process.argv[2] ? Number(process.argv[2]) : null
  const list = only ? [TARGETS[only]] : TARGETS
  console.log(`卡顿诊断 (顺序 ${SEQ_COUNT} 片, 跳过 ${SKIP} 片, 超时 ${TIMEOUT}ms)\n`)
  for (const t of list) {
    const r = await diagnose(t)
    console.log('='.repeat(72))
    console.log(`目标: ${r.name}`)
    if (r.error) {
      console.log(`  ❌ ${r.error}`)
      continue
    }
    console.log(`  线路: ${r.lineInfo}`)
    console.log(`  ${r.mediaInfo}${r.picked ? ` | 取画质: ${r.picked}` : ''}${r.variants ? ` | 可选: ${r.variants.join(', ')}` : ''}`)
    for (const n of r.notes) console.log(`  · ${n}`)
    const s = r.seq
    console.log(
      `  顺序流: ${s.mb}MB / ${s.wallSec}s | 流需 ${s.requiredMbps} Mbps, 实测 ${s.achievedMbps} Mbps (盈余=${s.ratio}x) | 用了 ${s.connections} 条TCP`
    )
    if (s.slow.length) console.log(`  ⚠ 下载慢于播放的分片: ${s.slow.join('; ')}`)
    console.log(`  新连接分片: TTFB ${r.fresh.ttfbMs}ms, 总 ${r.fresh.totalMs}ms (${r.fresh.mb}MB)`)
    console.log(`  3并发聚合: ${r.par3.mbps} Mbps (${r.par3.wallSec}s)`)
    const ratio = Number(s.ratio)
    if (ratio < 1.05) console.log(`  ⛔ 结论: 单连接吞吐 ≤ 视频所需码率 → 就是会周期性卡顿（源头带宽不足）`)
    else if (s.slow.length) console.log(`  ⚠ 结论: 平均带宽够但有慢分片（抖动）→ 偶尔卡顿`)
    else if (r.fresh.ttfbMs > 1500) console.log(`  ⚠ 结论: 带宽充足，但新连接 TTFB 高，seek/换集时加载慢`)
    else console.log(`  ✅ 结论: 该线路带宽充足`)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
