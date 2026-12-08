import { describe, expect, it } from 'vitest'
import {
  detectSourceKind,
  parseCustomSource,
  parseDurationValue,
  parseJsonSource,
  parseM3uSource,
  parsePlsSource,
  parseRssSource
} from './sources'

describe('parseJsonSource', () => {
  it('解析带名称的 JSON 曲目清单并补全相对地址', () => {
    const parsed = parseJsonSource(
      JSON.stringify({
        name: 'My List',
        tracks: [
          {
            title: 'Song A',
            artist: 'Artist A',
            url: 'https://example.com/a.mp3',
            duration: 245,
            cover: 'https://example.com/a.jpg'
          },
          {
            title: 'Song B',
            url: '/b.mp3',
            duration: 120000
          }
        ]
      }),
      'https://example.com/music.json',
      'fallback',
      'src1'
    )

    expect(parsed.name).toBe('My List')
    expect(parsed.tracks).toHaveLength(2)
    expect(parsed.tracks[0].title).toBe('Song A')
    expect(parsed.tracks[0].artist).toBe('Artist A')
    expect(parsed.tracks[0].duration).toBe(245)
    expect(parsed.tracks[0].customSourceId).toBe('src1')
    expect(parsed.tracks[0].id).toMatch(/^custom-src1-/)
    expect(parsed.tracks[1].url).toBe('https://example.com/b.mp3')
    expect(parsed.tracks[1].duration).toBe(120)
  })

  it('支持数组根节点与 data.tracks', () => {
    const direct = parseJsonSource(
      JSON.stringify([{ title: 'A', url: 'https://example.com/a.mp3' }]),
      'https://example.com/list.json',
      'fallback',
      'src2'
    )
    expect(direct.tracks).toHaveLength(1)
    expect(direct.name).toBe('fallback')

    const nested = parseJsonSource(
      JSON.stringify({ data: { name: 'Nested', tracks: [{ title: 'B', url: 'https://example.com/b.mp3' }] } }),
      'https://example.com/list.json',
      'fallback',
      'src3'
    )
    expect(nested.name).toBe('Nested')
    expect(nested.tracks).toHaveLength(1)
  })

  it('缺少可用曲目时抛出可读错误', () => {
    expect(() => parseJsonSource('{}', 'https://example.com/a.json', 'x', 's')).toThrow(
      '没有找到 tracks'
    )
    expect(() =>
      parseJsonSource(
        JSON.stringify({ tracks: [{ title: 'No URL' }] }),
        'https://example.com/a.json',
        'x',
        's'
      )
    ).toThrow('没有可播放的曲目')
    expect(() => parseJsonSource('not json', 'https://example.com/a.json', 'x', 's')).toThrow(
      'JSON 格式不正确'
    )
  })
})

describe('parseM3uSource', () => {
  it('解析播放列表名称、时长与 Artist - Title', () => {
    const parsed = parseM3uSource(
      [
        '#EXTM3U',
        '#PLAYLIST:My Radio',
        '#EXTINF:245,Artist A - Song A',
        'https://example.com/a.mp3',
        '#EXTINF:-1,Artist B - Song B',
        '/b.mp3'
      ].join('\n'),
      'https://example.com/list.m3u',
      'fallback',
      'src4'
    )

    expect(parsed.name).toBe('My Radio')
    expect(parsed.tracks).toHaveLength(2)
    expect(parsed.tracks[0].artist).toBe('Artist A')
    expect(parsed.tracks[0].title).toBe('Song A')
    expect(parsed.tracks[0].duration).toBe(245)
    expect(parsed.tracks[1].url).toBe('https://example.com/b.mp3')
  })

  it('没有音频地址时抛错', () => {
    expect(() => parseM3uSource('#EXTM3U\n#EXTINF:1,A - B', 'https://example.com/a.m3u', 'x', 's')).toThrow(
      '没有可播放的音频地址'
    )
  })
})

