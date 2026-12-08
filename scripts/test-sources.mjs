#!/usr/bin/env node
/**
 * 批量探测苹果CMS(采集站)源的可用性
 *
 * 用法:
 *   node scripts/test-sources.mjs              # 测试内置候选列表
 *   node scripts/test-sources.mjs list.json    # 测试 JSON 候选 [[name, api], ...]
 *   KEYWORD=电影 node scripts/test-sources.mjs # 自定义搜索关键词
 *
 * 输出: 每个源的连通性/延迟/结果数/播放地址数/HLS占比/高清线索
 */

import { readFileSync } from 'node:fs'

const KEYWORD = process.env.KEYWORD || '水饺皇后'
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 12000)
const CONCURRENCY = Number(process.env.CONCURRENCY || 6)
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const DEFAULT_CANDIDATES = [
  ['量子资源', 'https://cj.lziapi.com/api.php/provide/vod'],
  ['非凡资源', 'https://bfzyapi.com/api.php/provide/vod'],
  ['非凡API', 'https://cj.ffzyapi.com/api.php/provide/vod'],
  ['无尽资源', 'https://api.wujinapi.me/api.php/provide/vod'],
  ['天空资源', 'https://api.tiankongapi.com/api.php/provide/vod'],
  ['卧龙资源', 'https://collect.wolongzyw.com/api.php/provide/vod'],
  ['极速资源', 'https://jszyapi.com/api.php/provide/vod'],
  ['豪华资源', 'https://hhzyapi.com/api.php/provide/vod'],
  ['金鹰资源', 'https://jyzyapi.com/api.php/provide/vod'],
  ['虎牙资源', 'https://www.huyaapi.com/api.php/provide/vod'],
  ['新浪资源', 'https://api.xinlangapi.com/xinlangapi.php/provide/vod'],
  ['百度资源', 'https://api.apibdzy.com/api.php/provide/vod'],
  ['索尼资源', 'https://suoniapi.com/api.php/provide/vod'],
  ['茅台资源', 'https://caiji.maotaizy.cc/api.php/provide/vod'],
  ['红牛资源', 'https://www.hongniuzy2.com/api.php/provide/vod'],
  ['闪电资源', 'https://sdzyapi.com/api.php/provide/vod'],
  ['魔都资源', 'https://www.mdzyapi.com/api.php/provide/vod'],
  ['天涯资源', 'https://tyzyapi.com/api.php/provide/vod'],
  ['乐多资源', 'https://www.ldzyapi.com/api.php/provide/vod'],
  ['优质资源', 'https://api.yzzyapi.com/api.php/provide/vod'],
  ['黑木耳资源', 'https://www.heimuer.tv/api.php/provide/vod'],
  ['牛牛资源', 'https://www.niuniuzy.me/api.php/provide/vod'],
  ['飘花资源', 'https://www.phzyapi.com/api.php/provide/vod'],
  ['如意资源', 'https://ryzyapi.com/api.php/provide/vod'],
  ['快看资源', 'https://kuaikan-api.com/api.php/provide/vod'],
  ['360资源', 'https://360zy.com/api.php/provide/vod'],
  ['uuzi资源', 'https://uuzi.net/api.php/provide/vod']
]

function getCandidates() {
  const arg = process.argv[2]
  if (arg) {
    const raw = JSON.parse(readFileSync(arg, 'utf-8'))
    return raw.map((it) => (Array.isArray(it) ? it : [it.name, it.api]))
  }
  return DEFAULT_CANDIDATES
}

async function attempt(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('超时')), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*' }
    })
    const text = await res.text()
    if (res.status !== 200) return { kind: 'http', status: res.status }
    try {
      const data = JSON.parse(text)
      return { kind: 'ok', list: Array.isArray(data.list) ? data.list : [] }
    } catch {
      return { kind: 'json' }
    }
  } catch (e) {
    return { kind: 'net', error: e && e.name === 'AbortError' ? '超时' : (e && e.message) || String(e) }
  } finally {
    clearTimeout(timer)
  }
}

