import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildFmaTargetFromInfo,
  createFmaSourceAdapter,
  extractFmaTrackInfo,
  parseFmaSearchPage
} from './fma'
import { createRecordingRequester, installOfflineFetchGuard, textResponse } from './testUtils'

function trackInfoAttr(obj: Record<string, unknown>): string {
  const json = JSON.stringify(obj)
  const escaped = json
    .replace(/&/g, '&amp;')
    .replace(/'/g, '&#39;')
  return `data-track-info='${escaped}'`
}

const SEARCH_HTML = `
<html><body>
  <div class="track">
    <span ${trackInfoAttr({
      id: 101,
      url: 'https://freemusicarchive.org/music/artist-a/track-one/',
      title: '<em>Sunny</em> &amp; Wind',
      artistName: "O'Neil",
      playbackUrl: 'https://files.freemusicarchive.org/play/101.mp3'
    })}>play</span>
    <span class="playtime">03:45</span>
  </div>
  <div class="track">
    <span ${trackInfoAttr({
      id: 202,
      url: 'https://freemusicarchive.org/music/artist-b/track-two/',
      title: 'Second Track',
      artistName: 'Band B',
      playbackUrl: ''
    })}>play</span>
    <span>12:08</span>
  </div>
  <div class="track">
    <span data-track-info='{not valid json!'>bad</span>
    <span>09:59</span>
  </div>
</body></html>
`

describe('providers/fma.ts', () => {
  beforeEach(() => {
    installOfflineFetchGuard()
  })

  it('解析搜索页 HTML 的 data-track-info 与 mm:ss 时长，持久化 providerMeta.page', () => {
    const tracks = parseFmaSearchPage(SEARCH_HTML, 10)
    expect(tracks).toHaveLength(2)
    expect(tracks[0]).toMatchObject({
      id: 'fma-101',
      provider: 'fma',
      providerId: '101',
      title: 'Sunny & Wind',
      artist: "O'Neil",
      duration: 225,
      downloadable: true,
      externalUrl: 'https://freemusicarchive.org/music/artist-a/track-one/'
    })
    expect(tracks[0].providerMeta?.page).toBe('https://freemusicarchive.org/music/artist-a/track-one/')
    expect(tracks[1].duration).toBe(12 * 60 + 8)
    expect(parseFmaSearchPage(SEARCH_HTML, 1)).toHaveLength(1)
  })

  it('搜索通过 requester 携带 quicksearch 与 Referer 请求', async () => {
    const { requester, calls } = createRecordingRequester(() => textResponse(SEARCH_HTML))
    const adapter = createFmaSourceAdapter({ requester })
    const tracks = await adapter.search('sunny', { limit: 5 })
    expect(tracks).toHaveLength(2)
    expect(calls).toHaveLength(1)
    expect(calls[0].headers?.Referer).toBe('https://freemusicarchive.org/')
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe('https://freemusicarchive.org/search')
    expect(url.searchParams.get('quicksearch')).toBe('sunny')
    expect(url.searchParams.get('page')).toBe('1')
  })

  it('resolve 抓取 providerMeta.page 并匹配 source_id 提取 fileUrl 判音质', async () => {
    const pageHtml = `
      <html><body>
        <img src="https://freemusicarchive.org/image/?file=images/cover.jpg" />
        <div ${trackInfoAttr({ id: 999, fileUrl: 'https://files.freemusicarchive.org/other.mp3' })}></div>
        <div ${trackInfoAttr({ id: 202, fileUrl: 'https://files.freemusicarchive.org/song-b.flac?token=1' })}></div>
      </body></html>
    `
    const { requester, calls } = createRecordingRequester((req) => {
      if (req.url.includes('track-two')) return textResponse(pageHtml)
      if (req.url.includes('/search?')) return textResponse(SEARCH_HTML)
      return textResponse('not found', 404)
    })
    const adapter = createFmaSourceAdapter({ requester })
    const track = (await adapter.search('sunny', { limit: 5 })).find((t) => t.providerId === '202')!
    const resolved = await adapter.resolve(track)
    expect(resolved.url).toBe('https://files.freemusicarchive.org/song-b.flac?token=1')
    expect(resolved.ext).toBe('flac')
    expect(resolved.quality).toBe('flac')
    expect(resolved.headers?.Referer).toBe('https://freemusicarchive.org/')
    expect(calls.some((c) => c.url.includes('/track-two/'))).toBe(true)
    expect(extractFmaTrackInfo(pageHtml, '202')?.id).toBe(202)
  })

  it('buildFmaTargetFromInfo 按扩展名判音质并拒绝非 http(s) 文件', () => {
    expect(buildFmaTargetFromInfo({ fileUrl: 'https://cdn.test/a.mp3' }).quality).toBe('320k')
    expect(buildFmaTargetFromInfo({ fileUrl: 'https://cdn.test/a.ogg' }).quality).toBe('192k')
    expect(buildFmaTargetFromInfo({ fileUrl: 'https://cdn.test/a.wav' }).quality).toBe('flac')
    expect(() => buildFmaTargetFromInfo({ fileUrl: '/relative.mp3' })).toThrow()
    expect(() => buildFmaTargetFromInfo({})).toThrow()
  })
})
