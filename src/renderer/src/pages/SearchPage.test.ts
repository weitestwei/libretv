import { describe, expect, it, vi } from 'vitest'
import type { AggregatedItem, SourceStat } from '@shared/types'
import type { SearchPageResponse } from '@shared/search'
import { mergeSearchPage } from './SearchPage'

vi.mock('../mobile/platform', () => ({ isAndroid: false }))

function item(key: string, sources = ['a']): AggregatedItem {
  return {
    key, name: key,
    sources: sources.map((sourceId) => ({ sourceId, sourceName: sourceId, api: '', vod: { vod_id: key, vod_name: key } }))
  }
}
function stat(id: string, count: number): SourceStat {
  return { sourceId: id, sourceName: id, count, tookMs: 1, ok: true }
}
function response(items: AggregatedItem[], stats: SourceStat[], hasMore = true): SearchPageResponse {
  return { keyword: 'q', page: 2, items, stats, hasMore, pageCount: 0, total: items.length, cached: false }
}

describe('progressive search page merge', () => {
  it('rebases cumulative page snapshots so each source count and item is added only once', () => {
    const baseItems = [item('first')]
    const baseStats = [stat('a', 5)]
    const partial = mergeSearchPage(baseItems, baseStats, response([item('second')], [stat('a', 1)]))
    expect(partial.stats[0].count).toBe(6)
    const final = mergeSearchPage(baseItems, baseStats, response([item('second'), item('third', ['b'])], [stat('a', 1), stat('b', 1)]))
    expect(final.items.map((value) => value.key)).toEqual(['first', 'second', 'third'])
    expect(final.stats.map((value) => value.count)).toEqual([6, 1])
    expect(baseStats[0].count).toBe(5)
    expect(baseItems).toHaveLength(1)
  })

  it('ends duplicate pagination even when old backend page history expired', () => {
    const base = [item('same')]
    expect(mergeSearchPage(base, [], response([item('same')], [])).hasMore).toBe(false)
    expect(mergeSearchPage(base, [], response([], [])).hasMore).toBe(false)
    expect(mergeSearchPage(base, [], response([item('new')], [], false)).hasMore).toBe(false)
  })

  it('allows a new source on an existing card and does not mutate snapshot data', () => {
    const base = [item('same')]
    const next = response([item('same', ['b']), item('new', ['a']), item('new', ['b'])], [])
    const result = mergeSearchPage(base, [], next)
    expect(result.hasMore).toBe(true)
    expect(result.items[0].sources.map((source) => source.sourceId)).toEqual(['a', 'b'])
    expect(result.items[1].sources).toHaveLength(2)
    expect(base[0].sources).toHaveLength(1)
    expect(next.items[1].sources).toHaveLength(1)
  })
})
