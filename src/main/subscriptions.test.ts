import { describe, expect, it } from 'vitest'
import { buildImport, looksLikeCmsApi, parseSubscription } from './subscriptions'

describe('looksLikeCmsApi', () => {
  it('识别苹果CMS接口', () => {
    expect(looksLikeCmsApi('https://x.com/api.php/provide/vod')).toBe(true)
    expect(looksLikeCmsApi('http://x.com/custom/api.php')).toBe(true)
  })
  it('排除直播地址与非法值', () => {
    expect(looksLikeCmsApi('https://x.com/live.m3u8')).toBe(false)
    expect(looksLikeCmsApi('csp_XiaoFang')).toBe(false)
    expect(looksLikeCmsApi(123)).toBe(false)
  })
})

describe('parseSubscription', () => {
  it('解析 TVBox 配置（sites 数组）', () => {
    const text = JSON.stringify({
      sites: [
        { key: 'a', name: '源A', type: 1, api: 'https://a.com/api.php/provide/vod' },
        { key: 'b', name: '直播', type: 3, api: 'https://b.com/live.m3u8' },
        { key: 'c', name: 'CMS自定义', type: 1, api: 'csp_XiaoFang' }
      ]
    })
    const parsed = parseSubscription(text)
    expect(parsed.sources.map((s) => s.name)).toEqual(['源A'])
    expect(parsed.liveUrls.map((l) => l.name)).toEqual(['直播'])
    expect(parsed.skipped).toBe(1)
  })

  it('解析 LibreTV-SourceList 风格 JSON', () => {
    const text = JSON.stringify({
      sources: [
        { name: '站点1', api: 'https://one.com/api.php/provide/vod' },
        { name: '站点2', url: 'https://two.com/list.m3u' }
      ]
    })
    const parsed = parseSubscription(text)
    expect(parsed.sources).toHaveLength(1)
    expect(parsed.liveUrls).toHaveLength(1)
  })

  it('解析纯 URL 数组', () => {
    const text = JSON.stringify(['https://a.com/api.php/provide/vod', 'https://b.com/t.m3u8'])
    const parsed = parseSubscription(text)
    expect(parsed.sources).toHaveLength(1)
    expect(parsed.liveUrls).toHaveLength(1)
  })

  it('解析内嵌 M3U 文本', () => {
    const text = '#EXTM3U\n#EXTINF:-1 group-title="央视",CCTV1\nhttp://x.com/1.m3u8'
    const parsed = parseSubscription(text)
    expect(parsed.channels).toHaveLength(1)
    expect(parsed.channels[0].name).toBe('CCTV1')
  })

  it('第三方订阅不能通过自带字段授权局域网访问', () => {
    const parsed = parseSubscription(JSON.stringify({ sources: [
      { name: '内网点播', api: 'http://192.168.1.2/api.php/provide/vod', allowLocalNetwork: true },
      { name: '内网直播', url: 'http://192.168.1.3/list.m3u', allowLocalNetwork: true }
    ] }))
    const result = buildImport(parsed, { existingSourceApis: new Set(), existingLiveUrls: new Set() })
    expect(result.addedSources).toHaveLength(1)
    expect(result.addedLiveSources).toHaveLength(1)
    expect(result.addedSources[0].allowLocalNetwork).not.toBe(true)
    expect(result.addedLiveSources[0].allowLocalNetwork).not.toBe(true)
  })

  it('无效内容抛错', () => {
    expect(() => parseSubscription('这不是订阅')).toThrow()
  })

  it('去重参数后的 API 地址', () => {
    const text = JSON.stringify({ sites: [{ name: 'A', api: 'https://a.com/api.php/provide/vod?ac=detail&wd=x' }] })
    const parsed = parseSubscription(text)
    expect(parsed.sources[0].api).toBe('https://a.com/api.php/provide/vod')
  })
})
