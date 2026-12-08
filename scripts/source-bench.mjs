#!/usr/bin/env node
/**
 * 源站横评：找出「蓝光/高清且起播快、加载不卡」的苹果CMS采集源
 *
 * 每个源：
 *   1. 搜索多部片，统计命中与响应时间
 *   2. 取最高码率线路 → 解析真实 m3u8（含网页播放页提取）
 *   3. 顺序拉取分片，测：起播首片 TTFB、平均分片 TTFB、单连接吞吐、
 *      视频实际码率（需要带宽）、倍数（吞吐/码率）、卡片数
 *   4. 并发聚合吞吐，判断是「源站按连接限速」还是「本机带宽瓶颈」
 *
 * 用法:
 *   node scripts/source-bench.mjs                 # 全部候选
 *   ONLY=金鹰,红牛 node scripts/source-bench.mjs  # 指定源
 *   MOVIES=哪吒之魔童闹海,庆余年 node scripts/source-bench.mjs
 */
import https from 'node:https'
import http from 'node:http'
import { writeFileSync } from 'node:fs'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const TIMEOUT = Number(process.env.TIMEOUT_MS || 25000)
const SEQ = Number(process.env.SEQ_COUNT || 8)
const CONC = Number(process.env.CONC || 6)
const SKIP = Number(process.env.SKIP || 3)
const MOVIES = (process.env.MOVIES || '哪吒之魔童闹海,流浪地球2,奥本海默').split(',')
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean)
/** 每个源最多测几条线路（默认 3） */
const LINES = Number(process.env.LINES || 3)

/** 候选源（name → api）。前 5 个是当前内置源，作为基准；其余为待评估的新源。 */
export const CANDIDATES = [
  ['量子', 'https://cj.lziapi.com/api.php/provide/vod'],
  ['非凡', 'https://bfzyapi.com/api.php/provide/vod'],
  ['非凡API', 'https://cj.ffzyapi.com/api.php/provide/vod'],
  ['光速', 'https://api.guangsuapi.com/api.php/provide/vod'],
  ['魔都', 'https://www.mdzyapi.com/api.php/provide/vod'],
  ['金鹰', 'https://jyzyapi.com/api.php/provide/vod'],
  ['豪华', 'https://hhzyapi.com/api.php/provide/vod'],
  ['红牛', 'https://www.hongniuzy2.com/api.php/provide/vod'],
  ['极速', 'https://jszyapi.com/api.php/provide/vod'],
  ['虎牙', 'https://www.huyaapi.com/api.php/provide/vod'],
  ['新浪', 'https://api.xinlangapi.com/xinlangapi.php/provide/vod'],
  ['360', 'https://360zy.com/api.php/provide/vod'],
  ['速播', 'https://subocaiji.com/api.php/provide/vod'],
  ['优质', 'https://api.yyzy-tv.vip/inc/apijson.php'],
  ['ikun', 'https://ikunzyapi.com/api.php/provide/vod'],
  ['天堂', 'http://caiji.dyttzyapi.com/api.php/provide/vod'],
  ['创享', 'https://ys.cxkjg.cn/api/provide/vod'],
  ['尤酷', 'https://api.ukuapi.com/api.php/provide/vod'],
  ['如意', 'https://cj.rycjapi.com/api.php/provide/vod'],
  ['最大', 'https://zuida.xyz/api.php/provide/vod'],
  ['爱奇艺', 'https://www.iqiyizyapi.com/api.php/provide/vod'],
  ['1080', 'https://api.1080zyku.com/inc/apijson.php'],
  ['非凡镜像1', 'http://ffzy1.tv/api.php/provide/vod'],
  ['非凡镜像5', 'http://ffzy5.tv/api.php/provide/vod'],
  ['百度', 'https://api.apibdzy.com/api.php/provide/vod']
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

/** fetch 文本（自动重定向），返回耗时 */
async function getText(url, referer, timeoutMs = TIMEOUT) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const t0 = Date.now()
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': UA,
        Accept: '*/*',
        ...(referer ? { Referer: referer } : {})
      }
    })
    const text = await res.text()
    return {
      ok: res.ok,
      status: res.status,
      text,
      ms: Date.now() - t0,
      finalUrl: res.url,
      contentType: res.headers.get('content-type') || ''
    }
  } catch (e) {
    return {
      ok: false,
      status: 0,
      error: e.name === 'AbortError' ? '超时' : e.message,
      text: '',
      ms: Date.now() - t0
    }
  } finally {
    clearTimeout(timer)
  }
}

