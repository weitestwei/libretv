import { afterEach, describe, expect, it, vi } from 'vitest'
import { cmsBrowse, cmsClasses, cmsSearchPage, isTimeoutError, parseClasses } from './cms'
import { matchTypeId } from './catalog'
import type { CmsClass } from '@shared/types'

const fetchWithTimeoutMock = vi.hoisted(() => vi.fn())

vi.mock('./http', async () => {
  const actual = await vi.importActual<typeof import('./http')>('./http')
  return { ...actual, fetchWithTimeout: fetchWithTimeoutMock }
})

afterEach(() => {
  vi.unstubAllGlobals()
  fetchWithTimeoutMock.mockReset()
})

function stubFetch(responses: Array<Record<string, unknown>>): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async () => {
    const body = responses[Math.min(fn.mock.calls.length - 1, responses.length - 1)]
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  })
  fetchWithTimeoutMock.mockImplementation(fn)
  return fn
}

const source = { api: 'https://example.com/api.php/provide/vod' }

describe('parseClasses', () => {
  it('解析数组形式', () => {
    expect(
      parseClasses([
        { type_id: 1, type_name: '电影' },
        { type_id: '2', type_name: '电视剧' }
      ])
    ).toEqual([
      { id: '1', name: '电影' },
      { id: '2', name: '电视剧' }
    ])
  })

  it('解析对象映射形式并去重', () => {
    expect(parseClasses({ 1: '电影', 2: '动漫', x: '电影' })).toEqual([
      { id: '1', name: '电影' },
      { id: '2', name: '动漫' }
    ])
  })

  it('忽略非法项', () => {
    expect(parseClasses([null, {}, { type_id: 1 }, { type_name: '空 ID' }])).toEqual([])
    expect(parseClasses(undefined)).toEqual([])
  })
})

describe('matchTypeId', () => {
  const classes: CmsClass[] = [
    { id: '1', name: '动作片' },
    { id: '2', name: '喜剧片' },
    { id: '3', name: '国产剧' },
    { id: '4', name: '综艺' },
    { id: '5', name: '日本动漫' },
    { id: '6', name: '纪录片' }
  ]

  it('电影匹配「片」类且排除纪录片/动漫', () => {
    expect(matchTypeId(classes, 'movie')).toBe('1')
  })

  it('剧集匹配国产剧而不是喜剧片', () => {
    expect(matchTypeId(classes, 'tv')).toBe('3')
  })

  it('综艺 / 动漫 / 纪录片', () => {
    expect(matchTypeId(classes, 'variety')).toBe('4')
    expect(matchTypeId(classes, 'anime')).toBe('5')
    expect(matchTypeId(classes, 'doc')).toBe('6')
  })

  it('latest 不使用分类', () => {
    expect(matchTypeId(classes, 'latest')).toBeNull()
  })
})

describe('cmsBrowse', () => {
  it('解析分页、总数和分类', async () => {
    stubFetch([
      {
        code: 1,
        page: 2,
        pagecount: 9,
        total: 180,
        class: [{ type_id: 1, type_name: '电影' }],
        list: [{ vod_id: 1, vod_name: '测试影片' }]
      }
    ])
    const page = await cmsBrowse(source, { page: 2, typeId: 1, order: 'vod_hits' })
    expect(page.items).toHaveLength(1)
    expect(page.page).toBe(2)
    expect(page.pageCount).toBe(9)
    expect(page.total).toBe(180)
    expect(page.classes[0]).toEqual({ id: '1', name: '电影' })
  })

  it('detail 为空时回退 videolist', async () => {
    const fetchMock = stubFetch([
      { code: 1, list: [] },
      { code: 1, list: [{ vod_id: 2, vod_name: '回退影片' }] }
    ])
    const page = await cmsBrowse(source, { page: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(page.items[0].vod_name).toBe('回退影片')
    expect(String(fetchMock.mock.calls[1][0])).toContain('ac=videolist')
  })

  it('所有模式失败时抛出最后一个错误', async () => {
    fetchWithTimeoutMock.mockImplementation(async () => new Response('not json', { status: 200 }))
    await expect(cmsBrowse(source, { page: 1 })).rejects.toThrow(/非 JSON/)
  })

  it('超时后不再尝试后续模式，避免单源等待翻倍', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('请求超时')
    })
    fetchWithTimeoutMock.mockImplementation(fetchMock)
    await expect(cmsBrowse(source, { page: 1 })).rejects.toThrow(/超时/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('总预算耗尽时直接判超时，不再发请求', async () => {
    const fetchMock = stubFetch([{ code: 1, list: [] }])
    await expect(cmsBrowse(source, { page: 1 }, { deadline: Date.now() - 1 })).rejects.toThrow(/超时/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('isTimeoutError', () => {
  it('识别超时与中止错误', () => {
    expect(isTimeoutError(new Error('请求超时'))).toBe(true)
    expect(isTimeoutError(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(true)
    expect(isTimeoutError(new Error('HTTP 404'))).toBe(false)
    expect(isTimeoutError(null)).toBe(false)
  })
})

describe('cmsSearchPage', () => {
  it('keeps source pagination metadata without waiting for an unnecessary fallback', async () => {
    const fetch = stubFetch([{ page: '2', pagecount: '3', total: '60', list: [{ vod_id: 1, vod_name: '结果' }] }])
    expect(await cmsSearchPage(source, 'keyword', 2)).toMatchObject({ page: 2, pageCount: 3, total: 60 })
    expect(fetch).toHaveBeenCalledTimes(1)
    const request = new URL(String(fetch.mock.calls[0][0]))
    expect(request.searchParams.get('wd')).toBe('keyword')
    expect(request.searchParams.get('pg')).toBe('2')
  })

  it('preserves metadata from the videolist fallback', async () => {
    const fetch = stubFetch([{ list: [] }, { page: 1, pagecount: 7, total: 140, list: [{ vod_id: 2, vod_name: 'fallback' }] }])
    expect(await cmsSearchPage(source, 'fallback')).toMatchObject({ pageCount: 7, total: 140 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not hide fallback timeout as a successful empty page', async () => {
    fetchWithTimeoutMock.mockResolvedValueOnce(new Response('{"list":[]}'))
      .mockRejectedValueOnce(new Error('请求超时'))
    await expect(cmsSearchPage(source, 'timeout')).rejects.toThrow('超时')
    expect(fetchWithTimeoutMock).toHaveBeenCalledTimes(2)
  })

  it('passes cancellation to body reads and starts no fallback after an aborted primary', async () => {
    const controller = new AbortController()
    fetchWithTimeoutMock.mockImplementation(async (_url, options) => {
      expect(options.signal).toBe(controller.signal)
      controller.abort()
      return new Response('{"list":[]}')
    })
    await expect(cmsSearchPage(source, 'cancel', 1, { signal: controller.signal })).rejects.toThrow()
    expect(fetchWithTimeoutMock).toHaveBeenCalledTimes(1)
  })
})

describe('cmsClasses', () => {
  it('从列表接口读取分类', async () => {
    stubFetch([{ code: 1, class: [{ type_id: 7, type_name: '短剧' }], list: [] }])
    expect(await cmsClasses(source)).toEqual([{ id: '7', name: '短剧' }])
  })

  it('超时后不再尝试第二种接口', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('请求超时')
    })
    fetchWithTimeoutMock.mockImplementation(fetchMock)
    expect(await cmsClasses(source)).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