function metrics(name, base, latencyMs, list) {
  const withPlay = list.filter((x) => x && x.vod_play_url)
  const m3u8 = withPlay.filter((x) => /\.m3u8/i.test(String(x.vod_play_url))).length
  const hd = list.filter((x) =>
    /1080|高清|蓝光|4k/i.test(String(x.vod_remarks || '') + String(x.vod_name || ''))
  ).length
  return {
    name,
    base,
    latencyMs,
    count: list.length,
    playCount: withPlay.length,
    hlsPercent: withPlay.length ? Math.round((m3u8 / withPlay.length) * 100) : 0,
    hdCount: hd,
    sample: list[0] ? String(list[0].vod_name || '') : ''
  }
}

async function probe(name, api) {
  const t0 = Date.now()
  const tried = []
  const isHttps = api.startsWith('https:')
  const alt = isHttps ? 'http:' + api.slice(6) : 'https:' + api.slice(5)

  // 探测变体：JSON 查询、XML→JSON 强制、/at/json 路径、协议翻转
  const variants = [
    [api, { ac: 'detail', wd: KEYWORD, at: 'json' }],
    [api, { ac: 'detail', wd: KEYWORD }],
    [api, { ac: 'videolist', wd: KEYWORD }],
    [api.replace(/\/+$/, '') + '/at/json', { ac: 'detail', wd: KEYWORD }],
    [alt, { ac: 'detail', wd: KEYWORD, at: 'json' }]
  ]
  let best = null
  for (const [base, params] of variants) {
    let u
    try {
      u = new URL(base)
    } catch {
      tried.push('无效URL')
      continue
    }
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
    const r = await attempt(u.toString())
    const tag = `${u.host}${u.pathname.replace('/api.php/provide/vod', '')} ${Object.entries(params).map(([a, b]) => a === 'wd' ? '' : a + '=' + b).filter(Boolean).join(',')}`
    if (r.kind === 'ok') {
      const m = metrics(name, api, Date.now() - t0, r.list)
      tried.push(`${tag} 200(${m.count}条)`)
      if (m.count > 0) return { ...m, ok: true, tried }
      if (!best) best = { ...m, ok: false, tried: [...tried] }
      continue
    }
    tried.push(`${tag} ${r.kind === 'http' ? 'HTTP' + r.status : r.kind === 'json' ? '非JSON' : r.error}`)
  }
  if (best) return best
  return { name, base: api, ok: false, latencyMs: Date.now() - t0, tried }
}

async function main() {
  const candidates = getCandidates()
  console.log(`关键词: ${KEYWORD} | 超时: ${TIMEOUT_MS}ms | 并发: ${CONCURRENCY} | 候选: ${candidates.length}\n`)
  const queue = [...candidates]
  const results = []
  const worker = async () => {
    while (queue.length) {
      const [name, api] = queue.shift()
      const r = await probe(name, api)
      results.push(r)
      const status = r.ok
        ? `${String(r.latencyMs).padStart(5)}ms ${String(r.count).padStart(2)}条 播放${r.playCount} HLS${r.hlsPercent}% 高清${r.hdCount} [${r.sample}]`
        : `${(r.tried || []).slice(-2).join(' | ') || '失败'}`
      console.log(`${r.ok ? '✓' : '✗'} ${name}  ${status}`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, worker))

  console.log('\n===== 可用源（含播放地址，按延迟排序）=====')
  const good = results.filter((r) => r.ok && r.playCount > 0).sort((a, b) => a.latencyMs - b.latencyMs)
  for (const r of good) {
    console.log(
      `${r.base}\t${r.name}\t${r.latencyMs}ms\t${r.count}条\tHLS ${r.hlsPercent}%\t高清线索 ${r.hdCount}`
    )
  }
  console.log(`\n可用且含播放地址: ${good.length}/${results.length}`)
  console.log('JSON=' + JSON.stringify(good.map((r) => [r.name, r.base])))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
