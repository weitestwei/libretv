import { beforeEach, describe, expect, it } from 'vitest'
import { createFiveSingSourceAdapter } from './fivesing'
import { createRecordingRequester, installOfflineFetchGuard, jsonResponse } from './testUtils'

describe('providers/fivesing.ts', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('搜索映射 providerId 为 songId:typeEname 并写入 providerMeta', async () => {
    const { requester, calls } = createRecordingRequester(() =>
      jsonResponse({
        list: [
          { songId: 998, typeEname: 'yc', typeName: '原创', songName: '原创曲 <em>好</em>', singer: '独立音乐人', ext: 'mp3' },
          { songId: 997, typeEname: 'bz', typeName: '伴奏', songName: '伴奏曲', singer: '乐手' }
        ]
      })
    )
    const adapter = createFiveSingSourceAdapter({ requester })
    const tracks = await adapter.search('原创', { limit: 10 })
    expect(calls[0].headers?.Referer).toBe('https://5sing.kugou.com/')
    expect(tracks[0]).toMatchObject({
      id: 'fivesing-998:yc',
      provider: 'fivesing',
      providerId: '998:yc',
      title: '原创曲 好',
      artist: '独立音乐人',
      duration: 0,
      quality: '320k',
      downloadable: false,
      providerMeta: expect.objectContaining({ songId: '998', songType: 'yc' })
    })
    expect(tracks[1].providerId).toBe('997:bz')
  })

  it('resolve 精确按 key[:-3] 取 ext/size，squrl -> backup -> hqurl -> lqurl 顺序', async () => {
    // squrl 为空 -> 取 squrl_backup
    const backupReq = createRecordingRequester(() =>
      jsonResponse({
        data: {
          squrl: '',
          squrl_backup: 'https://5sing.test/sq_backup.mp3',
          sqext: 'mp3',
          sqsize: 8888888,
          hqurl: 'https://5sing.test/hq.mp3'
        }
      })
    )
    const adapter = createFiveSingSourceAdapter({ requester: backupReq.requester })
    const track = makeTrackLike('998:yc')
    const res = await adapter.resolve(track)
    expect(res.url).toBe('https://5sing.test/sq_backup.mp3')
    expect(res.ext).toBe('mp3')
    expect(res.size).toBe(8888888)
    expect(res.quality).toBe('320k')
    expect(res.headers?.Referer).toBe('https://5sing.kugou.com/')
    expect(backupReq.calls[0].url).toContain('songid=998')
    expect(backupReq.calls[0].url).toContain('songtype=yc')

    // sq 全部非 http -> 降到 hqurl，hqext 非标准时按 qualityFrom 判音质
    const hqReq = createRecordingRequester(() =>
      jsonResponse({
        data: {
          squrl: 'not-http',
          squrl_backup: '',
          hqurl: 'https://5sing.test/hq.m4a',
          hqext: 'm4a',
          hqsize: 5000,
          lqurl: 'https://5sing.test/lq.mp3',
          lqsize: 1000
        }
      })
    )
    const hqRes = await createFiveSingSourceAdapter({ requester: hqReq.requester }).resolve(track)
    expect(hqRes.url).toBe('https://5sing.test/hq.m4a')
    expect(hqRes.ext).toBe('m4a')
    expect(hqRes.size).toBe(5000)

    // sq、hq 均空 -> lqurl 128k
    const lqReq = createRecordingRequester(() =>
      jsonResponse({
        data: { lqurl: 'https://5sing.test/lq.mp3', lqext: 'mp3', lqsize: 1234 }
      })
    )
    const lqRes = await createFiveSingSourceAdapter({ requester: lqReq.requester }).resolve(track)
    expect(lqRes.url).toBe('https://5sing.test/lq.mp3')
    expect(lqRes.quality).toBe('128k')
    expect(lqRes.bitrate).toBe(128)

    const emptyReq = createRecordingRequester(() => jsonResponse({ data: {} }))
    await expect(
      createFiveSingSourceAdapter({ requester: emptyReq.requester }).resolve(track)
    ).rejects.toThrow(/5sing/)
  })

  it('lyrics 读取 dynamicWords', async () => {
    const { requester, calls } = createRecordingRequester(() =>
      jsonResponse({ data: { dynamicWords: '[00:01.00]歌词\r\n' } })
    )
    const adapter = createFiveSingSourceAdapter({ requester })
    const lrc = await adapter.lyrics!(makeTrackLike('998:fc'))
    expect(lrc).toBe('[00:01.00]歌词')
    expect(calls[0].url).toContain('newget')
    expect(calls[0].url).toContain('songtype=fc')
  })
})

function makeTrackLike(providerId: string) {
  const [songId, songType] = providerId.split(':')
  return {
    id: `fivesing-${providerId}`,
    provider: 'fivesing' as const,
    providerId,
    providerMeta: { songId, songType },
    title: 't',
    artist: 'a',
    duration: 0,
    source: 'online' as const,
    downloadable: false,
    addedAt: 1
  }
}