describe('parsePlsSource', () => {
  it('按序号解析 File / Title / Length', () => {
    const parsed = parsePlsSource(
      [
        '[playlist]',
        'File1=https://example.com/a.mp3',
        'Title1=Artist A - Song A',
        'Length1=200',
        'File2=https://example.com/b.mp3',
        'Title2=Song B',
        'Length2=-1',
        'NumberOfEntries=2'
      ].join('\n'),
      'https://example.com/list.pls',
      'My PLS',
      'src5'
    )

    expect(parsed.name).toBe('My PLS')
    expect(parsed.tracks).toHaveLength(2)
    expect(parsed.tracks[0].artist).toBe('Artist A')
    expect(parsed.tracks[0].duration).toBe(200)
    expect(parsed.tracks[1].title).toBe('Song B')
  })
})

describe('parseRssSource', () => {
  it('读取 RSS enclosure、作者、时长与封面', () => {
    const parsed = parseRssSource(
      `<?xml version="1.0"?>
      <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
        <channel>
          <title>My Podcast</title>
          <item>
            <title>Episode 1</title>
            <itunes:author>Host</itunes:author>
            <enclosure url="https://example.com/ep1.mp3" type="audio/mpeg"/>
            <itunes:duration>12:34</itunes:duration>
            <itunes:image href="https://example.com/cover.jpg"/>
          </item>
          <item>
            <title>Only a page</title>
            <link>https://example.com/page</link>
          </item>
        </channel>
      </rss>`,
      'https://example.com/feed.xml',
      'fallback',
      'src6'
    )

    expect(parsed.name).toBe('My Podcast')
    expect(parsed.tracks).toHaveLength(1)
    expect(parsed.tracks[0].title).toBe('Episode 1')
    expect(parsed.tracks[0].artist).toBe('Host')
    expect(parsed.tracks[0].duration).toBe(754)
    expect(parsed.tracks[0].cover).toBe('https://example.com/cover.jpg')
  })

  it('解析 Atom 的 link rel=enclosure', () => {
    const parsed = parseRssSource(
      `<feed xmlns="http://www.w3.org/2005/Atom">
        <title>Atom Feed</title>
        <entry>
          <title>Episode A</title>
          <link rel="enclosure" href="https://example.com/a.mp3" type="audio/mpeg"/>
          <author><name>Host A</name></author>
        </entry>
      </feed>`,
      'https://example.com/atom.xml',
      'fallback',
      'src7'
    )

    expect(parsed.name).toBe('Atom Feed')
    expect(parsed.tracks).toHaveLength(1)
    expect(parsed.tracks[0].artist).toBe('Host A')
  })
})

describe('detectSourceKind / parseDurationValue', () => {
  it('按内容与扩展名识别格式', () => {
    expect(detectSourceKind('https://x/a.json', '{"tracks":[]}')).toBe('json')
    expect(detectSourceKind('https://x/a.m3u', '#EXTM3U\n#EXTINF:1,A - B\nhttps://x/a.mp3')).toBe(
      'm3u'
    )
    expect(detectSourceKind('https://x/a.pls', '[playlist]\nFile1=https://x/a.mp3')).toBe('m3u')
    expect(detectSourceKind('https://x/feed', '<rss><channel></channel></rss>')).toBe('rss')
  })

  it('解析秒 / 毫秒 / mm:ss / hh:mm:ss', () => {
    expect(parseDurationValue(245)).toBe(245)
    expect(parseDurationValue(120000)).toBe(120)
    expect(parseDurationValue('04:03')).toBe(243)
    expect(parseDurationValue('1:02:03')).toBe(3723)
    expect(parseDurationValue('-1')).toBe(0)
  })

  it('auto 模式按内容分派解析器', () => {
    const parsed = parseCustomSource(
      '#EXTM3U\n#EXTINF:100,A - B\nhttps://example.com/a.mp3',
      'https://example.com/list.txt',
      'fallback',
      'src8'
    )
    expect(parsed.tracks).toHaveLength(1)
  })
})
