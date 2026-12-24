import { beforeEach, describe, expect, it } from 'vitest'
import { createQQSourceAdapter } from './qq'
import { createRecordingRequester, installOfflineFetchGuard, jsonResponse } from './testUtils'

const QQ_SEARCH_JSON = {
  data: {
    song: {
      list: [
        {
          songmid: 'abc123',
          songname: '稻香',
          singer: [{ name: '周杰伦' }],
          albummid: 'albm123',
          albumname: '魔杰座',
          interval: 223,
          sizeflac: 25000000,
          sizehires: 0,
          size320: 8000000
        },
        {
          songmid: 'def456',
          songname: '普通音质',
          singer: [{ name: '歌手' }, { name: '合唱' }],
          albummid: '',
          interval: 180,
          sizeflac: 0,
          sizehires: 0,
          size320: 0
        }
      ]
    }
  }
}

describe('providers/qq.ts', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('搜索映射 songmid、封面、歌手与音质', async () => {
    const { requester, calls } = createRecordingRequester(() => jsonResponse(QQ_SEARCH_JSON))
    const adapter = createQQSourceAdapter({ requester })
    const tracks = await adapter.search('稻香', { limit: 10 })
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://c.y.qq.com/soso/fcgi-bin/client_search_cp')
    expect(url.searchParams.get('w')).toBe('稻香')
    expect(calls[0].headers?.Referer).toBe('https://y.qq.com/')

    expect(tracks[0]).toMatchObject({
      id: 'qq-abc123',
      provider: 'qq',
      providerId: 'abc123',
      title: '稻香',
      artist: '周杰伦',
      album: '魔杰座',
      duration: 223,
      cover: 'https://y.gtimg.cn/music/photo_new/T002R300x300M000albm123.jpg',
      quality: 'flac',
      downloadable: false
    })
    expect(tracks[1].artist).toBe('歌手 / 合唱')
    expect(tracks[1].quality).toBe('128k')
  })

  it('resolve 依次降级 FLAC -> M800 -> M500，非 http purl 拼 sip[0]', async () => {
    const filenames: string[] = []
    const { requester } = createRecordingRequester((req) => {
      const dataParam = new URL(req.url).searchParams.get('data') || '{}'
      const parsed = JSON.parse(dataParam)
      const filename: string = parsed.req_0.param.filename[0]
      filenames.push(filename)
      if (filename.startsWith('F000')) {
        return jsonResponse({ req_0: { data: { midurlinfo: [{ purl: '' }], sip: ['https://sip.example.com/'] } } })
      }
      if (filename.startsWith('M800')) {
        return jsonResponse({
          req_0: {
            data: {
              midurlinfo: [{ purl: '/vkey/M800abc.mp3' }],
              sip: ['https://ws.stream.qqmusic.qq.com///']
            }
          }
        })
      }
      return jsonResponse({ req_0: { data: { midurlinfo: [{ purl: '' }] } } })
    })
    const adapter = createQQSourceAdapter({ requester })
    const resolved = await adapter.resolve(
      {
        id: 'qq-abc123',
        provider: 'qq',
        providerId: 'abc123',
        title: '稻香',
        artist: '周杰伦',
        duration: 223,
        source: 'online',
        addedAt: 1
      },
      { preferLossless: true }
    )
    expect(filenames).toEqual([
      'F000abc123abc123.flac',
      'M800abc123abc123.mp3'
    ])
    expect(resolved.url).toBe('https://ws.stream.qqmusic.qq.com/vkey/M800abc.mp3')
    expect(resolved.ext).toBe('mp3')
    expect(resolved.quality).toBe('320k')
    expect(resolved.headers?.Referer).toBe('https://y.qq.com/')
  })

  it('resolve preferLossless=false 跳过 FLAC，全空 purl 抛出会员提示', async () => {
    const filenames: string[] = []
    const { requester } = createRecordingRequester((req) => {
      const parsed = JSON.parse(new URL(req.url).searchParams.get('data') || '{}')
      filenames.push(parsed.req_0.param.filename[0])
      return jsonResponse({ req_0: { data: { midurlinfo: [{ purl: '' }] } } })
    })
    const adapter = createQQSourceAdapter({ requester })
    const track = {
      id: 'qq-abc123',
      provider: 'qq' as const,
      providerId: 'abc123',
      title: 'VIP',
      artist: '某人',
      duration: 200,
      source: 'online' as const,
      addedAt: 1
    }

    await expect(adapter.resolve(track, { preferLossless: false })).rejects.toThrow(
      /需要会员或该曲目未开放公开播放/
    )
    expect(filenames).toEqual(['M800abc123abc123.mp3', 'M500abc123abc123.mp3'])

    filenames.length = 0
    await expect(adapter.resolve(track, { preferLossless: true })).rejects.toThrow(
      /需要会员或该曲目未开放公开播放/
    )
    expect(filenames).toEqual([
      'F000abc123abc123.flac',
      'M800abc123abc123.mp3',
      'M500abc123abc123.mp3'
    ])
  })

  it('resolve 已含 http 的 purl 直接使用不拼 sip', async () => {
    const { requester } = createRecordingRequester(() =>
      jsonResponse({
        req_0: {
          data: {
            midurlinfo: [{ purl: 'https://direct.qq.com/M500.mp3' }],
            sip: ['https://other-sip.example/']
          }
        }
      })
    )
    const adapter = createQQSourceAdapter({ requester })
    const resolved = await adapter.resolve(
      { id: 'qq-m1', providerId: 'm1', title: 't', artist: 'a', duration: 10, source: 'online', addedAt: 1 },
      { preferLossless: false }
    )
    expect(resolved.url).toBe('https://direct.qq.com/M500.mp3')
    expect(resolved.quality).toBe('320k')
  })

  it('lyrics 对 lyric/trans 做 HTML 实体解码', async () => {
    const { requester, calls } = createRecordingRequester(() =>
      jsonResponse({ lyric: '[00:01.00]A &amp; B &quot;C&quot;&#33;\r\n', trans: '翻译' })
    )
    const adapter = createQQSourceAdapter({ requester })
    const lrc = await adapter.lyrics!({
      id: 'qq-abc123',
      providerId: 'abc123',
      title: 't',
      artist: 'a',
      duration: 10,
      source: 'online',
      addedAt: 1
    })
    expect(new URL(calls[0].url).searchParams.get('nobase64')).toBe('1')
    expect(lrc).toBe('[00:01.00]A & B "C"!')
  })
})
