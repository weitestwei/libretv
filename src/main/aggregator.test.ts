import { describe, expect, it } from 'vitest'
import { aggregateResults, normalizeTitle } from './aggregator'
import type { SourceSearchResult } from '@shared/types'

const makeResult = (sourceId: string, names: string[]): SourceSearchResult => ({
  sourceId,
  sourceName: `源${sourceId}`,
  api: `https://${sourceId}.com/api.php/provide/vod`,
  tookMs: 10,
  items: names.map((name, i) => ({ vod_id: i, vod_name: name }))
})

describe('normalizeTitle', () => {
  it('去掉括号标记', () => {
    expect(normalizeTitle('【高分】流浪地球2(国语)')).toBe('流浪地球2')
  })
  it('去季数后缀', () => {
    expect(normalizeTitle('庆余年 第二季')).toBe('庆余年')
    expect(normalizeTitle('庆余年第二季')).toBe('庆余年')
  })
  it('全角半角统一', () => {
    expect(normalizeTitle('Ｈｅｌｌｏ')).toBe('hello')
  })
  it('去空格与符号', () => {
    expect(normalizeTitle('Spider-Man: No Way Home')).toBe('spidermannowayhome')
  })
})

describe('aggregateResults', () => {
  it('同名影片跨源聚合为一个卡片', () => {
    const results = [
      makeResult('a', ['流浪地球2', '满江红']),
      makeResult('b', ['流浪地球2（国语）', '满江红'])
    ]
    const agg = aggregateResults(results)
    expect(agg).toHaveLength(2)
    const earth = agg.find((a) => a.name.includes('流浪地球'))!
    expect(earth.sources).toHaveLength(2)
    expect(earth.sources.map((s) => s.sourceId).sort()).toEqual(['a', 'b'])
  })

  it('同一源内不重复', () => {
    const results = [makeResult('a', ['片名', '片名']) ]
    const agg = aggregateResults(results)
    expect(agg[0].sources).toHaveLength(1)
  })

  it('保留第一份元数据，补齐缺失字段', () => {
    const r1: SourceSearchResult = {
      ...makeResult('a', ['影片']),
      items: [{ vod_id: 1, vod_name: '影片' }]
    }
    const r2: SourceSearchResult = {
      ...makeResult('b', ['影片']),
      items: [{ vod_id: 2, vod_name: '影片', vod_pic: 'https://img/p.jpg', vod_year: '2024' }]
    }
    const agg = aggregateResults([r1, r2])
    expect(agg[0].pic).toBe('https://img/p.jpg')
    expect(agg[0].year).toBe('2024')
  })

  it('协议相对图片补全 https', () => {
    const r: SourceSearchResult = {
      ...makeResult('a', ['影片']),
      items: [{ vod_id: 1, vod_name: '影片', vod_pic: '//img.com/a.jpg' }]
    }
    const agg = aggregateResults([r])
    expect(agg[0].pic).toBe('https://img.com/a.jpg')
  })
})
