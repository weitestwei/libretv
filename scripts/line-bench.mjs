#!/usr/bin/env node
/**
 * 线路级加载性能横评：回答「哪个源/哪条线路点开不转圈、播放不卡」
 *
 * 对每个「源 + 指定线路」在多部片上测：
 *   1. 搜索响应
 *   2. 播放列表 TTFB（点开后的等待）
 *   3. 首个分片 TTFB（起播等待）
 *   4. 6 个分片顺序下载：实际码率、单连接吞吐、倍数（吞吐/码率）、卡片数
 *
 * 用法:
 *   node scripts/line-bench.mjs
 *   MOVIES=哪吒之魔童闹海,碟中谍8 node scripts/line-bench.mjs
 */
import https from 'node:https'
import http from 'node:http'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const TIMEOUT = Number(process.env.TIMEOUT_MS || 25000)
const SEGS = Number(process.env.SEG_COUNT || 6)
const MOVIES = (
  process.env.MOVIES || '哪吒之魔童闹海,流浪地球2,奥本海默,碟中谍8,封神第二部,唐探1900,美国队长4,疾速追杀4'
).split(',')
/** 每条测试线路：源名、API、线路名（用 includes 匹配，空=第一条可播线路） */
const TARGETS = [
  { source: '光速', api: 'https://api.guangsuapi.com/api.php/provide/vod', line: 'gsm3u8' },
  { source: '红牛', api: 'https://www.hongniuzy2.com/api.php/provide/vod', line: 'hnm3u8' },
  { source: '速播', api: 'https://subocaiji.com/api.php/provide/vod', line: 'subm3u8' },
  { source: '新浪', api: 'https://api.xinlangapi.com/xinlangapi.php/provide/vod', line: 'xlm3u8' },
  { source: '360', api: 'https://360zy.com/api.php/provide/vod', line: '' },
  { source: 'ikun', api: 'https://ikunzyapi.com/api.php/provide/vod', line: '' },
  { source: '魔都', api: 'https://www.mdzyapi.com/api.php/provide/vod', line: '' },
  { source: '天堂', api: 'http://caiji.dyttzyapi.com/api.php/provide/vod', line: 'dyttm3u8' },
  { source: '优酷', api: 'https://api.ukuapi.com/api.php/provide/vod', line: 'ukm3u8' },
  { source: '创享-光速', api: 'https://ys.cxkjg.cn/api/provide/vod', line: '光速' },
  { source: '创享-非凡', api: 'https://ys.cxkjg.cn/api/provide/vod', line: '非凡' },
  { source: '创享-闪电', api: 'https://ys.cxkjg.cn/api/provide/vod', line: '闪电' },
  { source: '创享-HD(SN)', api: 'https://ys.cxkjg.cn/api/provide/vod', line: 'HD(SN)' }
]

function timedRequest(url, { agent, referer, collect = false } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const mod = url.startsWith('https:') ? https : http
    const req = mod.request(
      url,
      {
        agent,
        headers: { 'User-Agent': UA, Accept: '*/*', ...(referer ? { Referer: referer } : {}) },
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
            text: collect ? Buffer.concat(chunks).toString('utf-8') : undefined,
            contentType: res.headers['content-type'] || '',
            location: res.headers.location
          })
        )
        res.on('error', () =>
          resolve({ status: 0, error: 'resp error', bytes, ttfbMs, totalMs: Date.now() - started })
        )
      }
    )
    req.on('timeout', () => req.destroy(new Error('超时')))
    req.on('error', (e) =>
      resolve({ status: 0, error: e.message, bytes: 0, ttfbMs: 0, totalMs: Date.now() - started })
    )
    req.end()
  })
}

/** 带重定向、keep-alive 的文本请求 */
async function fetchText(url, { agent, referer, timeoutMs = TIMEOUT } = {}) {
  let current = url
  for (let i = 0; i < 5; i++) {
    const r = await timedRequest(current, { agent, referer, collect: true })
    if ([301, 302, 303, 307, 308].includes(r.status) && r.location) {
      current = new URL(r.location, current).toString()
      continue
    }
    return r
  }
  return { status: 0, error: '重定向过多', text: '' }
}

