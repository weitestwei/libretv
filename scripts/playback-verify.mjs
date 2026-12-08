#!/usr/bin/env node
/**
 * 播放链路端到端验证：搜索 → 详情 → 解析播放地址 → 实际拉取 m3u8 → 拉取首个分片
 * 这是判断源"能不能真正播放"的最终测试。
 * 用法: node scripts/playback-verify.mjs
 */
import { URL } from 'node:url'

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
  ['360资源', 'https://360zy.com/api.php/provide/vod']
]

const MOVIE = process.env.MOVIE || '流浪地球2'

async function fetchText(url, timeoutMs = 15000, extraHeaders = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('超时')), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: '*/*', ...extraHeaders }
    })
    return { ok: res.ok, status: res.status, text: await res.text(), headers: res.headers }
  } catch (e) {
    return { ok: false, status: 0, error: e.name === 'AbortError' ? '超时' : e.message, text: '' }
  } finally {
    clearTimeout(timer)
  }
}

/** 解析苹果CMS播放串：froms $$$ urls, 集内 name$url # 分隔 */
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

async function verifySource(name, api) {
  const out = { name, api, search: false, detail: false, playlist: false, segment: false, note: '', line: '' }

  // 1. 搜索
  const u = new URL(api)
  u.searchParams.set('ac', 'detail')
  u.searchParams.set('wd', MOVIE)
  let r = await fetchText(u.toString())
  if (!r.ok) {
    out.note = `搜索失败: ${r.error || 'HTTP' + r.status}`
    return out
  }
  let list
  try {
    list = JSON.parse(r.text).list || []
  } catch {
    out.note = '搜索响应非JSON'
    return out
  }
  const hit = list.find((x) => String(x.vod_name || '').includes(MOVIE)) || list[0]
  if (!hit) {
    out.note = '无搜索结果'
    return out
  }
  out.search = true

  // 2. 详情（若搜索没带 play_url 再取详情）
  let vod = hit
  if (!vod.vod_play_url) {
    const d = new URL(api)
    d.searchParams.set('ac', 'detail')
    d.searchParams.set('ids', String(vod.vod_id))
    r = await fetchText(d.toString())
    try {
      vod = JSON.parse(r.text).list?.[0] || vod
    } catch {
      /* ignore */
    }
  }
  const lines = parsePlay(vod)
  if (!lines.length) {
    out.note = '详情无播放地址'
    return out
  }
  out.detail = true

  // 3. 遍历线路尝试拉取 m3u8（最多 3 条线路的首集）
  for (const line of lines.slice(0, 3)) {
    const ep = line.episodes[0]
    const pr = await fetchText(ep.url, 15000, { Referer: new URL(api).origin + '/' })
    if (pr.ok && pr.text.includes('#EXTM3U')) {
      out.playlist = true
      out.line = `${line.name}(${line.episodes.length}集) ${ep.name}`
      // 4. 拉首个分片
      const seg = pr.text
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'))
      if (seg) {
        try {
          const segUrl = new URL(seg, ep.url).toString()
          const sr = await fetchText(segUrl, 15000, { Referer: new URL(api).origin + '/', Range: 'bytes=0-65535' })
          if (sr.ok) {
            out.segment = true
            out.note = `分片 ${sr.text.length}B`
          } else {
            out.note = `分片失败 HTTP${sr.status}`
          }
        } catch (e) {
          out.note = `分片URL异常: ${e.message}`
        }
      }
      break
    } else {
      out.note = pr.ok ? '非m3u8响应' : `列表失败 ${pr.error || 'HTTP' + pr.status}`
    }
  }
  return out
}

async function main() {
  console.log(`播放链路验证 | 影片: ${MOVIE}\n`)
  const queue = [...SOURCES]
  const results = []
  const worker = async () => {
    while (queue.length) {
      const [name, api] = queue.shift()
      const r = await verifySource(name, api)
      results.push(r)
      const badge = r.segment ? '✅可播放' : r.playlist ? '⚠️列表OK分片失败' : r.detail ? '❌地址解析失败' : '❌不可用'
      console.log(
        `${badge} ${name.padEnd(6)} 搜索${r.search ? '✓' : '✗'} 详情${r.detail ? '✓' : '✗'} ${r.line} ${r.note}`
      )
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))

  console.log('\n===== 端到端可播源 =====')
  for (const r of results.filter((r) => r.segment)) {
    console.log(`${r.name}\t${r.api}\t${r.line}\t${r.note}`)
  }
  const pass = results.filter((r) => r.segment).length
  console.log(`\n完全可播放: ${pass}/${results.length}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
