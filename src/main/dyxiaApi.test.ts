import { describe, expect, it } from 'vitest'
import {
  dyxiaBrowsePage,
  dyxiaDecryptForTest,
  dyxiaSearchPage,
  dyxiaSignatureForTest,
  stripDyxiaMarkup
} from './dyxiaApi'

const source = { id: 'probe', createdAt: 1700000000000 }

describe('dyxia content API primitives', () => {
  it('decrypts the encrypted API envelope with the recovered key', () => {
    const ciphertext = Buffer.from(
      '67921c7c9a609cbbf2be9b78e891e2e2bc9509fd044df463e6067a824f921946600e6d0b490d9f5120977a8b8af65160',
      'hex'
    )
    expect(JSON.parse(dyxiaDecryptForTest(ciphertext))).toEqual({ code: 40100, message: 'header error' })
  })

  it('signs the raw (unencoded) query and keeps a stable lowercase hex digest', () => {
    const first = dyxiaSignatureForTest(source, '/vod/search/query', 'channelId=&k=测试&next=', '1700000000000')
    const second = dyxiaSignatureForTest(source, '/vod/search/query', 'channelId=&k=测试&next=', '1700000000000')
    expect(first).toBe(second)
    expect(first).toMatch(/^[0-9a-f]{40}$/)
    expect(dyxiaSignatureForTest(source, '/vod/search/query', 'channelId=&k=测试&next=', '1700000000001')).not.toBe(first)
  })

  it('includes the anonymous userId in signed params once a session exists', () => {
    const anonymous = dyxiaSignatureForTest(source, '/vod/search/query', 'channelId=0&k=测试&next=', '1700000000000')
    const signedIn = dyxiaSignatureForTest(source, '/vod/search/query', 'channelId=0&k=测试&next=', '1700000000000', '56776026')
    expect(signedIn).not.toBe(anonymous)
    expect(signedIn).toMatch(/^[0-9a-f]{40}$/)
    expect(dyxiaSignatureForTest(source, '/vod/search/query', 'channelId=0&k=测试&next=', '1700000000000', '56776026')).toBe(signedIn)
  })

  it('strips the server highlight markup from search titles', () => {
    expect(stripDyxiaMarkup('<font color="#FF7700">两</font><font color="#FF7700">京</font>十五日')).toBe('两京十五日')
    expect(stripDyxiaMarkup('A &amp; B &lt;C&gt;')).toBe('A & B <C>')
    expect(stripDyxiaMarkup('  <b> x </b>  ')).toBe('x')
  })

  it('maps search items, tabs and pagination into VodPage', () => {
    const page = dyxiaSearchPage({
      total: 416,
      tabs: [
        { text: '全部', channelId: 0 },
        { text: '剧集', channelId: 2 }
      ],
      items: [
        {
          id: 317638,
          channelId: 2,
          title: '<font color="#FF7700">两</font>京十五日',
          url: 'vod/detail?vodId=317638',
          imagePath: '/vod/upload/a.webp',
          bottomLabel: '全26集',
          year: { id: '2026', name: '2026' },
          labels: [{ name: '剧情' }],
          actors: [{ name: '吴幸键' }],
          directors: []
        },
        {
          id: 1252,
          channelId: 1,
          title: '文章不是影片',
          url: 'article/detail?articleId=1252'
        }
      ]
    }, 1)
    expect(page.total).toBe(416)
    expect(page.pageCount).toBe(20)
    expect(page.classes).toEqual([
      { id: '0', name: '全部' },
      { id: '2', name: '剧集' }
    ])
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      vod_id: '317638',
      vod_name: '两京十五日',
      vod_remarks: '全26集',
      vod_year: '2026',
      type_name: '剧集',
      vod_actor: '吴幸键'
    })
  })

  it('filters home items for category pages', () => {
    const page = dyxiaBrowsePage({
      rows: [],
      items: [
        { vod_id: '1', vod_name: 'A', type_name: '电影' },
        { vod_id: '2', vod_name: 'B', type_name: '电视剧' }
      ]
    }, '电影', 1)
    expect(page.items.map((item) => item.vod_id)).toEqual(['1'])
  })
})