function extractM3U8(html, pageUrl) {
  const normalized = String(html).split('\\/').join('/')
  const seen = new Set()
  const tryOne = (raw) => {
    let c = String(raw).trim()
    if (!c || seen.has(c)) return null
    seen.add(c)
    c = c.replace(/^(?:url|src|vid|video|source)\s*[:=]\s*/i, '')
    if (!c.includes('.m3u8')) return null
    try {
      const abs = new URL(c, pageUrl)
      return /^https?:$/.test(abs.protocol) ? abs.toString() : null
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

function parseLines(hit) {
  const froms = String(hit.vod_play_from || '').split('$$$')
  const urls = String(hit.vod_play_url || '').split('$$$')
  const out = []
  for (let i = 0; i < Math.max(froms.length, urls.length); i++) {
    const eps = String(urls[i] || '')
      .split('#')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((seg) => {
        const d = seg.indexOf('$')
        return { name: d === -1 ? '' : seg.slice(0, d), url: d === -1 ? seg : seg.slice(d + 1) }
      })
      .filter((e) => /^https?:\/\//.test(e.url))
    if (eps.length) out.push({ name: (froms[i] || `线路${i + 1}`).trim(), episodes: eps })
  }
  return out
}

function parseMaster(text) {
  const lines = String(text).split('\n').map((l) => l.trim())
  const variants = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const bandwidth = Number(lines[i].match(/BANDWIDTH=(\d+)/)?.[1] || 0)
      const resolution = lines[i].match(/RESOLUTION=([^\s,]+)/)?.[1]
      const next = lines[i + 1]
      if (next && !next.startsWith('#')) variants.push({ bandwidth, resolution, url: next })
    }
  }
  return variants.sort((a, b) => b.bandwidth - a.bandwidth)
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

async function resolveLine(ep, origin, agent) {
  let r = await fetchText(ep.url, { agent, referer: origin })
  let finalUrl = ep.url
  const pageTtfb = r.ttfbMs
  if (r.status !== 200) return { error: `播放页 HTTP ${r.status}` }
  if (r.contentType.includes('html') || !String(r.text).includes('#EXTM3U')) {
    const m3u8 = extractM3U8(r.text, ep.url)
    if (!m3u8) return { error: 'HTML 未找到 m3u8' }
    r = await fetchText(m3u8, { agent, referer: origin })
    finalUrl = m3u8
    if (r.status !== 200 || !String(r.text).includes('#EXTM3U')) return { error: 'm3u8 列表失败' }
  }
  const listTtfb = r.ttfbMs
  let media = r.text
  let mediaUrl = finalUrl
  let label = ''
  const variants = parseMaster(media)
  if (variants.length) {
    const best = variants[0]
    label = `${best.resolution || '?'}@${(best.bandwidth / 1e6).toFixed(1)}M`
    mediaUrl = new URL(best.url, finalUrl).toString()
    const vr = await fetchText(mediaUrl, { agent, referer: origin })
    if (vr.status !== 200) return { error: '变体列表失败' }
    media = vr.text
  }
  const segs = parseMedia(media, mediaUrl)
  if (!segs.length) return { error: '无分片' }
  return { segs, label, pageTtfb, listTtfb, host: new URL(segs[0].url).host }
}

function pickStart(segs, count) {
  // 从 20% 位置开始，避开片头小分片
  const start = Math.min(Math.max(0, Math.floor(segs.length * 0.2)), Math.max(0, segs.length - count))
  return segs.slice(start, start + count)
}

async function measureTarget(t) {
  const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8, keepAliveTimeout: 30000 })
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 8, keepAliveTimeout: 30000 })
  const agentFor = (url) => (url.startsWith('https:') ? httpsAgent : httpAgent)
  const origin = new URL(t.api).origin + '/'
  const rows = []
  for (const wd of MOVIES) {
    const u = new URL(t.api)
    u.searchParams.set('ac', 'detail')
    u.searchParams.set('wd', wd)
    const s = await fetchText(u.toString(), { agent: agentFor(u.toString()) })
    let data
    try {
      data = JSON.parse(String(s.text))
    } catch {
      rows.push({ wd, error: `搜索失败 HTTP ${s.status}` })
      continue
    }
    const hit = (data.list || []).find((x) => String(x.vod_name).includes(wd)) || (data.list || [])[0]
    if (!hit) {
      rows.push({ wd, error: '无结果' })
      continue
    }
    const lines = parseLines(hit)
    let line = t.line ? lines.find((l) => l.name.includes(t.line)) : lines[0]
    // 指定线路不存在时回退第一条
    if (!line) line = lines[0]
    if (!line) {
      rows.push({ wd, error: '无播放线路', title: hit.vod_name })
      continue
    }
    const ep = line.episodes[Math.min(3, line.episodes.length - 1)]
    const res = await resolveLine(ep, origin, agentFor(ep.url))
    if (res.error) {
      rows.push({ wd, error: res.error, title: hit.vod_name, line: line.name })
      continue
    }
    const picked = pickStart(res.segs, SEGS)
    let bytes = 0
    let totalMs = 0
    let videoSec = 0
    let stalls = 0
    let firstTtfb = 0
    let ttfbSum = 0
    let ok = 0
    for (let i = 0; i < picked.length; i++) {
      const d = await timedRequest(picked[i].url, { agent: agentFor(picked[i].url), referer: origin })
      if (d.status !== 200 && d.status !== 206) break
      if (i === 0) firstTtfb = d.ttfbMs
      ttfbSum += d.ttfbMs
      bytes += d.bytes
      totalMs += d.totalMs
      videoSec += picked[i].dur
      ok++
      if (d.totalMs > picked[i].dur * 1000) stalls++
    }
    if (!ok) {
      rows.push({ wd, error: '分片全部失败', title: hit.vod_name, line: line.name })
      continue
    }
    const throughput = (bytes * 8) / (totalMs / 1000) / 1e6
    const bitrate = (bytes * 8) / videoSec / 1e6
    rows.push({
      wd,
      title: hit.vod_name,
      remark: hit.vod_remarks,
      line: line.name,
      label: res.label,
      searchMs: s.totalMs,
      listTtfb: res.listTtfb,
      firstTtfb,
      avgTtfb: ttfbSum / ok,
      throughput,
      bitrate,
      ratio: bitrate > 0 ? throughput / bitrate : 0,
      stalls,
      count: ok
    })
  }
  httpsAgent.destroy()
  httpAgent.destroy()
  return { source: t.source, api: t.api, lineWanted: t.line, rows }
}

