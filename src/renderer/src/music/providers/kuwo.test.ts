import { beforeEach, describe, expect, it } from 'vitest'
import { createKuwoSourceAdapter, parseKuwoSearchText } from './kuwo'
import { createRecordingRequester, installOfflineFetchGuard, jsonResponse, textResponse } from './testUtils'

const KUWO_PSEUDO_JSON = String.raw`{abslist:[
  {DC_TARGETID:'MUSIC_88221',SONGNAME:'It\'s \\u0026 Roll \\ {live} [1]',ARTIST:'A\\B',ALBUM:'专辑',DURATION:201,FORMATS:'FLAC,MP3H',web_albumpic_short:'/abc/cover.jpg',},
  {MUSICRID:'MUSIC_88222',SONGNAME:'简单\u0026干净',FORMATS:'MP3320',DURATION:'180',},
],}`

describe('providers/kuwo.ts', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('搜索解析单引号伪 JSON 并映射 rid、音质、标签与封面', async () => {
    const { requester, calls } = createRecordingRequester(() => textResponse(KUWO_PSEUDO_JSON))
    const adapter = createKuwoSourceAdapter({ requester })
    const tracks = await adapter.search('测试 & 摇滚', { limit: 10 })
    expect(calls).toHaveLength(1)
    const reqUrl = new URL(calls[0].url)
    expect(reqUrl.protocol).toBe('https:')
    expect(reqUrl.origin + reqUrl.pathname).toBe('https://search.kuwo.cn/r.s')
    expect(reqUrl.searchParams.get('all')).toBe('测试 & 摇滚')
    expect(reqUrl.searchParams.get('ft')).toBe('music')
    expect(reqUrl.searchParams.get('rformat')).toBe('json')
    expect(calls[0].headers?.Referer).toBe('https://www.kuwo.cn/')

    expect(tracks).toHaveLength(2)
    expect(tracks[0]).toMatchObject({
      id: 'kuwo-88221',
      provider: 'kuwo',
      providerId: '88221',
      title: "It's & Roll \\ {live} [1]",
      artist: 'A\\B',
      album: '专辑',
      duration: 201,
      quality: 'flac',
      downloadable: false,
      cover: 'https://img1.kuwo.cn/star/albumcover/abc/cover.jpg'
    })
    expect(tracks[0].url).toBeUndefined()
    expect(tracks[0].tags).toContain('FLAC')
    expect(tracks[1].providerId).toBe('88222')
    expect(tracks[1].title).toBe('简单&干净')
    expect(tracks[1].quality).toBe('320k')
  })

  it('parseKuwoSearchText 兼容 musiclist 与纯 JSON', () => {
    const tracks = parseKuwoSearchText('{"musiclist":[{"MUSICRID":"MUSIC_77","SONGNAME":"纯JSON"}]}')
    expect(tracks).toHaveLength(1)
    expect(tracks[0].providerId).toBe('77')
  })

  it('resolve preferLossless 时 2000kflac 非无损跳过并降级到 320kmp3，mgg 归一为 mp3', async () => {
    const seenBr: string[] = []
    const { requester } = createRecordingRequester((req) => {
      const u = new URL(req.url)
      expect(req.headers?.['User-Agent']).toBe('okhttp/3.10.0')
      expect(u.searchParams.get('type')).toBe('convert_url_with_sign')
      const br = u.searchParams.get('br') || ''
      seenBr.push(br)
      if (br === '2000kflac') {
        return jsonResponse({ data: { url: 'https://kw.cdn.test/a.mp3', format: 'mp3', bitrate: 320 } })
      }
      if (br === '320kmp3') {
        return jsonResponse({ data: { url: 'https://kw.cdn.test/b.mgg', format: 'mgg', bitrate: 320000 } })
      }
      return jsonResponse({ data: {} })
    })
    const adapter = createKuwoSourceAdapter({ requester })
    const tracks = await createKuwoSourceAdapter({
      requester: createRecordingRequester(() =>
        textResponse("{abslist:[{DC_TARGETID:'MUSIC_88221',SONGNAME:'t',FORMATS:'FLAC'}]}")
      ).requester
    }).search('t')
    const result = await adapter.resolve(tracks[0], { preferLossless: true })
    expect(seenBr).toEqual(['2000kflac', '320kmp3'])
    expect(result.url).toBe('https://kw.cdn.test/b.mgg')
    expect(result.ext).toBe('mp3')
    expect(result.quality).toBe('320k')
    expect(result.bitrate).toBe(320)
    expect(result.headers?.Referer).toBe('https://www.kuwo.cn/')
  })

  it('resolve 2000kflac 返回真无损直接命中，非 preferLossless 直接走 320kmp3', async () => {
    const { requester, calls } = createRecordingRequester((req) => {
      const br = new URL(req.url).searchParams.get('br')
      if (br === '2000kflac') {
        return jsonResponse({ data: { url: 'https://kw.cdn.test/a.flac', format: 'flac', bitrate: 850 } })
      }
      return jsonResponse({ data: { url: 'https://kw.cdn.test/a320.mp3', format: 'mp3', bitrate: 320 } })
    })
    const adapter = createKuwoSourceAdapter({ requester })
    const base = { id: 'kuwo-9', title: 't', artist: 'a', duration: 100, source: 'online' as const, provider: 'kuwo' as const, providerId: '9', addedAt: 1 }

    const flac = await adapter.resolve(base, { preferLossless: true })
    expect(flac.quality).toBe('flac')
    expect(flac.ext).toBe('flac')
    expect(calls).toHaveLength(1)

    calls.length = 0
    const lossy = await adapter.resolve(base, { preferLossless: false })
    expect(lossy.quality).toBe('320k')
    expect(calls).toHaveLength(1)
    expect(new URL(calls[0].url).searchParams.get('br')).toBe('320kmp3')
  })

  it('resolve 320kmp3 异常后继续降级到 128kmp3', async () => {
    const { requester } = createRecordingRequester((req) => {
      const br = new URL(req.url).searchParams.get('br')
      if (br === '320kmp3') return textResponse('server error', 500)
      return jsonResponse({ data: { url: 'https://kw.cdn.test/128.mp3', format: 'mp3' } })
    })
    const adapter = createKuwoSourceAdapter({ requester })
    const result = await adapter.resolve(
      { id: 'kuwo-9', title: 't', artist: 'a', duration: 100, source: 'online', provider: 'kuwo', providerId: '9', addedAt: 1 },
      { preferLossless: true }
    )
    expect(result.quality).toBe('128k')
    expect(result.url).toBe('https://kw.cdn.test/128.mp3')
  })

  it('lyrics 把 lrclist 转成标准 [mm:ss.xx] LRC', async () => {
    const { requester } = createRecordingRequester(() =>
      jsonResponse({
        data: {
          lrclist: [
            { time: '0.5', line: '第一句' },
            { time: 65.25, line: ' 第二句 ' }
          ]
        }
      })
    )
    const adapter = createKuwoSourceAdapter({ requester })
    const lrc = await adapter.lyrics!({
      id: 'kuwo-9',
      providerId: '9',
      title: 't',
      artist: 'a',
      duration: 100,
      source: 'online',
      provider: 'kuwo',
      addedAt: 1
    })
    expect(lrc).toBe('[00:00.50]第一句\n[01:05.25]第二句')
  })
})
