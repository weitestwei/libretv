import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OnlineProvider } from '../types'
import type { MusicSourceAdapter } from './types'
import { dedupeTracks, rerankTracks, searchAllSources } from './search'
import { installOfflineFetchGuard, makeTrack } from './testUtils'

function stubAdapter(
  key: OnlineProvider,
  search: MusicSourceAdapter['search']
): MusicSourceAdapter {
  return {
    descriptor: {
      key,
      name: key,
      short: key,
      accent: '#000',
      defaultEnabled: true,
      supportsLossless: false,
      canDownload: false,
      note: '',
      homepage: ''
    },
    search,
    resolve: async () => ({ url: 'https://example.test/a.mp3', ext: 'mp3', quality: '128k' })
  }
}

describe('providers/search.ts 重排与去重', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('rerankTracks 标题完全匹配优先，伴奏/翻唱/cover 降权且优先于无损加成', () => {
    const input = [
      makeTrack({ id: 'a', title: '晴天 (翻唱)', artist: '某翻唱', quality: 'flac' }),
      makeTrack({ id: 'b', title: '晴天 伴奏', artist: '乐队', quality: 'flac' }),
      makeTrack({ id: 'c', title: '晴天live karaoke', artist: '某人', quality: 'flac' }),
      makeTrack({ id: 'd', title: '晴天 KTV版', artist: '某人', quality: '320k' }),
      makeTrack({ id: 'e', title: '晴天', artist: '周杰伦', quality: '128k' }),
      makeTrack({ id: 'f', title: '晴天 cover', artist: '某人', quality: 'flac' })
    ]
    const snapshot = input.map((t) => t.id)
    const ranked = rerankTracks(input, '晴天')
    expect(ranked[0].id).toBe('e')
    expect(input.map((t) => t.id)).toEqual(snapshot) // 不修改入参数组

    const coverIdx = ranked.findIndex((t) => t.id === 'a')
    expect(coverIdx).toBeGreaterThan(ranked.findIndex((t) => t.id === 'e'))
  })

  it('rerankTracks 无空格中文整词匹配、分词匹配与无损优先、稳定排序', () => {
    const tracks = [
      makeTrack({ id: 'lossy-exact', title: '夜曲', artist: '周杰伦', quality: '128k' }),
      makeTrack({ id: 'lossless-exact', title: '夜曲', artist: '周杰伦', quality: 'flac' }),
      makeTrack({ id: 'partial', title: '夜曲前奏版', artist: '周杰伦', quality: 'flac' })
    ]
    const ranked = rerankTracks(tracks, '夜曲')
    expect(ranked.map((t) => t.id)).toEqual(['lossless-exact', 'lossy-exact', 'partial'])

    const byBoth = rerankTracks(
      [
        makeTrack({ id: 'only-title', title: '晴天', artist: '别人', quality: 'flac' }),
        makeTrack({ id: 'both', title: '晴天', artist: '周杰伦' }),
        makeTrack({ id: 'other', title: ' unrelated ', artist: 'unknown', quality: 'flac' })
      ],
      '周杰伦 晴天'
    )
    expect(byBoth[0].id).toBe('both')

    // 分数相同时保持原始稳定顺序
    const stable = rerankTracks(
      [makeTrack({ id: 's1', title: '同分', artist: '甲' }), makeTrack({ id: 's2', title: '同分', artist: '乙' })],
      '不存在的关键词'
    )
    expect(stable.map((t) => t.id)).toEqual(['s1', 's2'])
  })

  it('dedupeTracks 同一 id 去重，不同来源（不同 id 前缀）均保留', () => {
    const deduped = dedupeTracks([
      makeTrack({ id: 'kuwo-1', provider: 'kuwo', title: '第一首' }),
      makeTrack({ id: 'qq-1', provider: 'qq', title: '第一首' }),
      makeTrack({ id: 'kuwo-1', provider: 'kuwo', title: '重复的第一首' })
    ])
    expect(deduped.map((t) => t.id)).toEqual(['kuwo-1', 'qq-1'])
    expect(deduped[0].title).toBe('第一首')
  })
})

