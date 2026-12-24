import { beforeEach, describe, expect, it } from 'vitest'
import { createNeteaseSourceAdapter } from './netease'
import { createRecordingRequester, installOfflineFetchGuard, jsonResponse, makeTrack, textResponse } from './testUtils'

describe('providers/netease.ts', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('优先官方 cloudsearch 并映射 maxbr 音质、封面参数、标签与 downloadable=false', async () => {
    const { requester, calls } = createRecordingRequester(() =>
      jsonResponse({
        code: 200,
        result: {
          songs: [
            {
              id: 347230,
              name: '海阔天空',
              dt: 326000,
              fee: 1,
              ar: [{ name: 'Beyond' }],
              al: { name: '乐与怒', picUrl: 'http://p1.music.126.net/cover.jpg' },
              privilege: { maxbr: 999000 }
            },
            {
              id: 2,
              name: '320曲',
              dt: 120500,
              ar: [],
              al: { picUrl: 'https://p1.music.126.net/x.jpg?param=100y100' },
              privilege: { maxbr: 320000 }
            }
          ]
        }
      })
    )
    const adapter = createNeteaseSourceAdapter({ requester })
    const tracks = await adapter.search('海阔天空', { limit: 12 })
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].form).toMatchObject({ s: '海阔天空', type: 1, limit: 12, offset: 0 })
    expect(calls[0].headers?.Referer).toBe('https://music.163.com/')

    expect(tracks[0]).toMatchObject({
      id: 'netease-347230',
      provider: 'netease',
      providerId: '347230',
      artist: 'Beyond',
      album: '乐与怒',
      duration: 326,
      cover: 'https://p1.music.126.net/cover.jpg?param=240y240',
      quality: 'flac',
      downloadable: false
    })
    expect(tracks[0].url).toBeUndefined()
    expect(tracks[0].tags).toContain('FLAC')
    expect(tracks[1].quality).toBe('320k')
    expect(tracks[1].cover).toBe('https://p1.music.126.net/x.jpg?param=100y100')
    expect(tracks[1].artist).toBe('未知歌手')
  })

  it('官方搜索失败或空结果回退到 Meting searchFallback，并强制 downloadable=false', async () => {
    const { requester } = createRecordingRequester(() => jsonResponse({ code: 500, result: { songs: [] } }))
    const searchFallback = async () => [
      makeTrack({
        id: 'netease-777',
        provider: 'netease',
        providerId: '777',
        title: 'Meting 兜底',
        url: 'https://met.liiiu.cn/meting/api?server=netease&type=url&id=777'
      })
    ]
    const adapter = createNeteaseSourceAdapter({ requester, searchFallback })
    const tracks = await adapter.search('测试', { limit: 5 })
    expect(tracks).toHaveLength(1)
    expect(tracks[0].providerId).toBe('777')
    expect(tracks[0].downloadable).toBe(false)
    expect(tracks[0].url).toContain('id=777')
  })

  it('resolve 官方 player url 优先（body 和 query 都带参数），失败回退 track.url 或 Meting 构造地址', async () => {
    const { requester, calls } = createRecordingRequester(() =>
      jsonResponse({
        code: 200,
        data: [{ url: 'https://music.126.net/song.mp3', br: 320000, size: 8000000, time: 200000 }]
      })
    )
    const adapter = createNeteaseSourceAdapter({ requester })
    const track = makeTrack({ id: 'netease-347230', provider: 'netease', providerId: '347230', title: '歌' })
    const res = await adapter.resolve(track)
    expect(res.url).toBe('https://music.126.net/song.mp3')
    expect(res.quality).toBe('320k')
    expect(res.bitrate).toBe(320)
    expect(res.headers?.Referer).toBe('https://music.163.com/')
    const reqUrl = new URL(calls[0].url)
    expect(reqUrl.searchParams.get('level')).toBe('exhigh')
    expect(JSON.parse(reqUrl.searchParams.get('ids') || '[]')).toEqual([347230])
    expect(JSON.parse(String(calls[0].form?.ids))).toEqual([347230])

    // 官方失败 -> track.url
    const failAdapter = createNeteaseSourceAdapter({
      requester: createRecordingRequester(() => textResponse('bad gateway', 502)).requester
    })
    const fallbackWithUrl = await failAdapter.resolve({ ...track, url: 'https://met.example/url.mp3' })
    expect(fallbackWithUrl.url).toBe('https://met.example/url.mp3')

    const fallbackNoUrl = await failAdapter.resolve({ ...track, url: undefined })
    expect(fallbackNoUrl.url).toBe('https://met.liiiu.cn/meting/api?server=netease&type=url&id=347230')
  })

  it('lyrics 优先 fetchNeteaseLyric（lyricFallback），失败或空时尝试官方 lrc.lyric', async () => {
    const { requester, calls } = createRecordingRequester(() =>
      jsonResponse({ code: 200, lrc: { lyric: '[00:02.00]官方歌词\r\n' } })
    )
    const adapterFallbackEmpty = createNeteaseSourceAdapter({
      requester,
      lyricFallback: async () => ''
    })
    const lrc = await adapterFallbackEmpty.lyrics!(makeTrack({ id: 'netease-1', provider: 'netease', providerId: '1' }))
    expect(lrc).toBe('[00:02.00]官方歌词')
    expect(calls.some((c) => c.url.includes('/api/song/lyric'))).toBe(true)

    const adapterLyricFirst = createNeteaseSourceAdapter({
      requester,
      lyricFallback: async () => '[00:01.00]Meting歌词'
    })
    calls.length = 0
    const lrc2 = await adapterLyricFirst.lyrics!(makeTrack({ id: 'netease-1', provider: 'netease', providerId: '1' }))
    expect(lrc2).toBe('[00:01.00]Meting歌词')
    expect(calls).toHaveLength(0)
  })
})