function extractM3U8(html, pageUrl) {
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

/** 一集 → 最高码率媒体分片列表 */
async function resolveLine(ep, origin) {
  let r = await getText(ep.url, origin)
  let finalUrl = r.finalUrl || ep.url
  if (r.ok && (r.contentType.includes('html') || !r.text.includes('#EXTM3U'))) {
    const m3u8 = extractM3U8(r.text, r.finalUrl || ep.url)
    if (!m3u8) return { error: 'HTML播放页未找到m3u8' }
    r = await getText(m3u8, origin)
    finalUrl = m3u8
  }
  if (!r.ok || !r.text.includes('#EXTM3U')) return { error: r.error || `非m3u8(${r.status})` }

  let media = r.text
  let mediaUrl = finalUrl
  let label = ''
  const variants = parseMaster(media)
  if (variants.length) {
    variants.sort((a, b) => b.bandwidth - a.bandwidth)
    const best = variants[0]
    label = `${best.resolution || '?'}@${(best.bandwidth / 1e6).toFixed(1)}M`
    const vr = await getText(new URL(best.url, finalUrl).toString(), origin)
    if (!vr.ok) return { error: '变体列表失败' }
    media = vr.text
    mediaUrl = new URL(best.url, finalUrl).toString()
  }
  const segs = parseMedia(media, mediaUrl)
  if (!segs.length) return { error: '无分片' }
  const sum = segs.reduce((s, x) => s + x.dur, 0)
  return { segs, label, avgDur: sum / segs.length, host: new URL(segs[0].url).host }
}

async function measureLine(line, origin, keepAlive) {
  const ep = line.episodes[Math.min(SKIP, line.episodes.length - 1)]
  const res = await resolveLine(ep, origin)
  if (res.error) return { error: res.error }

  const start = Math.min(SKIP, Math.max(0, res.segs.length - SEQ))
  const picked = res.segs.slice(start, start + SEQ)
  let bytes = 0
  let ms = 0
  let videoSec = 0
  let stalls = 0
  let firstTtfb = 0
  let ttfbSum = 0
  for (let i = 0; i < picked.length; i++) {
    const seg = picked[i]
    const d = await timedRequest(seg.url, { agent: keepAlive, referer: origin })
    if (i === 0) firstTtfb = d.ttfbMs
    ttfbSum += d.ttfbMs
    if (d.status !== 200 && d.status !== 206) break
    bytes += d.bytes
    ms += d.totalMs
    videoSec += seg.dur
    if (d.totalMs > seg.dur * 1000) stalls++
  }
  const singleMbps = bytes > 0 ? (bytes * 8) / (ms / 1000) / 1e6 : 0
  const needMbps = videoSec > 0 ? (bytes * 8) / videoSec / 1e6 : 0

  const parSegs = res.segs
    .slice(Math.max(0, res.segs.length - CONC - 2), res.segs.length - 2)
    .slice(0, CONC)
  const parAgent = new https.Agent({ keepAlive: false, maxSockets: CONC })
  const t0 = Date.now()
  const par = await Promise.all(parSegs.map((seg) => timedRequest(seg.url, { agent: parAgent, referer: origin })))
  const parMs = Math.max(1, Date.now() - t0)
  const parBytes = par.reduce((a, b) => a + (b.bytes || 0), 0)
  const aggMbps = parBytes > 0 ? (parBytes * 8) / (parMs / 1000) / 1e6 : 0
  parAgent.destroy()

  return {
    line: line.name,
    label: res.label,
    host: res.host,
    firstTtfb,
    avgTtfb: ttfbSum / picked.length,
    singleMbps,
    needMbps,
    ratio: needMbps > 0 ? singleMbps / needMbps : 0,
    aggMbps,
    stalls,
    pickedCount: picked.length,
    segMB: bytes / picked.length / 1048576,
    segDur: res.avgDur
  }
}

async function measureSource([name, api]) {
  const keepAlive = new https.Agent({ keepAlive: true, maxSockets: CONC + 2, keepAliveTimeout: 30000 })
  const origin = new URL(api).origin + '/'
  const movies = []
  for (const wd of MOVIES) {
    const u = new URL(api)
    u.searchParams.set('ac', 'detail')
    u.searchParams.set('wd', wd)
    const s = await getText(u.toString(), origin)
    if (!s.ok) {
      movies.push({ wd, error: `搜索失败 ${s.error || 'HTTP ' + s.status}`, ms: s.ms })
      continue
    }
    let data
    try {
      data = JSON.parse(s.text)
    } catch {
      movies.push({ wd, error: '搜索非JSON（可能 XML 源或已失效）', ms: s.ms })
      continue
    }
    const hit = (data.list || []).find((x) => String(x.vod_name).includes(wd)) || (data.list || [])[0]
    if (!hit) {
      movies.push({ wd, error: '无结果', ms: s.ms })
      continue
    }
    const lines = parseLines(hit)
    const linesOut = []
    for (const line of lines.slice(0, LINES)) {
      const r = await measureLine(line, origin, keepAlive)
      linesOut.push({ ...r, line: line.name })
    }
    movies.push({
      wd,
      title: hit.vod_name,
      remark: hit.vod_remarks || '',
      ms: s.ms,
      lineCount: lines.length,
      lines: linesOut
    })
  }
  keepAlive.destroy()
  return { name, api, movies }
}

function pad(s, n) {
  let w = 0
  for (const ch of String(s)) w += ch.codePointAt(0) > 0x2e80 ? 2 : 1
  return String(s) + ' '.repeat(Math.max(0, n - w))
}
const f1 = (n) => Number(n).toFixed(1)
const f2 = (n) => Number(n).toFixed(2)

async function main() {
  const targets = CANDIDATES.filter(([n]) => ONLY.length === 0 || ONLY.includes(n))
  console.log(`源站横评 | 影片: ${MOVIES.join(' / ')} | ${targets.length} 个候选\n`)
  const queue = [...targets]
  const all = []
  const worker = async () => {
    while (queue.length) {
      const t = queue.shift()
      let r
      try {
        r = await measureSource(t)
      } catch (e) {
        r = { name: t[0], api: t[1], error: e.message, movies: [] }
      }
      all.push(r)
      for (const m of r.movies) {
        if (m.error) {
          console.log(`${pad(r.name, 10)} ${pad(m.wd, 12)} ✗ ${m.error}`)
          continue
        }
        console.log(`${pad(r.name, 10)} ${pad(m.wd, 12)} ${pad(m.title, 18)} [${m.remark}] ${m.ms}ms ${m.lineCount}线路`)
        for (const l of m.lines) {
          if (l.error) {
            console.log(`${' '.repeat(23)}${pad(l.line, 12)} 不可播: ${l.error}`)
            continue
          }
          console.log(
            `${' '.repeat(23)}${pad(l.line || '-', 12)} ${pad(l.label || '直链', 18)}` +
              `起播 ${String(l.firstTtfb).padStart(4)}ms  平均TTFB ${String(Math.round(l.avgTtfb)).padStart(4)}ms  ` +
              `单连接 ${f1(l.singleMbps).padStart(5)}M  需要 ${f2(l.needMbps)}M  倍数 ×${f1(l.ratio).padStart(4)}  ` +
              `${CONC}路 ${f1(l.aggMbps).padStart(5)}M  卡片 ${l.stalls}/${l.pickedCount}`
          )
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))

  // 汇总：每源取「第一个可播线路、且倍数最高」的代表成绩
  console.log('\n==== 汇总（每源最佳可播线路） ====')
  const rows = []
  for (const r of all) {
    if (r.error) {
      rows.push({ name: r.name, err: r.error })
      continue
    }
    let best = null
    let found = 0
    let total = 0
    let searchMs = 0
    let searchN = 0
    for (const m of r.movies) {
      total++
      if (m.error) continue
      found++
      searchMs += m.ms
      searchN++
      for (const l of m.lines) {
        if (l.error) continue
        if (!best || l.ratio > best.ratio) best = { ...l, movie: m.wd, title: m.title, remark: m.remark }
      }
    }
    rows.push({ name: r.name, found, total, searchMs: searchN ? searchMs / searchN : 0, best })
  }
  for (const row of rows.sort((a, b) => (b.best?.ratio || 0) - (a.best?.ratio || 0))) {
    if (!row.best) {
      console.log(`${pad(row.name, 10)} 无可用线路 ${row.err || ''}`)
      continue
    }
    const b = row.best
    console.log(
      `${pad(row.name, 10)} 命中 ${row.found}/${row.total}  搜索 ${Math.round(row.searchMs)}ms  ` +
        `${pad(b.label || '直链', 18)} 起播 ${b.firstTtfb}ms  单连接 ${f1(b.singleMbps)}M  ` +
        `需要 ${f2(b.needMbps)}M  倍数 ×${f1(b.ratio)}  ${CONC}路 ${f1(b.aggMbps)}M  卡片 ${b.stalls}/${b.pickedCount}  [${b.title} ${b.remark}]`
    )
  }
  console.log('\n说明：倍数 = 单连接吞吐 ÷ 视频实际码率；<1 必卡，1~1.5 边缘，>2 流畅。')
  console.log('起播 = 首个分片首字节耗时（影响点开视频的等待）；卡片 = 分片下载耗时超过其视频时长的次数。')
  writeFileSync('.tmp/source-bench-result.json', JSON.stringify(all, null, 2))
  console.log('详细数据: .tmp/source-bench-result.json')
}

main().catch((e) => {
  console.error(e.stack || e.message)
  process.exit(1)
})
