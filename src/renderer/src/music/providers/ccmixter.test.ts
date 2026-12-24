import { beforeEach, describe, expect, it } from 'vitest'
import { createCCMixterSourceAdapter, parseDuration } from './ccmixter'
import { createRecordingRequester, installOfflineFetchGuard, jsonResponse } from './testUtils'

const CCMIXTER_PAYLOAD = [
  {
    upload_id: 5551,
    upload_name: 'Ambient Morning',
    user_name: 'ccArtist',
    license_name: 'Attribution Noncommercial (3.0)',
    license_url: 'https://creativecommons.org/licenses/by-nc/3.0/',
    file_page_url: 'https://ccmixter.org/files/ccArtist/5551',
    files: [
      {
        file_name: 'track.mp3',
        download_url: 'https://ccmixter.org/content/mp3/5551.mp3',
        file_rawsize: '4200000',
        file_format_info: { 'default-ext': 'mp3', ps: '4:11' }
      },
      {
        file_name: 'track.flac',
        download_url: 'https://ccmixter.org/content/flac/5551.flac',
        file_rawsize: '28000000',
        file_format_info: { 'default-ext': 'flac', ps: '04:11' }
      },
      {
        file_name: 'cover.zip',
        download_url: 'https://ccmixter.org/content/zip/5551.zip',
        file_format_info: { 'default-ext': 'zip', ps: '0:10' }
      },
      {
        file_name: 'relative.mp3',
        download_url: '/files/relative.mp3',
        file_format_info: { 'default-ext': 'mp3', ps: '0:10' }
      }
    ]
  },
  {
    upload_id: 5552,
    upload_name: 'Long Mix',
    user_name: 'DJ Test',
    files: [
      {
        file_name: 'mix.mp3',
        download_url: 'https://ccmixter.org/content/mix/5552.mp3',
        file_format_info: { 'default-ext': 'mp3', ps: '1:02:03' }
      }
    ]
  }
]

describe('providers/ccmixter.ts', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('parseDuration 支持分秒、时分秒、纯数字与毫秒', () => {
    expect(parseDuration('4:11')).toBe(251)
    expect(parseDuration('04:11')).toBe(251)
    expect(parseDuration('1:02:03')).toBe(3723)
    expect(parseDuration('251')).toBe(251)
    expect(parseDuration(251)).toBe(251)
    expect(parseDuration(251000)).toBe(251)
    expect(parseDuration('251秒')).toBe(251)
    expect(parseDuration('')).toBe(0)
    expect(parseDuration(null)).toBe(0)
  })

  it('搜索必须带 search 参数，收集 audioChoices 并优先 FLAC 直链作为 track.url', async () => {
    const { requester, calls } = createRecordingRequester(() => jsonResponse(CCMIXTER_PAYLOAD))
    const adapter = createCCMixterSourceAdapter({ requester })
    const tracks = await adapter.search('ambient', { limit: 10 })

    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://ccmixter.org/api/query')
    expect(url.searchParams.get('search')).toBe('ambient')
    expect(url.searchParams.get('f')).toBe('json')

    expect(tracks).toHaveLength(2)
    const first = tracks[0]
    expect(first.id).toBe('ccmixter-5551')
    expect(first.providerId).toBe('5551')
    expect(first.artist).toBe('ccArtist')
    expect(first.audioChoices).toHaveLength(2)
    expect(first.audioChoices?.map((c) => c.ext)).toEqual(['flac', 'mp3'])
    expect(first.audioChoices?.[0]).toMatchObject({
      url: 'https://ccmixter.org/content/flac/5551.flac',
      ext: 'flac',
      quality: 'flac',
      size: 28000000
    })
    expect(first.url).toBe(first.audioChoices?.[0].url)
    expect(first.duration).toBe(251)
    expect(first.quality).toBe('flac')
    expect(first.downloadable).toBe(true)
    expect(first.license).toBe('Attribution Noncommercial (3.0)')
    expect(first.licenseUrl).toBe('https://creativecommons.org/licenses/by-nc/3.0/')
    expect(first.externalUrl).toBe('https://ccmixter.org/files/ccArtist/5551')

    expect(tracks[1].duration).toBe(3723)
    expect(tracks[1].quality).toBe('320k')
  })

  it('resolve 从 audioChoices 选链（preferLossless 优先 flac，否则尊重 track.url/mp3）', async () => {
    const { requester } = createRecordingRequester(() => jsonResponse(CCMIXTER_PAYLOAD))
    const adapter = createCCMixterSourceAdapter({ requester })
    const [track] = await adapter.search('ambient', { limit: 2 })

    const mp3Track = { ...track, url: track.audioChoices?.[1].url }
    const defaultResolved = await adapter.resolve(mp3Track)
    expect(defaultResolved.url).toBe(mp3Track.audioChoices?.[1].url)
    expect(defaultResolved.ext).toBe('mp3')

    const flacResolved = await adapter.resolve(mp3Track, { preferLossless: true })
    expect(flacResolved.url).toBe('https://ccmixter.org/content/flac/5551.flac')
    expect(flacResolved.ext).toBe('flac')
    expect(flacResolved.quality).toBe('flac')
    expect(flacResolved.headers?.Referer).toBe('https://ccmixter.org/')
  })

  it('空关键词搜索也传 search="" 且不报错，非数组响应返回空列表', async () => {
    const { requester, calls } = createRecordingRequester(() => jsonResponse({ error: 'x' }))
    const adapter = createCCMixterSourceAdapter({ requester })
    const tracks = await adapter.search('', { limit: 3 })
    expect(tracks).toEqual([])
    expect(new URL(calls[0].url).searchParams.has('search')).toBe(true)
  })
})
