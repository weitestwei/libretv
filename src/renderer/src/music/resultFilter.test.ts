import { describe, expect, it } from 'vitest'
import type { MusicTrack } from './types'
import { filterMusicResults, sortMusicResults, summarizeSourceOutcomes } from './resultFilter'

function t(id: string, patch: Partial<MusicTrack>): MusicTrack {
  return { id, title: id, artist: 'A', duration: 200, source: 'online', addedAt: 1, ...patch }
}

describe('resultFilter', () => {
  const list = [
    t('n1', { provider: 'netease', quality: 'flac' }),
    t('c1', { provider: 'ccmixter', quality: 'flac' }),
    t('a1', { provider: 'audius', quality: '320k', downloadable: true }),
    t('audius-locked', { provider: 'audius', quality: '320k' }),
    t('q1', { provider: 'qq', quality: '128k' })
  ]

  it('按开放曲库、商业曲库、无损与可下载过滤', () => {
    expect(filterMusicResults(list, 'open').map((x) => x.id)).toEqual(['c1', 'a1', 'audius-locked'])
    expect(filterMusicResults(list, 'commercial').map((x) => x.id)).toEqual(['n1', 'q1'])
    expect(filterMusicResults(list, 'lossless').map((x) => x.id)).toEqual(['n1', 'c1'])
    // 商业源禁止下载，CC 源允许下载
    expect(filterMusicResults(list, 'downloadable').map((x) => x.id)).toEqual(['c1', 'a1'])
  })

  it('音质优先排序与未知时长排最后', () => {
    expect(sortMusicResults(list, 'quality')[0]?.quality).toBe('flac')
    const d = [t('zero', { duration: 0 }), t('short', { duration: 120 }), t('long', { duration: 300 })]
    expect(sortMusicResults(d, 'duration').map((x) => x.id)).toEqual(['short', 'long', 'zero'])
  })

  it('汇总多源执行结果统计', () => {
    const summary = summarizeSourceOutcomes(
      {
        a: { loading: false, tracks: [1], error: '', done: true },
        b: { loading: true, tracks: [], error: '', done: false },
        c: { loading: false, tracks: [], error: 'timeout', done: true }
      },
      ['a', 'b', 'c']
    )
    expect(summary).toEqual({ loadingSources: 1, doneSources: 2, failedSources: 1, succeededSources: 1 })
  })
})
