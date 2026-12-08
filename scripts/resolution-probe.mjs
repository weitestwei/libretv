#!/usr/bin/env node
/**
 * 真实分辨率探测：搜索 → 取首集 → 拉 m3u8 → 报告 RESOLUTION/BANDWIDTH
 * 用法: node scripts/resolution-probe.mjs
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const SOURCES = [
  ['量子资源', 'https://cj.lziapi.com/api.php/provide/vod'],
  ['非凡资源', 'https://bfzyapi.com/api.php/provide/vod'],
  ['非凡API', 'https://cj.ffzyapi.com/api.php/provide/vod'],
  ['金鹰资源', 'https://jyzyapi.com/api.php/provide/vod'],
  ['豪华资源', 'https://hhzyapi.com/api.php/provide/vod'],
  ['红牛资源', 'https://www.hongniuzy2.com/api.php/provide/vod'],
  ['极速资源', 'https://jszyapi.com/api.php/provide/vod'],
  ['虎牙资源', 'https://www.huyaapi.com/api.php/provide/vod'],
  ['魔都资源', 'https://www.mdzyapi.com/api.php/provide/vod'],
  ['新浪资源', 'https://api.xinlangapi.com/xinlangapi.php/provide/vod'],
  ['百度资源', 'https://api.apibdzy.com/api.php/provide/vod'],
  ['360资源', 'https://360zy.com/api.php/provide/vod'],
  ['光速资源', 'https://api.guangsuapi.com/api.php/provide/vod']
]

const MOVIE = '流浪地球2'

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
    } catch { return null }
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

async function fetchText(url, headers = {}, timeoutMs = 20000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('超时')), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, ...headers } })
    return { ok: res.ok, status: res.status, text: await res.text(), type: res.headers.get('content-type') || '' }
  } catch (e) {
    return { ok: false, status: 0, error: e.name === 'AbortError' ? '超时' : e.message, text: '', type: '' }
  } finally {
    clearTimeout(timer)
  }
}

function parseFirstEp(vod) {
  const urls = String(vod.vod_play_url || '').split('$' + '$' + '$')
  const first = String(urls[0] || '').split('#')[0]
  const d = first.indexOf('$')
  return d === -1 ? first : first.slice(d + 1)
}

async function probe(name, api) {
  const origin = new URL(api).origin + '/'
  const u = new URL(api)
  u.searchParams.set('ac', 'detail')
  u.searchParams.set('wd', MOVIE)
  let r = await fetchText(u.toString())
  if (!r.ok) return { name, note: `搜索失败 ${r.error || 'HTTP' + r.status}` }
  let list
  try { list = JSON.parse(r.text).list || [] } catch { return { name, note: '非JSON' } }
  const hit = list.find((x) => String(x.vod_name || '').includes(MOVIE)) || list[0]
  if (!hit) return { name, note: '无结果' }
  const remark = String(hit.vod_remarks || '')

  let epUrl = parseFirstEp(hit)
  if (!epUrl) return { name, note: `无播放地址 [${remark}]` }

  let content = await fetchText(epUrl, { Referer: origin })
  // HTML 播放页 → 提取
  if (content.ok && (content.type.includes('html') || !content.text.includes('#EXTM3U'))) {
    const m3u8 = extractM3U8FromHtml(content.text, epUrl)
    if (m3u8) {
      content = await fetchText(m3u8, { Referer: origin })
      epUrl = m3u8
    }
  }
  if (!content.ok || !content.text.includes('#EXTM3U')) {
    return { name, note: `列表失败 [${remark}]`, ep: epUrl.slice(0, 60) }
  }

  // 主列表：找 RESOLUTION / BANDWIDTH
  const master = content.text
  const resLine = master.split('\n').find((l) => /RESOLUTION=/i.test(l))
  let resolution = resLine?.match(/RESOLUTION=([^\s,]+)/i)?.[1]
  let bandwidth = resLine?.match(/BANDWIDTH=(\d+)/i)?.[1]

  // 若非主列表（无 STREAM-INF），下钻一层看是否二级还有 RESOLUTION
  if (!resLine) {
    const seg = master.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
    if (seg) {
      const subUrl = new URL(seg, epUrl).toString()
      const sub = await fetchText(subUrl, { Referer: origin })
      const subRes = sub.text.split('\n').find((l) => /RESOLUTION=/i.test(l))
      if (subRes) {
        resolution = subRes.match(/RESOLUTION=([^\s,]+)/i)?.[1]
        bandwidth = subRes.match(/BANDWIDTH=(\d+)/i)?.[1]
      } else if (sub.text.includes('#EXTM3U')) {
        // 二级列表只是分片列表：看是否有高清分片特征（分片大小）
        const firstSeg = sub.text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
        if (firstSeg) {
          const segUrl = new URL(firstSeg, subUrl).toString()
          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), 15000)
          try {
            const sr = await fetch(segUrl, { signal: ctrl.signal, headers: { 'User-Agent': UA, Referer: origin } })
            const len = Number(sr.headers.get('content-length') || 0)
            const dur = sub.text.match(/#EXTINF:([\d.]+)/)?.[1]
            if (len > 0 && dur) {
              const mbps = ((len * 8) / Number(dur) / 1e6).toFixed(1)
              return { name, note: `分片直连 ${(len / 1024 / 1024).toFixed(1)}MB/${dur}s ≈ ${mbps} Mbps [${remark}]`, ep: epUrl }
            }
          } catch { /* ignore */ } finally { clearTimeout(timer) }
        }
      }
    }
  }

  if (resolution) {
    const h = resolution.split('x')[1]
    const label = h >= 2160 ? '4K' : h >= 1440 ? '2K' : h >= 1080 ? '1080P' : h >= 720 ? '720P' : `${resolution}`
    return { name, note: `${label} (${resolution}, ${bandwidth ? (Number(bandwidth) / 1e6).toFixed(1) + 'Mbps' : '?'}) [${remark}]` }
  }
  return { name, note: `无分辨率标注，列表 ${master.length}B [${remark}]`, ep: epUrl.slice(0, 60) }
}

async function main() {
  console.log(`分辨率探测 | ${MOVIE}\n`)
  const queue = [...SOURCES]
  const out = []
  const worker = async () => {
    while (queue.length) {
      const [name, api] = queue.shift()
      const r = await probe(name, api)
      out.push(r)
      console.log(`${name.padEnd(6)} ${r.note}`)
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
}
main().catch(console.error)
