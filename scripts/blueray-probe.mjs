#!/usr/bin/env node
/**
 * 蓝光/高码率通道深测：连续拉 40+ 个分片，统计抖动、最坏分片、缓冲轨迹，并测随机跳转延迟
 *
 * 用法:
 *   node scripts/blueray-probe.mjs                      # 默认测光速(仙逆正片)+魔都(高码率影片)
 *   node scripts/blueray-probe.mjs SEGS=60 TITLE=仙逆
 */
import https from 'node:https'
import http from 'node:http'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const TIMEOUT = Number(process.env.TIMEOUT_MS || 30000)
const SEGS = Number(process.env.SEGS || 40)

const CASES = [
  { source: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod', wd: process.env.TITLE || '仙逆', preferLongest: true },
  { source: '魔都资源', api: 'https://www.mdzyapi.com/api.php/provide/vod', wd: process.env.TITLE2 || '流浪地球2', preferLongest: false }
]

function timedRequest(url, { agent, referer, collect = false } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const mod = url.startsWith('https:') ? https : http
    const req = mod.request(
      url,
      { method: 'GET', agent, headers: { 'User-Agent': UA, Accept: '*/*', ...(referer ? { Referer: referer } : {}) }, timeout: TIMEOUT },
      (res) => {
        const ttfbMs = Date.now() - started
        let bytes = 0
        const chunks = []
        res.on('data', (c) => {
          bytes += c.length
          if (collect) chunks.push(c)
        })
        res.on('end', () =>
          resolve({ status: res.statusCode, ttfbMs, totalMs: Date.now() - started, bytes, text: collect ? Buffer.concat(chunks).toString('utf-8') : undefined, contentType: res.headers['content-type'] || '' })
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
  let cur = url
  for (let i = 0; i < 4; i++) {
    const r = await timedRequest(cur, { referer, agent, collect: true })
    if ([301, 302, 303, 307, 308].includes(r.status) && r.text === undefined && r.status !== 200) {
      // 依赖 location 已由 status 判断，这里用简化处理
    }
    if ([301, 302, 303, 307, 308].includes(r.status)) return { ok: false, redirect: true }
    if (r.status !== 200) return { ok: false, error: r.error || `HTTP ${r.status}`, contentType: r.contentType }
    return { ok: true, ...r }
  }
  return { ok: false, error: '重定向过多' }
}

function extractM3U8(html, pageUrl) {
  const norm = String(html).replace(/\\\//g, '/')
  for (const re of [/(["'`])([^"'`\s<>]{4,600}?\.m3u8[^"'`\s<>]*?)\1/gi, /([^\s"'`<>()]{4,600}?\.m3u8[^\s"'`<>()]*)/gi]) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(norm)) !== null) {
      let c = String(m[2] ?? m[1] ?? m[0]).trim()
      if (!c.includes('.m3u8')) continue
      try {
        const abs = new URL(c, pageUrl)
        if (abs.protocol === 'http:' || abs.protocol === 'https:') return abs.toString()
      } catch {
        /* ignore */
      }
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
  const out = []
  const lines = String(text).split('\n').map((l) => l.trim())
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/i)?.[1] || 0)
      const res = lines[i].match(/RESOLUTION=([^\s,]+)/i)?.[1]
      const next = lines[i + 1]
      if (next && !next.startsWith('#')) out.push({ bandwidth: bw, resolution: res, url: next })
    }
  }
  return out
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

function pct(arr, p) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))]
}

async function runCase(c) {
  const agent = new https.Agent({ keepAlive: true, maxSockets: 8, keepAliveTimeout: 30000 })
  const origin = new URL(c.api).origin + '/'
  const u = new URL(c.api)
  u.searchParams.set('ac', 'detail')
  u.searchParams.set('wd', c.wd)
  const s = await fetchText(u.toString(), { agent })
  if (!s.ok) return { source: c.source, error: '搜索失败 ' + s.error }
  const list = JSON.parse(s.text).list || []
  if (!list.length) return { source: c.source, error: '无结果' }
  const hit = c.preferLongest
    ? [...list].sort((a, b) => String(b.vod_play_url || '').split('#').length - String(a.vod_play_url || '').split('#').length)[0]
    : list.find((x) => String(x.vod_name).includes(c.wd)) || list[0]

  const lines = parsePlay(hit)
  console.log(`\n### ${c.source} · ${hit.vod_name}（${hit.vod_remarks || ''}）线路：${lines.map((l) => l.name).join(' / ')}`)

  for (const line of lines.slice(0, 2)) {
    const ep = line.episodes[Math.min(2, line.episodes.length - 1)]
    let r = await fetchText(ep.url, { referer: origin, agent })
    let url = ep.url
    if (r.ok && (r.contentType.includes('html') || !r.text.includes('#EXTM3U'))) {
      const m = extractM3U8(r.text, ep.url)
      if (!m) {
        console.log(`  · ${line.name}: HTML 播放页未找到 m3u8`)
        continue
      }
      r = await fetchText(m, { referer: origin, agent })
      url = m
    }
    if (!r.ok || !r.text.includes('#EXTM3U')) {
      console.log(`  · ${line.name}: 不可播（${r.error || '非播放列表'}）`)
      continue
    }
    let media = r.text
    let mediaUrl = url
    let variantNote = ''
    const variants = parseMaster(media)
    if (variants.length) {
      variants.sort((a, b) => b.bandwidth - a.bandwidth)
      const best = variants[0]
      variantNote = `${best.resolution || '?'}@${(best.bandwidth / 1e6).toFixed(1)}M（共${variants.length}档）`
      const vr = await fetchText(new URL(best.url, url).toString(), { referer: origin, agent })
      if (!vr.ok) {
        console.log(`  · ${line.name}: 变体失败`)
        continue
      }
      media = vr.text
      mediaUrl = new URL(best.url, url).toString()
    }
    const segs = parseMedia(media, mediaUrl)
    if (!segs.length) {
      console.log(`  · ${line.name}: 无分片`)
      continue
    }
    const take = segs.slice(3, 3 + SEGS)
    const rows = []
    for (const seg of take) {
      const d = await timedRequest(seg.url, { agent, referer: origin })
      rows.push({ seg, d })
    }
    const ok = rows.filter((x) => x.d.status === 200 || x.d.status === 206)
    if (!ok.length) {
      console.log(`  · ${line.name}: 分片全部失败`)
      continue
    }
    const bytes = ok.reduce((a, x) => a + x.d.bytes, 0)
    const videoSec = ok.reduce((a, x) => a + x.seg.dur, 0)
    const totalMs = ok.reduce((a, x) => a + x.d.totalMs, 0)
    const need = (bytes * 8) / videoSec / 1e6
    const got = (bytes * 8) / (totalMs / 1000) / 1e6
    const times = ok.map((x) => x.d.totalMs / 1000)
    const ratios = ok.map((x) => x.d.totalMs / 1000 / Math.max(0.1, x.seg.dur))
    const ttfbs = ok.map((x) => x.d.ttfbMs)
    const worst = [...ok].sort((a, b) => b.d.totalMs - a.d.totalMs).slice(0, 3)

    // 缓冲轨迹：hls.js 风格，起始缓冲 10s，顺序取片；缓冲 <=0 记为一次卡顿
    let buffer = 10
    let underruns = 0
    let minBuffer = 10
    for (const x of ok) {
      buffer -= x.d.totalMs / 1000 // 取片期间缓冲在消耗
      buffer += x.seg.dur
      minBuffer = Math.min(minBuffer, buffer)
      if (buffer <= 0) {
        underruns++
        buffer = 0
      }
    }

    // 带预取（提前 3 片、2 并发）：取下一片前已有 3 片在途，等效把取片时间换成并发窗口
    let buffer2 = 10
    let underruns2 = 0
    const depth = 3
    for (let i = 0; i < ok.length; i++) {
      // 预取等效：这一片的取片时间被前 i..i+depth 的窗口摊薄
      const spanned = ok.slice(i, i + depth).reduce((a, x) => a + x.d.totalMs, 0) / 1000 / depth
      const video = ok.slice(i, i + depth).reduce((a, x) => a + x.seg.dur, 0) / depth
      buffer2 -= spanned
      buffer2 += video
      if (buffer2 <= 0) {
        underruns2++
        buffer2 = 0
      }
    }

    console.log(
      `  · ${line.name} ${variantNote || '无变体标注'} | 分片${(bytes / ok.length / 1024 / 1024).toFixed(1)}MB/片·${(videoSec / ok.length).toFixed(0)}s/片`
    )
    console.log(
      `      需要 ${need.toFixed(2)} Mbps | 单连接实测 ${got.toFixed(2)} Mbps（×${(got / need).toFixed(1)}）| ` +
        `取片耗时 p50=${(pct(times, 0.5) * 1000).toFixed(0)}ms p90=${(pct(times, 0.9) * 1000).toFixed(0)}ms p99=${(pct(times, 0.99) * 1000).toFixed(0)}ms | ` +
        `首字节 p50=${pct(ttfbs, 0.5)}ms p90=${pct(ttfbs, 0.9)}ms max=${Math.max(...ttfbs)}ms`
    )
    console.log(
      `      最慢3片: ${worst.map((x) => `${(x.d.totalMs / 1000).toFixed(1)}s/${x.seg.dur}s片 ${(x.d.bytes / 1024 / 1024).toFixed(1)}MB`).join(' , ')}`
    )
    console.log(
      `      顺序无预取: 卡顿${underruns}次（最低缓冲${minBuffer.toFixed(1)}s） | 3片预取: 卡顿${underruns2}次`
    )

    // 随机跳转（seek）延迟：取 5 个随机位置首片，冷/热连接各测一次
    const seekIdx = Array.from({ length: 5 }, () => Math.floor(Math.random() * Math.max(1, segs.length - 1)))
    const seekWarm = []
    const seekCold = []
    for (const idx of seekIdx) {
      const d1 = await timedRequest(segs[idx].url, { agent, referer: origin })
      seekWarm.push(d1.ttfbMs)
      const coldAgent = new https.Agent({ keepAlive: false })
      const d2 = await timedRequest(segs[idx].url, { agent: coldAgent, referer: origin })
      seekCold.push(d2.ttfbMs)
      coldAgent.destroy()
    }
    console.log(
      `      跳转延迟: 复用连接 ${seekWarm.map((x) => x + 'ms').join('/')} | 新建连接 ${seekCold.map((x) => x + 'ms').join('/')}`
    )
  }
  agent.destroy()
}

for (const c of CASES) {
  try {
    await runCase(c)
  } catch (e) {
    console.log(`\n### ${c.source} 失败: ${e.message}`)
  }
}
console.log('\n说明：p50/p90/p99 为单片下载耗时；「×」是实测吞吐/视频码率，<1 必卡，1~2 之间遇到抖动就会卡。')