describe('providers/search.ts searchAllSources 隔离与取消', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('单源报错/超时不会 reject 整体，其余源正常返回并逐源回调', async () => {
    const adapterKuwo = stubAdapter('kuwo', async () => {
      await new Promise((r) => setTimeout(r, 5))
      return [
        makeTrack({ id: 'kuwo-1', title: '晴天', provider: 'kuwo' }),
        makeTrack({ id: 'kuwo-1', title: '晴天', provider: 'kuwo' }) // 同源重复 id 被 dedupe
      ]
    })
    const adapterQq = stubAdapter('qq', async () => {
      await new Promise((r) => setTimeout(r, 10))
      throw new Error('QQ 接口 502')
    })
    const adapterKugou = stubAdapter('kugou', () => new Promise(() => {})) // 永不 resolve，触发超时

    const streamed: string[] = []
    const result = await searchAllSources('晴天', {
      sourceKeys: ['kuwo', 'qq', 'kugou'],
      limit: 10,
      timeoutMs: 50,
      adapters: { kuwo: adapterKuwo, qq: adapterQq, kugou: adapterKugou },
      onSourceResult: (outcome) => streamed.push(outcome.source)
    })

    expect(streamed).toEqual(['kuwo', 'qq', 'kugou'])
    expect(result.keyword).toBe('晴天')
    expect(result.total).toBe(1)
    expect(result.sources.kuwo).toMatchObject({ source: 'kuwo', count: 1, error: null })
    expect(result.sources.kuwo.tracks).toHaveLength(1)
    expect(result.sources.kuwo.tracksResult).toEqual(result.sources.kuwo.tracks)
    expect(result.sources.qq.count).toBe(0)
    expect(result.sources.qq.tracks).toEqual([])
    expect(result.sources.qq.error).toContain('QQ 接口 502')
    expect(result.sources.kugou.error).toBe('搜索超时')
    expect(result.sources.kugou.tracks).toEqual([])
  })

  it('支持通过 options.requester 驱动默认注册适配器（真实 kuwo 映射逻辑）', async () => {
    const fakeRequester = vi.fn(async (req: { url: string }) => ({
      text: JSON.stringify({ abslist: [{ DC_TARGETID: 'MUSIC_42', SONGNAME: '安静', ARTIST: '周杰伦' }] }),
      status: 200,
      contentType: 'application/json'
    }))
    const result = await searchAllSources('安静', {
      sourceKeys: ['kuwo'],
      requester: fakeRequester,
      timeoutMs: 1000
    })
    expect(result.sources.kuwo.error).toBeNull()
    expect(result.total).toBe(1)
    expect(result.sources.kuwo.tracks[0]).toMatchObject({ provider: 'kuwo', providerId: '42', title: '安静' })
  })

  it('外部 signal abort 时立即中止所有源并抛 AbortError，不当成单源 error', async () => {
    const controller = new AbortController()
    let abortedInsideCount = 0
    const neverAdapter = (key: OnlineProvider): MusicSourceAdapter =>
      stubAdapter(key, (_kw, opts) =>
        new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener(
            'abort',
            () => {
              abortedInsideCount += 1
              reject(opts.signal?.reason ?? new DOMException('aborted', 'AbortError'))
            },
            { once: true }
          )
        })
      )

    const onSourceResult = vi.fn()
    const pending = searchAllSources('测试', {
      sourceKeys: ['kuwo', 'qq'],
      signal: controller.signal,
      timeoutMs: 5000,
      adapters: { kuwo: neverAdapter('kuwo'), qq: neverAdapter('qq') },
      onSourceResult
    })
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    setTimeout(() => controller.abort(), 20)
    await assertion
    expect(onSourceResult).not.toHaveBeenCalled()
    expect(abortedInsideCount).toBe(2)
  })

  it('调用前已 abort 的 signal 直接抛 AbortError', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      searchAllSources('abc', { sourceKeys: ['kuwo'], signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})

function reqUrlHost(url: string | undefined): string {
  return url ? new URL(url).host : ''
}