function median(a) {
  const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y)
  if (!s.length) return null
  return s[Math.floor(s.length / 2)]
}
function pad(s, n) {
  let w = 0
  for (const ch of String(s)) w += ch.codePointAt(0) > 0x2e80 ? 2 : 1
  return String(s) + ' '.repeat(Math.max(0, n - w))
}
const f1 = (n) => (n == null ? '-' : Number(n).toFixed(1))
const f2 = (n) => (n == null ? '-' : Number(n).toFixed(2))

async function main() {
  console.log(`线路级横评 | ${MOVIES.length} 部片 | 每线路 ${SEGS} 片\n`)
  const queue = [...TARGETS]
  const all = []
  const worker = async () => {
    while (queue.length) {
      const t = queue.shift()
      let r
      try {
        r = await measureTarget(t)
      } catch (e) {
        r = { source: t.source, api: t.api, lineWanted: t.line, rows: [{ error: e.message }] }
      }
      all.push(r)
      for (const row of r.rows) {
        if (row.error) console.log(`${pad(r.source, 8)} ${pad(row.wd, 12)} ✗ ${row.error}`)
        else
          console.log(
            `${pad(r.source, 8)} ${pad(row.wd, 12)} ${pad(row.label || '直链', 16)} ${pad(row.line, 10)} ` +
              `起播 ${String(row.firstTtfb).padStart(4)}ms 列表 ${String(row.listTtfb).padStart(4)}ms ` +
              `吞吐 ${f1(row.throughput).padStart(5)}M 码率 ${f2(row.bitrate)}M ×${f1(row.ratio).padStart(4)} 卡片 ${row.stalls}/${row.count}`
          )
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))

  console.log('\n==== 汇总（多部片取中位数；按中位倍数降序） ====')
  const summary = []
  for (const r of all) {
    const ok = r.rows.filter((x) => !x.error)
    summary.push({
      source: r.source,
      line: r.lineWanted || (ok[0]?.line ?? '-'),
      ok: ok.length,
      total: r.rows.length,
      medianRatio: median(ok.map((x) => x.ratio)),
      minRatio: ok.length ? Math.min(...ok.map((x) => x.ratio)) : null,
      medianStart: median(ok.map((x) => x.firstTtfb)),
      medianList: median(ok.map((x) => x.listTtfb)),
      medianSearch: median(r.rows.map((x) => x.searchMs ?? NaN)),
      stalls: ok.reduce((a, x) => a + x.stalls, 0),
      segs: ok.reduce((a, x) => a + x.count, 0)
    })
  }
  for (const s of summary.sort((a, b) => (b.medianRatio ?? -1) - (a.medianRatio ?? -1))) {
    console.log(
      `${pad(s.source, 8)} ${pad(s.line, 10)} 可播 ${s.ok}/${s.total}  ` +
        `中位倍数 ×${f1(s.medianRatio)} (最差 ×${f1(s.minRatio)})  起播 ${f1(s.medianStart)}ms  ` +
        `列表 ${f1(s.medianList)}ms  搜索 ${f1(s.medianSearch)}ms  卡片 ${s.stalls}/${s.segs}`
    )
  }
  console.log('\n倍数 = 单连接吞吐 ÷ 实际码率：<1 必卡，1~1.5 高概率卡，>2 基本流畅，>3 很稳。')
}

main().catch((e) => {
  console.error(e.stack || e.message)
  process.exit(1)
})
