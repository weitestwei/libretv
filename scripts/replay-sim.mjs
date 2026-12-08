#!/usr/bin/env node
/**
 * 真实回放模拟：以「播放速度」请求分片（每片按片长的 1/SPEED 流逝），
 * 交替对比【直连上游 = 旧行为(无预取)】与【经新代理 = 预取+缓存】：
 *  - 每片下载耗时（直连超片长 → 播放卡顿）
 *  - 经代理时播放器实际等待（命中缓存应接近 0）
 * 注意：播放列表必须经代理拉取（与真实播放器一致），
 * 代理才会登记分片表启用预取。
 * 用法: SPEED=2 COUNT=10 node scripts/replay-sim.mjs
 */
import https from 'node:https'
import http from 'node:http'
import { startProxy, buildProxyUrl, stopProxy } from './.tmp-proxy.mjs'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const CASES = [
  {
    name: '仙逆162 @ 光速(4.1Mbps, 已知单连接贴边)',
    list: 'https://v.gsuus.com/play/hls/aQWNWLGd/index.m3u8',
    referer: 'https://api.guangsuapi.com/',
    segDur: 3.0
  },
  {
    name: '哪吒 @ 量子(v.lzcdn27 2000k 变体可直接播)',
    list: 'https://v.lzcdn27.com/20250731/679_50a2b047/2000k/hls/mixed.m3u8',
    referer: 'https://cj.lziapi.com/',
    segDur: 4.0
  }
]

const SKIP = Number(process.env.SKIP || 6)
const COUNT = Number(process.env.COUNT || 10)
const SPEED = Number(process.env.SPEED || 2)

function timedGet(url, mod, agent, headers) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const req = mod.get(url, { agent, headers, timeout: 60000 }, (res) => {
      let n = 0
      res.on('data', (c) => (n += c.length))
      res.on('end', () => resolve({ ms: Date.now() - t0, bytes: n, status: res.statusCode }))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (e) => resolve({ ms: Date.now() - t0, bytes: 0, err: e.message }))
  })
}

async function runCase(caseDef) {
  console.log(`\n${'='.repeat(76)}\n用例: ${caseDef.name}`)
  await startProxy()

  // 1) 经代理拉播放列表（代理将登记 VOD 会话启用预取；返回的 URI 已是代理地址）
  const listProxyUrl = buildProxyUrl(caseDef.list, { referer: caseDef.referer, userAgent: UA })
  const listRes = await timedGet(listProxyUrl, http, new http.Agent({ keepAlive: true }), {})
  // timedGet 不收集正文，这里再取一次带正文的
  const body = await new Promise((resolve, reject) => {
    http.get(listProxyUrl, (res) => {
      const cs = []
      res.on('data', (c) => cs.push(c))
      res.on('end', () => resolve(Buffer.concat(cs).toString()))
    }).on('error', reject)
  })
  if (!body.includes('#EXTM3U')) {
    console.log(`  ❌ 列表获取失败 (${listRes.status}):`, body.slice(0, 120))
    stopProxy()
    return
  }

  const proxyUris = body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
  // 从代理地址里解出原始上游地址（用于"直连"对照）
  const originalOf = (proxyUrl) => {
    try {
      return new URL(proxyUrl).searchParams.get('url')
    } catch {
      return null
    }
  }
  console.log(`  分片 ${proxyUris.length} 个，用第 ${SKIP}~${Math.min(SKIP + COUNT, proxyUris.length) - 1} 片模拟播放 (${SPEED}x 速)`)
  console.log('  （代理已登记预取：请求 N 片时后台预取 N+1..N+3）\n')
  console.log('   片#  直连耗时(旧行为) | 代理等待(播放器)  备注')

  const directAgent = new https.Agent({ keepAlive: true })
  const localAgent = new http.Agent({ keepAlive: true })
  const agg = { direct: { list: [], over: 0 }, proxy: { list: [], over: 0 } }

  for (let i = SKIP; i < Math.min(SKIP + COUNT, proxyUris.length); i++) {
    const pu = proxyUris[i]
    const orig = originalOf(pu)
    if (!orig) continue

    let d, p
    if (i % 2 === 0) {
      d = await timedGet(orig, https, directAgent, { 'User-Agent': UA, Referer: caseDef.referer })
      p = await timedGet(pu, http, localAgent, {})
    } else {
      p = await timedGet(pu, http, localAgent, {})
      d = await timedGet(orig, https, directAgent, { 'User-Agent': UA, Referer: caseDef.referer })
    }

    agg.direct.list.push(d.ms)
    agg.proxy.list.push(p.ms)
    if (d.ms > caseDef.segDur * 1000) agg.direct.over++
    if (p.ms > caseDef.segDur * 1000) agg.proxy.over++
    const note = p.ms < 100 ? '缓存命中' : p.ms < caseDef.segDur * 500 ? '基本来得及' : '⚠ 超过播放窗口'
    console.log(
      `   ${String(i).padStart(4)}  ${String(d.ms + 'ms').padStart(14)} | ${String(p.ms + 'ms').padStart(14)}  ${note}${d.err ? ' [直连 ' + d.err + ']' : ''}`
    )

    // 模拟播放流逝（加速 SPEED 倍）
    await new Promise((r) => setTimeout(r, (caseDef.segDur * 1000) / SPEED))
  }

  const sum = (a) => a.reduce((x, y) => x + y, 0)
  const f = (a) => ({ avg: sum(a) / a.length, max: Math.max(...a) })
  const fd = f(agg.direct.list)
  const fp = f(agg.proxy.list)
  console.log(
    `\n  直连(旧): 平均 ${fd.avg.toFixed(0)}ms, 最慢 ${fd.max}ms, 超片长的片数 ${agg.direct.over}/${agg.direct.list.length}`
  )
  console.log(
    `  代理(新): 平均 ${fp.avg.toFixed(0)}ms, 最慢 ${fp.max}ms, 超片长的片数 ${agg.proxy.over}/${agg.proxy.list.length}`
  )

  directAgent.destroy()
  localAgent.destroy()
  stopProxy()
}

const only = process.argv[2] ? Number(process.argv[2]) : null
for (const [i, c] of CASES.entries()) {
  if (only !== null && i !== only) continue
  try {
    await runCase(c)
  } catch (e) {
    console.log(`  用例失败: ${e.message}`)
  }
}
