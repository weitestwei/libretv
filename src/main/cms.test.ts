import { describe, expect, it } from 'vitest'
import { parsePlaySources } from '@shared/vod'
import { cmsSearch, cmsDetail } from './cms'
import type { VodItem } from '@shared/types'

describe('discovery source capability boundary', () => {
  it('rejects route metadata as a CMS catalog or playable source', async () => {
    const source = { provider: 'dyxia' as const, api: '' }
    await expect(cmsSearch(source, '测试')).rejects.toThrow(/不是苹果 CMS 源/)
    await expect(cmsDetail(source, '1')).rejects.toThrow(/不是苹果 CMS 源/)
  })
})

describe('parsePlaySources', () => {
  it('解析多线路多集', () => {
    const vod: VodItem = {
      vod_id: 1,
      vod_name: '测试影片',
      vod_play_from: '线路1$$$线路2',
      vod_play_url:
        '第1集$https://a.com/1.m3u8#第2集$https://a.com/2.m3u8$$$第1集$https://b.com/1.m3u8'
    }
    const lines = parsePlaySources(vod)
    expect(lines).toHaveLength(2)
    expect(lines[0].name).toBe('线路1')
    expect(lines[0].episodes).toHaveLength(2)
    expect(lines[0].episodes[1]).toMatchObject({ name: '第2集', url: 'https://a.com/2.m3u8' })
    expect(lines[1].episodes[0].url).toBe('https://b.com/1.m3u8')
  })

  it('处理无集名的地址', () => {
    const vod: VodItem = {
      vod_id: 1,
      vod_name: 'x',
      vod_play_from: 'l1',
      vod_play_url: 'https://a.com/1.m3u8#https://a.com/2.m3u8'
    }
    const lines = parsePlaySources(vod)
    expect(lines[0].episodes[0].name).toBe('第1集')
  })

  it('协议相对地址补全 https', () => {
    const vod: VodItem = {
      vod_id: 1,
      vod_name: 'x',
      vod_play_from: 'l1',
      vod_play_url: '第1集$//cdn.com/1.m3u8'
    }
    const lines = parsePlaySources(vod)
    expect(lines[0].episodes[0].url).toBe('https://cdn.com/1.m3u8')
  })

  it('空播放列表返回空数组', () => {
    const lines = parsePlaySources({ vod_id: 1, vod_name: 'x' })
    expect(lines).toHaveLength(0)
  })

  it('线路数与 URL 数不一致时按最大数处理', () => {
    const vod: VodItem = {
      vod_id: 1,
      vod_name: 'x',
      vod_play_from: 'a$$$b$$$c',
      vod_play_url: '第1集$https://a.com/1.m3u8'
    }
    const lines = parsePlaySources(vod)
    expect(lines).toHaveLength(1)
  })
})
