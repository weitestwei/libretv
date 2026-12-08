#!/usr/bin/env node
/**
 * 源画质对比：用多部大片横评各源返回的清晰度标注（HD/1080P/4K/蓝光等）
 * 用法: node scripts/quality-compare.mjs
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const SOURCES = [
  ['金鹰资源', 'https://jyzyapi.com/api.php/provide/vod'],
  ['豪华资源', 'https://hhzyapi.com/api.php/provide/vod'],
  ['红牛资源', 'https://www.hongniuzy2.com/api.php/provide/vod'],
  ['极速资源', 'https://jszyapi.com/api.php/provide/vod'],
  ['虎牙资源', 'https://www.huyaapi.com/api.php/provide/vod'],
  ['魔都资源', 'https://www.mdzyapi.com/api.php/provide/vod'],
  ['新浪资源', 'https://api.xinlangapi.com/xinlangapi.php/provide/vod'],
  ['百度资源', 'https://api.apibdzy.com/api.php/provide/vod'],
  ['360资源', 'https://360zy.com/api.php/provide/vod'],
  ['量子资源', 'https://cj.lziapi.com/api.php/provide/vod'],
  ['非凡API', 'https://cj.ffzyapi.com/api.php/provide/vod'],
  ['非凡资源', 'https://bfzyapi.com/api.php/provide/vod']
]

const MOVIES = ['流浪地球2', '奥本海默', '疾速追杀4', '热辣滚烫', '沙丘2']

const HD_RE = /(2160|4k|1080|蓝光|bluray|blu-ray|高清|\bHD\b|HDR|杜比|60fps)/i
const LOWQ_RE = /(TC|ts版|枪版|抢先|清晰版|CAM)/i

async function search(api, kw) {
  const u = new URL(api)
  u.searchParams.set('ac', 'detail')
  u.searchParams.set('wd', kw)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('超时')), 15000)
  try {
    const res = await fetch(u.toString(), {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA }
    })
    if (!res.ok) return null
    const data = await res.json()
    return Array.isArray(data.list) ? data.list : []
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  const stats = new Map() // name -> {movies, found, hd, samples}
  for (const [name, api] of SOURCES) {
    stats.set(name, { movies: 0, found: 0, hd: 0, low: 0, samples: [] })
  }

  for (const movie of MOVIES) {
    console.log(`\n=== ${movie} ===`)
    const queue = [...SOURCES]
    const worker = async () => {
      while (queue.length) {
        const [name, api] = queue.shift()
        const list = await search(api, movie)
        const st = stats.get(name)
        st.movies++
        if (!list || list.length === 0) {
          console.log(`  ✗ ${name}: 无结果`)
          continue
        }
        // 取名称完全包含关键词的第一条
        const hit = list.find((x) => String(x.vod_name || '').includes(movie)) || list[0]
        const remark = String(hit.vod_remarks || '')
        st.found++
        const isHd = HD_RE.test(remark) || HD_RE.test(String(hit.vod_name || ''))
        const isLow = LOWQ_RE.test(remark)
        if (isLow) st.low++
        if (isHd) {
          st.hd++
          if (st.samples.length < 3) st.samples.push(`${movie}:${remark}`)
        }
        console.log(`  ${isHd ? '★HD' : isLow ? '☆低质' : '  · '} ${name}: ${hit.vod_name} [${remark}]`)
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
  }

  console.log('\n===== 画质横评汇总 =====')
  const rows = [...stats.entries()].filter(([, s]) => s.found > 0)
  rows.sort((a, b) => b[1].hd / b[1].found - a[1].hd / a[1].found || b[1].found - a[1].found)
  for (const [name, s] of rows) {
    console.log(
      `${name.padEnd(6)} 命中 ${s.found}/${s.movies}  HD标注 ${s.hd}  低质标注 ${s.low}  ${s.samples.slice(0, 2).join(' | ')}`
    )
  }
}

main().catch(console.error)
