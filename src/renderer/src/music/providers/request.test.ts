import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDefaultRequester,
  decodeHtmlEntities,
  parseLooseJson,
  requestText
} from './request'
import { installOfflineFetchGuard, textResponse } from './testUtils'

describe('providers/request.ts 宽松 JSON 解析', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('直接解析标准 JSON', () => {
    expect(parseLooseJson('{"a":1,"b":[true,null]}')).toEqual({ a: 1, b: [true, null] })
  })

  it('处理单引号伪 JSON：未引号 key、尾逗号、undefined、注释、外层括号', () => {
    const raw = `
      // 酷我伪 JSON 注释
      ({
        abslist: [
          { DC_TARGETID: 'MUSIC_1', SONGNAME: '测试歌', DURATION: 180, DESC: undefined, },
          { DC_TARGETID: "MUSIC_2", SONGNAME: "第二首", RATE: NaN, },
        ],
      });
    `
    const parsed = parseLooseJson(raw) as {
      abslist: Array<Record<string, unknown>>
    }
    expect(parsed.abslist).toHaveLength(2)
    expect(parsed.abslist[0]).toEqual({
      DC_TARGETID: 'MUSIC_1',
      SONGNAME: '测试歌',
      DURATION: 180,
      DESC: null
    })
    expect(parsed.abslist[1]).toEqual({ DC_TARGETID: 'MUSIC_2', SONGNAME: '第二首', RATE: null })
  })

  it('安全处理转义单引号、反斜杠、嵌套花括号与双引号字符串', () => {
    const raw = String.raw`{
      name: 'It\'s \\ OK {a: "b", list: [1,2]} \\u0026 done',
      rawUnicode: '\u4F60\u597D',
      path: 'C:\\music\\a.mp3',
      quote: '他说 "你好" 以及 \\',
      nested: ['{not: json,}', "double \"quoted\" {x}"]
    }`
    const parsed = parseLooseJson(raw) as Record<string, unknown>
    expect(parsed.name).toBe('It\'s \\ OK {a: "b", list: [1,2]} \\u0026 done')
    expect(parsed.rawUnicode).toBe('你好')
    expect(parsed.path).toBe('C:\\music\\a.mp3')
    const bs = String.fromCharCode(92)
    expect(parsed.quote).toBe('他说 "你好" 以及 ' + bs)
    expect(parsed.nested).toEqual(['{not: json,}', 'double "quoted" {x}'])
  })

  it('不执行字符串中的任何 JS 表达式（无 eval / new Function）', () => {
    const flagKey = '__libretvLooseJsonShouldNotRun'
    delete (globalThis as Record<string, unknown>)[flagKey]
    const raw = String.raw`{ payload: 'globalThis.${flagKey} = true; ({x:1})', fn: undefined }`
      .replace('${flagKey}', flagKey)
    const parsed = parseLooseJson(raw) as Record<string, unknown>
    expect(parsed.payload).toContain('globalThis')
    expect((globalThis as Record<string, unknown>)[flagKey]).toBeUndefined()
  })
})

describe('providers/request.ts HTML 实体解码', () => {
  it('支持命名实体、十进制与十六进制数值实体', () => {
    expect(decodeHtmlEntities('&amp; &quot; &#39; &apos; &lt; &gt; &nbsp;')).toBe('& " \' \' < >  ')
    expect(decodeHtmlEntities('&#123;json&#125;')).toBe('{json}')
    expect(decodeHtmlEntities('&#x1F600;&#X4F60')).toBe('😀你')
    expect(decodeHtmlEntities('&mdash;&hellip;&middot;')).toBe('—…·')
  })

  it('单遍解码不重复展开，未知或非法实体原样保留', () => {
    expect(decodeHtmlEntities('&amp;lt;')).toBe('&lt;')
    expect(decodeHtmlEntities('&unknownentity;')).toBe('&unknownentity;')
    expect(decodeHtmlEntities('AT&T')).toBe('AT&T')
    expect(decodeHtmlEntities('&#x110000;')).toBe('&#x110000;')
    expect(decodeHtmlEntities('')).toBe('')
  })

  it('支持带引号嵌套的 FMA data-track-info 属性解码后 JSON.parse', () => {
    const json = JSON.stringify({ id: 12, title: 'Rock & Roll "Live"', artistName: "O'Neil" })
    const attr = json
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
    const parsed = JSON.parse(decodeHtmlEntities(attr))
    expect(parsed).toEqual({ id: 12, title: 'Rock & Roll "Live"', artistName: "O'Neil" })
  })
})

describe('requestText 与 createDefaultRequester', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('HTTP 错误状态抛出异常，200 返回文本', async () => {
    const ok = await requestText(async () => textResponse('hello'), { url: 'https://example.test/a' })
    expect(ok).toBe('hello')
    await expect(
      requestText(async () => textResponse('err', 503), { url: 'https://example.test/b' })
    ).rejects.toThrow(/503/)
  })

  it('createDefaultRequester 优先调用 window.libretv.music.request', async () => {
    const bridgeSpy = vi.fn(async () => textResponse('from-bridge'))
    vi.stubGlobal('window', { libretv: { music: { request: bridgeSpy } } })
    const requester = createDefaultRequester()
    const res = await requester({ url: 'https://music.163.com/api/test', method: 'GET' })
    expect(res.text).toBe('from-bridge')
    expect(bridgeSpy).toHaveBeenCalledTimes(1)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('无桥时回退到 fetchBoundedText（测试中 mock fetch，不联网）', async () => {
    vi.stubGlobal('window', {})
    const fakeFetch = vi.fn(async () =>
      new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    )
    vi.stubGlobal('fetch', fakeFetch)
    const requester = createDefaultRequester()
    const res = await requester({
      url: 'https://search.kuwo.cn/r.s',
      method: 'POST',
      form: { all: '晴天', pn: 0 }
    })
    expect(res.status).toBe(200)
    expect(res.text).toBe('{"ok":true}')
    expect(fakeFetch).toHaveBeenCalledTimes(1)
  })
})
