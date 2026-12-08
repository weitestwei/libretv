/**
 * 临时集成测试脚本（不参与正式单测）：
 * 1. 用真实苹果CMS源搜索
 * 2. 详情解析播放线路
 * 3. 启动本地代理，请求真实 m3u8 验证改写流
 * 运行：node node_modules/vitest/vitest.mjs run src/main/integration.real.test.ts
 */
import { describe, expect, it } from 'vitest'
import { cmsSearch, cmsDetail } from './cms'
import { parsePlaySources } from '@shared/vod'
import { startProxy, buildProxyUrl, stopProxy } from './proxy'

const REAL_SOURCES = [
  { name: 'lzi', api: 'https://cj.lziapi.com/api.php/provide/vod' },
  { name: 'wujin', api: 'https://api.wujinapi.me/api.php/provide/vod' },
  { name: 'ffzy', api: 'https://caiji.ffzyapi.com/api.php/provide/vod' }
]

describe('真实环境集成', () => {
  it(
    '真实源搜索 + 详情 + 播放线路解析',
    async () => {
      let succeeded = false
      for (const source of REAL_SOURCES) {
        try {
          console.log(`\n[测试] ${source.name} 搜索「水饺皇后」…`)
          const items = await cmsSearch(source, '水饺皇后', 1, { timeoutMs: 15000 })
          console.log(`[结果] 搜索到 ${items.length} 条`)
          if (items.length === 0) continue

          const first = items[0]
          console.log(`[结果] 第一条: ${first.vod_name} (id=${first.vod_id})`)

          const detail = await cmsDetail(source, first.vod_id, { timeoutMs: 15000 })
          expect(detail.length).toBeGreaterThan(0)
          const lines = parsePlaySources(detail[0])
          console.log(`[结果] 详情线路数: ${lines.length}, 集数: ${lines.map((l) => l.episodes.length)}`)
          if (lines.length > 0 && lines[0].episodes.length > 0) {
            console.log(`[结果] 首集地址: ${lines[0].episodes[0].url.slice(0, 100)}`)
            succeeded = true
            break
          }
        } catch (err) {
          console.log(`[跳过] ${source.name}: ${err instanceof Error ? err.message : err}`)
        }
      }
      expect(succeeded).toBe(true)
    },
    120000
  )

  it(
    '本地代理 m3u8 改写（真实播放地址）',
    async () => {
      // 用一个公开的 m3u8 测试流（主列表 → 子列表 → 分片）
      const testUrl = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
      const info = await startProxy()
      console.log(`\n[代理] 监听 ${info.base}`)
      try {
        const proxyUrl = buildProxyUrl(testUrl, { userAgent: 'Mozilla/5.0' })
        const res = await fetch(proxyUrl)
        console.log(`[代理] HTTP ${res.status}, content-type=${res.headers.get('content-type')}`)
        expect(res.status).toBe(200)
        const text = await res.text()
        expect(text.startsWith('#EXTM3U')).toBe(true)

        // 所有 URI 行（非注释、非空）都应改写为本地代理地址
        const uris = text
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
        console.log(`[代理] 主列表 URI 数: ${uris.length}`)
        expect(uris.length).toBeGreaterThan(0)
        expect(uris.every((u) => u.startsWith('http://127.0.0.1:'))).toBe(true)
        console.log(`[代理] 改写示例: ${uris[0].slice(0, 110)}…`)

        // 跟随改写后的地址请求子列表，应还能解析出 .ts 分片（且同样被改写）
        const sub = await fetch(uris[0])
        expect(sub.status).toBe(200)
        const subText = await sub.text()
        const segs = subText
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
        console.log(`[代理] 子列表分片数: ${segs.length}`)
        expect(segs.length).toBeGreaterThan(0)
        expect(segs[0].startsWith('http://127.0.0.1:')).toBe(true)

        // 拉一个分片验证 Range 透传与数据返回
        const segRes = await fetch(segs[0], { headers: { Range: 'bytes=0-1023' } })
        console.log(`[代理] 分片请求 HTTP ${segRes.status}（206=支持Range）`)
        expect([200, 206]).toContain(segRes.status)
        const buf = await segRes.arrayBuffer()
        console.log(`[代理] 分片大小: ${buf.byteLength} 字节`)
        expect(buf.byteLength).toBeGreaterThan(0)
      } finally {
        stopProxy()
      }
    },
    120000
  )

  it(
    'HTML 播放页自动解析（光速资源「网页解析型」链路 + AES-128）',
    async () => {
      const page = 'https://v.gsuus.com/play/nelr86jb'
      const referer = 'https://v.gsuus.com/'
      const info = await startProxy()
      console.log(`\n[HTML] 代理监听 ${info.base}`)
      try {
        // 请求 HTML 播放页，代理应自动提取内嵌 m3u8 并返回主列表
        const proxyUrl = buildProxyUrl(page, { referer })
        const res = await fetch(proxyUrl)
        const text = await res.text()
        console.log(`[HTML] HTTP ${res.status}, 已自动跟随到 m3u8: ${text.includes('#EXTM3U')}`)
        expect(text.includes('#EXTM3U')).toBe(true)

        const uris = text
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
        expect(uris.length).toBeGreaterThan(0)
        expect(uris[0].startsWith('http://127.0.0.1:')).toBe(true)
        console.log(`[HTML] 主列表已改写: ${uris[0].slice(0, 100)}…`)

        // 二级列表：分片 + AES KEY 都应改写
        const sub = await fetch(uris[0])
        const subText = await sub.text()
        expect(subText.includes('#EXTM3U')).toBe(true)
        const segs = subText
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
        expect(segs.length).toBeGreaterThan(0)
        console.log(`[HTML] 二级列表分片数: ${segs.length}`)

        const keyLine = subText.split('\n').find((l) => l.includes('#EXT-X-KEY'))
        if (keyLine) {
          console.log(`[HTML] KEY 行: ${keyLine.slice(0, 120)}`)
          expect(keyLine.includes('127.0.0.1')).toBe(true)
        }

        // 加密分片：密钥 + 分片都能拉取
        if (keyLine) {
          const keyM = keyLine.match(/URI="([^"]+)"/)
          if (keyM) {
            const kr = await fetch(keyM[1])
            const kb = await kr.arrayBuffer()
            console.log(`[HTML] AES 密钥: ${kr.status}, ${kb.byteLength} 字节`)
            expect(kb.byteLength).toBe(16)
          }
        }
        const sr = await fetch(segs[0], { headers: { Range: 'bytes=0-500000' } })
        const sb = await sr.arrayBuffer()
        console.log(`[HTML] 分片: ${sr.status}, ${sb.byteLength} 字节`)
        expect(sb.byteLength).toBeGreaterThan(0)
      } finally {
        stopProxy()
      }
    },
    120000
  )
})
