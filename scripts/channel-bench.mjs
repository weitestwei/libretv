#!/usr/bin/env node
/**
 * 通道速度基准：回答"卡是不是源站通道限速、最快通道有多快"
 *
 * 对每个源：列出所有播放线路 → 各自解析真实 m3u8 → 标注码率
 *   · 单连接顺序拉流吞吐（播放器实际感受的通道速度）
 *   · N 路并发聚合吞吐（源站是否按连接限速 vs 你的带宽上限）
 *   · 新建 TLS 连接的首字节开销
 * 另测本机链路参考值（Cloudflare 多连接下载）
 *
 * 用法: node scripts/channel-bench.mjs
 *      CONC=6 SEQ_COUNT=8 node scripts/channel-bench.mjs
 */
import https from 'node:https'
import http from 'node:http'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const TIMEOUT = Number(process.env.TIMEOUT_MS || 30000)
const CONC = Number(process.env.CONC || 6)
const SEQ_COUNT = Number(process.env.SEQ_COUNT || 8)
const SKIP = Number(process.env.SKIP || 3)

const TARGETS = [
  { name: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod', wd: '仙逆' },
  { name: '量子资源', api: 'https://cj.lziapi.com/api.php/provide/vod', wd: '仙逆' },
  { name: '非凡API', api: 'https://cj.ffzyapi.com/api.php/provide/vod', wd: '仙逆' },
  { name: '非凡资源', api: 'https://bfzyapi.com/api.php/provide/vod', wd: '功夫女足' },
  { name: '魔都资源', api: 'https://www.mdzyapi.com/api.php/provide/vod', wd: '哪吒之魔童闹海' }
]

function timedRequest(url, { agent, referer, headers = {}, collect = false, method = 'GET' } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const mod = url.startsWith('https:') ? https : http
    const req = mod.request(
      url,
      {
        method,
        agent,
        headers: { 'User-Agent': UA, Accept: '*/*', ...(referer ? { Referer: referer } : {}), ...headers },
        timeout: TIMEOUT
      },
      (res) => {
        const ttfbMs = Date.now() - started
        let bytes = 0
        const chunks = []
        res.on('data', (c) => {
          bytes += c.length
          if (collect) chunks.push(c)
        })
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            ttfbMs,
            totalMs: Date.now() - started,
            bytes,
            remotePort: res.socket?.remotePort,
            location: res.headers.location,
            contentType: res.headers['content-type'] || '',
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

function extractM3U8FromHtml(html, pageUrl) {
  const normalized = String(html).replace(/\\\//g, '/')
  const seen = new Set()
  const tryOne = (raw) => {
    let c = String(raw).trim()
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
  for (const re of [
    /(["'`])([^"'`\s<>]{4,600}?\.m3u8[^"'`\s<>]*?)\1/gi,
    /([^\s"'`<>()]{4,600}?\.m3u8[^\s"'`<>()]*)/gi
  ]) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(normalized)) !== null) {
      const r = tryOne(m[2] ?? m[1] ?? m[0])
      if (r) return r
    }
  }
  return null
}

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

function parseMaster(text) {
  const variants = []
  const lines = String(text).split('\n').map((l) => l.trim())
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/i)?.[1] || 0)
      const res = lines[i].match(/RESOLUTION=([^\s,]+)/i)?.[1]
      const next = lines[i + 1]
      if (next && !next.startsWith('#')) variants.push({ bandwidth: bw, resolution: res, url: next })
    }
  }
  return variants
}

function parseMedia(text, baseUrl) {
  const segs = []
  let dur = 0
  for (const raw of String(text).split('\n')) {
    const l = raw.trim()
    if (l.startsWith('#EXTINF:')) dur = Number(l.slice(8).split(',')[0]) || 0
    else if (l && !l.startsWith('#')) {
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

/** 解析一集 → 媒体分片列表 + 码率标注 */
async function resolveLine(ep, origin, agent) {
  let r = await fetchText(ep.url, { referer: origin, agent })
  let finalUrl = ep.url
  if (r.ok && (r.contentType.includes('html') || !r.text.includes('#EXTM3U'))) {
    const m3u8 = extractM3U8FromHtml(r.text, ep.url)
    if (!m3u8) return { error: 'HTML播放页未找到m3u8' }
    r = await fetchText(m3u8, { referer: origin, agent })
    finalUrl = m3u8
  }
  if (!r.ok || !r.text.includes('#EXTM3U')) return { error: r.error || `非m3u8(${r.contentType || r.status})` }

  let media = r.text
  let mediaUrl = finalUrl
  let label = ''
  const variants = parseMaster(media)
  if (variants.length) {
    variants.sort((a, b) => b.bandwidth - a.bandwidth)
    const best = variants[0]
    label = `${best.resolution || '?'}@${(best.bandwidth / 1e6).toFixed(1)}Mbps`
    const vr = await fetchText(new URL(best.url, finalUrl).toString(), { referer: origin, agent })
    if (!vr.ok) return { error: '变体列表失败' }
    media = vr.text
    mediaUrl = new URL(best.url, finalUrl).toString()
  }
  const segs = parseMedia(media, mediaUrl)
  if (!segs.length) return { error: '无分片' }
  const sumDur = segs.reduce((s, x) => s + x.dur, 0)
  return { segs, label, host: new URL(segs[0].url).host, avgDur: sumDur / segs.length }
}

async function measure(target) {
  const keepAlive = new https.Agent({ keepAlive: true, maxSockets: CONC + 2, keepAliveTimeout: 30000 })
  const origin = new URL(target.api).origin + '/'
  const u = new URL(target.api)
  u.searchParams.set('ac', 'detail')
  u.searchParams.set('wd', target.wd)
  const s = await fetchText(u.toString(), { agent: keepAlive })
  if (!s.ok) return { name: target.name, error: `搜索失败 ${s.error}` }
  const j = JSON.parse(s.text)
  const hit = (j.list || []).find((x) => String(x.vod_name).includes(target.wd)) || (j.list || [])[0]
  if (!hit) return { name: target.name, error: '无结果' }

  const lines = parsePlay(hit)
  const results = []
  for (const line of lines.slice(0, 3)) {
    const ep = line.episodes[Math.min(SKIP, line.episodes.length - 1)]
    const res = await resolveLine(ep, origin, keepAlive)
    if (res.error) {
      results.push({ line: line.name, error: res.error })
      continue
    }
    const start = Math.min(SKIP, Math.max(0, res.segs.length - SEQ_COUNT))
    const picked = res.segs.slice(start, start + SEQ_COUNT)

    // 单连接顺序（复用 TCP）
    let bytes = 0
    let ms = 0
    let videoSec = 0
    let stalls = 0
    for (const seg of picked) {
      const d = await timedRequest(seg.url, { agent: keepAlive, referer: origin })
      if (d.status !== 200 && d.status !== 206) break
      bytes += d.bytes
      ms += d.totalMs
      videoSec += seg.dur
      if (d.totalMs > seg.dur * 1000) stalls++
    }
    const singleMbps = bytes > 0 ? (bytes * 8) / (ms / 1000) / 1e6 : 0
    const needMbps = videoSec > 0 ? (bytes * 8) / videoSec / 1e6 : 0

    // 并发聚合
    const parSegs = res.segs.slice(Math.max(0, res.segs.length - CONC - 2), res.segs.length - 2).slice(0, CONC)
    const parAgent = new https.Agent({ keepAlive: false, maxSockets: CONC })
    const t0 = Date.now()
    const par = await Promise.all(parSegs.map((seg) => timedRequest(seg.url, { agent: parAgent, referer: origin })))
    const parMs = Date.now() - t0
    const parBytes = par.reduce((a, b) => a + (b.bytes || 0), 0)
    const aggMbps = parBytes > 0 ? (parBytes * 8) / (parMs / 1000) / 1e6 : 0

    // 冷连接 TTFB
    const freshAgent = new https.Agent({ keepAlive: false })
    const cold = await timedRequest(res.segs[res.segs.length - 1].url, { agent: freshAgent, referer: origin })

    // 实测平均单分片大小 → 单连接能撑住几倍速
    results.push({
      line: line.name,
      host: res.host,
      label: res.label || `分片${((bytes / picked.length / 1024 / 1024)).toFixed(1)}MB/${res.avgDur.toFixed(0)}s`,
      segMB: (bytes / Math.max(1, picked.length) / 1024 / 1024).toFixed(1),
      segDur: res.avgDur.toFixed(0),
      needMbps: needMbps.toFixed(2),
      singleMbps: singleMbps.toFixed(2),
      ratio: singleMbps > 0 ? (singleMbps / needMbps).toFixed(2) : '0',
      aggMbps: aggMbps.toFixed(2),
      fanOut: singleMbps > 0 ? (aggMbps / singleMbps).toFixed(1) : '0',
      coldTtfb: cold.ttfbMs,
      stalls,
      pickedCount: picked.length
    })
  }
  keepAlive.destroy()
  return { name: target.name, title: hit.vod_name, results }
}

async function linkReference() {
  const urls = Array.from({ length: 8 }, () => 'https://speed.cloudflare.com/__down?bytes=20000000')
  const agent = new https.Agent({ keepAlive: false, maxSockets: 8 })
  const t0 = Date.now()
  const rs = await Promise.all(urls.map((u) => timedRequest(u, { agent })))
  const ms = Date.now() - t0
  const bytes = rs.reduce((a, b) => a + (b.bytes || 0), 0)
  agent.destroy()
  return { mbps: (bytes * 8) / (ms / 1000) / 1e6, bytes, ms }
}

function pad(s, n) {
  s = String(s)
  // 中文按 2 列宽
  let w = 0
  for (const ch of s) w += ch.codePointAt(0) > 0x2e80 ? 2 : 1
  return s + ' '.repeat(Math.max(0, n - w))
}

async function main() {
  console.log('=== 本机链路参考（Cloudflare 8 并发下载）===')
  try {
    const ref = await linkReference()
    console.log(`聚合下行 ${(ref.mbps / 8).toFixed(1)} MB/s ≈ ${ref.mbps.toFixed(0)} Mbps（${(ref.bytes / 1e6).toFixed(0)}MB / ${(ref.ms / 1000).toFixed(1)}s）`)
  } catch (e) {
    console.log('参考测速失败:', e.message)
  }

  console.log('\n=== 各源真实通道 ===')
  const header = pad('源/线路', 26) + pad('画质标注', 22) + pad('需要', 9) + pad('单连接', 9) + pad('倍数', 7) + pad(CONC + '路聚合', 11) + pad('放大', 6) + '冷连接TTFB'
  console.log(header)
  console.log('-'.repeat(104))
  for (const t of TARGETS) {
    let m
    try {
      m = await measure(t)
    } catch (e) {
      console.log(pad(t.name, 26) + '失败: ' + e.message)
      continue
    }
    if (m.error) {
      console.log(pad(t.name, 26) + m.error)
      continue
    }
    for (const r of m.results) {
      if (r.error) {
        console.log(pad(`${m.title}·${r.line}`, 26) + '不可播: ' + r.error)
        continue
      }
      console.log(
        pad(`${m.title}·${r.line}`, 26) +
          pad(r.label === 0 ? '-' : r.label, 22) +
          pad(r.needMbps + 'M', 9) +
          pad(r.singleMbps + 'M', 9) +
          pad('×' + r.ratio, 7) +
          pad(r.aggMbps + 'M', 11) +
          pad('×' + r.fanOut, 6) +
          `${r.coldTtfb}ms  分片${r.segMB}MB/${r.segDur}s  卡片${r.stalls}/${r.pickedCount}`
      )
    }
  }
  console.log('\n说明：需要=该线路视频实际码率；单连接=一条 TCP 顺序拉流吞吐；倍数=单连接/需要（<1 必卡）；')
  console.log('放大=聚合/单连接（≈1 说明源站按连接限速，靠多连接无解；远大于1 说明你的带宽是瓶颈而非源站）')
}

main().catch((e) => {
  console.error('失败:', e.stack || e.message)
  process.exit(1)
})
