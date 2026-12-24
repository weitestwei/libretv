import { beforeEach, describe, expect, it } from 'vitest'
import type { MusicTrack } from './types'
import {
  applyProviderSourceOutcome,
  buildInitialProviderSources,
  combineProviderTracks,
  mergeProviderTracks,
  type ProviderSourceState
} from './useProviderSearch'

function track(partial: Partial<MusicTrack> & { id: string }): MusicTrack {
  return {
    title: partial.title ?? partial.id,
    artist: partial.artist ?? '歌手',
    duration: partial.duration ?? 180,
    source: 'online',
    addedAt: 1,
    ...partial
  }
}

describe('useProviderSearch 纯逻辑', () => {
  beforeEach(() => {
    // 纯函数测试，确保不触碰网络
  })

  it('buildInitialProviderSources 初始化 loading/done 标志', () => {
    const loadingMap = buildInitialProviderSources(['kuwo', 'qq'], true)
    expect(loadingMap.kuwo).toEqual({ loading: true, tracks: [], error: '', ms: 0, done: false })
    expect(loadingMap.qq.done).toBe(false)
    const doneMap = buildInitialProviderSources(['kuwo'], false)
    expect(doneMap.kuwo).toMatchObject({ loading: false, done: true })
  })

  it('combineProviderTracks 合并各源结果、同 id 去重、跨源保留并重排（翻唱降权、无损优先）', () => {
    const sources: Record<string, ProviderSourceState> = {
      kuwo: {
        loading: false,
        done: true,
        error: '',
        ms: 20,
        tracks: [
          track({ id: 'kuwo-1', title: '晴天 (翻唱)', artist: '翻唱者', quality: 'flac', provider: 'kuwo' }),
          track({ id: 'kuwo-2', title: '晴天', artist: '周杰伦', quality: '128k', provider: 'kuwo' })
        ]
      },
      qq: {
        loading: false,
        done: true,
        error: '',
        ms: 30,
        tracks: [
          track({ id: 'qq-1', title: '晴天', artist: '周杰伦', quality: 'flac', provider: 'qq' }),
          track({ id: 'kuwo-2', title: '晴天', artist: '周杰伦', quality: '128k', provider: 'kuwo' }) // 重复 id
        ]
      }
    }

    const merged = combineProviderTracks(sources, '晴天')
    expect(merged).toHaveLength(3)
    // 精确非翻唱排最前（同为精确非翻唱时 flac 优于 128k）
    expect(merged[0].id).toBe('qq-1')
    expect(merged[1].id).toBe('kuwo-2')
    expect(merged[2].id).toBe('kuwo-1')
    expect(mergeProviderTracks(sources, '晴天')).toEqual(merged)
  })

  it('applyProviderSourceOutcome 单源结果到达时更新对应源状态，不改动其他源', () => {
    const initial = buildInitialProviderSources(['kuwo', 'qq'], true)
    const after = applyProviderSourceOutcome(initial, {
      source: 'kuwo',
      tracks: [track({ id: 'kuwo-9', title: '新歌' })],
      error: null,
      ms: 35
    })
    expect(after.kuwo).toMatchObject({
      loading: false,
      done: true,
      error: '',
      ms: 35
    })
    expect(after.kuwo.tracks).toHaveLength(1)
    expect(after.qq.loading).toBe(true)
    expect(after.qq.done).toBe(false)

    const combined = combineProviderTracks(after, '新歌')
    expect(combined.map((t) => t.id)).toEqual(['kuwo-9'])
  })

  it('关键词为空时合并结果保持去重顺序（重排不抛错）', () => {
    const merged = combineProviderTracks(
      { kuwo: { tracks: [track({ id: 'a', title: '甲' }), track({ id: 'b', title: '乙' })] } },
      '   '
    )
    expect(merged.map((t) => t.id)).toEqual(['a', 'b'])
  })
})
