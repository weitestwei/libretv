import { describe, expect, it } from 'vitest'
import {
  archiveDownloadUrl,
  cleanStationName,
  countryLabel,
  escapeArchiveQuery,
  isPlayableRadioStation,
  mapArchiveItem,
  mapAudiusTrack,
  mapCommonsAudio,
  mapItunesTrack,
  mapNeteaseTrack,
  mapOpenverseTrack,
  mapRadioStation,
  parseArchiveLength,
  pickArchiveAudioFile
} from './online'

const audiusRaw = {
  id: 'abc123',
  title: 'Long Drive',
  duration: 150,
  genre: 'Hip-Hop/Rap',
  mood: 'Melancholy',
  tags: 'lofi, beats, jazz',
  description: 'A mellow track',
  permalink: '/radiojuicy/tohaj-long-drive',
  is_streamable: true,
  is_stream_gated: false,
  is_delete: false,
  artwork: { '480x480': 'https://img.example/480.jpg' },
  user: { name: 'Tohaj' }
}

const itunesRaw = {
  trackId: 42,
  trackName: 'Get Lucky',
  artistName: 'Daft Punk',
  collectionName: 'Random Access Memories',
  trackTimeMillis: 369629,
  primaryGenreName: 'Pop',
  previewUrl: 'https://audio.example/preview.m4a',
  artworkUrl100: 'https://is1.mzstatic.com/image/thumb/abc/100x100bb.jpg',
  trackViewUrl: 'https://music.apple.com/album/42'
}

const radioRaw = {
  stationuuid: 'uuid-1',
  name: 'Jazz FM | Jazz, Smooth',
  url_resolved: 'https://stream.example/jazz.mp3',
  homepage: 'https://jazz.example',
  tags: 'jazz,smooth',
  country: 'France',
  countrycode: 'FR',
  codec: 'MP3',
  bitrate: 128,
  hls: 0,
  lastcheckok: 1
}

describe('cleanStationName', () => {
  it('取竖线前的名称并压缩空白', () => {
    expect(cleanStationName('  Jazz   FM  | Smooth, Chill ')).toBe('Jazz FM')
  })

  it('超长名称截断并保留省略号', () => {
    const result = cleanStationName('A'.repeat(80))
    expect(result).toHaveLength(63)
    expect(result.endsWith('…')).toBe(true)
  })
})

describe('countryLabel', () => {
  it('常见国家映射为中文', () => {
    expect(countryLabel('CN')).toBe('中国')
    expect(countryLabel('fr')).toBe('法国')
  })

  it('未知国家回退到原始名称或全球', () => {
    expect(countryLabel('XX', 'Mars')).toBe('Mars')
    expect(countryLabel(undefined)).toBe('全球')
  })
})

describe('mapAudiusTrack', () => {
  it('映射为可完整播放的在线曲目', () => {
    const track = mapAudiusTrack(audiusRaw)
    expect(track).not.toBeNull()
    expect(track?.id).toBe('audius-abc123')
    expect(track?.source).toBe('online')
    expect(track?.provider).toBe('audius')
    expect(track?.artist).toBe('Tohaj')
    expect(track?.album).toBe('Hip-Hop/Rap')
    expect(track?.duration).toBe(150)
    expect(track?.cover).toBe('https://img.example/480.jpg')
    expect(track?.url).toContain('/v1/tracks/abc123/stream')
    expect(track?.url).toContain('app_name=LibreTV')
    expect(track?.externalUrl).toBe('https://audius.co/radiojuicy/tohaj-long-drive')
    expect(track?.tags).toEqual(['Hip-Hop/Rap', 'Melancholy', 'lofi', 'beats', 'jazz'])
    expect(track?.builtin).toBe(false)
  })

  it('过滤不可播放、门控与删除曲目', () => {
    expect(mapAudiusTrack({ ...audiusRaw, is_streamable: false })).toBeNull()
    expect(mapAudiusTrack({ ...audiusRaw, is_stream_gated: true })).toBeNull()
    expect(mapAudiusTrack({ ...audiusRaw, is_delete: true })).toBeNull()
    expect(mapAudiusTrack({ ...audiusRaw, title: '  ' })).toBeNull()
    expect(mapAudiusTrack(null)).toBeNull()
  })
})

describe('mapItunesTrack', () => {
  it('映射为 30 秒官方试听并升级封面', () => {
    const track = mapItunesTrack(itunesRaw, 'TW')
    expect(track).not.toBeNull()
    expect(track?.id).toBe('itunes-TW-42')
    expect(track?.source).toBe('online')
    expect(track?.provider).toBe('itunes')
    expect(track?.providerId).toBe('TW-42')
    expect(track?.preview).toBe(true)
    expect(track?.duration).toBe(30)
    expect(track?.cover).toBe('https://is1.mzstatic.com/image/thumb/abc/600x600bb.jpg')
    expect(track?.url).toBe('https://audio.example/preview.m4a')
    expect(track?.externalUrl).toBe('https://music.apple.com/album/42')
    expect(track?.description).toBe('30 秒官方试听 · 原曲 6:10')
    expect(track?.tags).toEqual(['Pop', '试听'])
  })

  it('没有试听地址或缺少必要字段时过滤', () => {
    expect(mapItunesTrack({ ...itunesRaw, previewUrl: undefined }, 'TW')).toBeNull()
    expect(mapItunesTrack({ ...itunesRaw, trackName: '' }, 'TW')).toBeNull()
    expect(mapItunesTrack({ ...itunesRaw, trackId: undefined }, 'TW')).toBeNull()
  })
})

describe('isPlayableRadioStation', () => {
  it('只接受 HTTPS 的 MP3/AAC/OGG 直播流', () => {
    expect(isPlayableRadioStation(radioRaw)).toBe(true)
    expect(isPlayableRadioStation({ ...radioRaw, hls: 1 })).toBe(false)
    expect(isPlayableRadioStation({ ...radioRaw, url_resolved: 'http://stream.example/a.mp3' })).toBe(false)
    expect(isPlayableRadioStation({ ...radioRaw, url_resolved: 'https://stream.example/a.m3u8' })).toBe(false)
    expect(isPlayableRadioStation({ ...radioRaw, codec: 'UNKNOWN' })).toBe(false)
    expect(isPlayableRadioStation({ ...radioRaw, lastcheckok: 0 })).toBe(false)
  })
})

describe('mapRadioStation', () => {
  it('映射为 Radio Browser 目录电台', () => {
    const track = mapRadioStation(radioRaw)
    expect(track).not.toBeNull()
    expect(track?.id).toBe('rb-uuid-1')
    expect(track?.title).toBe('Jazz FM')
    expect(track?.artist).toBe('法国')
    expect(track?.source).toBe('radio')
    expect(track?.provider).toBe('radio-browser')
    expect(track?.radio).toBe(true)
    expect(track?.url).toBe('https://stream.example/jazz.mp3')
    expect(track?.externalUrl).toBe('https://jazz.example')
    expect(track?.tags).toEqual(['法国', 'jazz', 'smooth'])
    expect(track?.description).toContain('来自法国的公共电台 · MP3 128kbps')
  })

  it('不可播放的目录项返回 null', () => {
    expect(mapRadioStation({ ...radioRaw, codec: 'UNKNOWN' })).toBeNull()
    expect(mapRadioStation(null)).toBeNull()
  })
})

describe('mapOpenverseTrack', () => {
  const raw = {
    id: 'ov-1',
    title: 'Latino Jazz',
    url: 'https://prod-1.storage.jamendo.com/?trackid=15767&format=mp32',
    creator: 'Les Oreilles',
    license: 'by-nc-nd',
    license_version: '2.5',
    license_url: 'https://creativecommons.org/licenses/by-nc-nd/2.5/',
    provider: 'jamendo',
    category: 'music',
    genres: ['funk', 'jazz'],
    duration: 202000,
    thumbnail: 'https://api.openverse.org/v1/audio/ov-1/thumb/',
    foreign_landing_url: 'https://www.jamendo.com/track/15767',
    audio_set: { title: 'Sandwich' }
  }

  it('映射为可完整播放的 CC 曲目并保留许可', () => {
    const track = mapOpenverseTrack(raw)
    expect(track).not.toBeNull()
    expect(track?.id).toBe('openverse-ov-1')
    expect(track?.title).toBe('Latino Jazz')
    expect(track?.artist).toBe('Les Oreilles')
    expect(track?.album).toBe('Sandwich')
    expect(track?.duration).toBe(202)
    expect(track?.source).toBe('online')
    expect(track?.provider).toBe('openverse')
    expect(track?.license).toBe('CC BY-NC-ND 2.5')
    expect(track?.licenseUrl).toBe('https://creativecommons.org/licenses/by-nc-nd/2.5/')
    expect(track?.tags).toEqual(['funk', 'jazz', 'CC BY-NC-ND 2.5'])
    expect(track?.externalUrl).toBe('https://www.jamendo.com/track/15767')
  })

  it('缺少 id / 非 https 地址时过滤', () => {
    expect(mapOpenverseTrack({ ...raw, id: undefined })).toBeNull()
    expect(mapOpenverseTrack({ ...raw, url: 'http://example.com/a.mp3' })).toBeNull()
    expect(mapOpenverseTrack({ ...raw, title: '' })).toBeNull()
  })
})

describe('Internet Archive', () => {
  it('映射条目为待解析的在线曲目', () => {
    const track = mapArchiveItem(
      {
        identifier: 'ird059',
        title: 'The Conet Project',
        creator: 'The Conet Project',
        year: 1997,
        downloads: 100
      },
      'netlabels'
    )
    expect(track?.id).toBe('archive-ird059')
    expect(track?.provider).toBe('archive')
    expect(track?.providerId).toBe('ird059')
    expect(track?.url).toBe('')
    expect(track?.album).toContain('独立厂牌')
    expect(track?.externalUrl).toBe('https://archive.org/details/ird059')
    expect(track?.cover).toContain('/services/img/ird059')
    expect(track?.tags).toEqual(['独立厂牌', '1997'])
  })

  it('解析时长与下载地址', () => {
    expect(parseArchiveLength('243.62')).toBeCloseTo(243.62)
    expect(parseArchiveLength('04:03')).toBe(243)
    expect(parseArchiveLength('1:02:03')).toBe(3723)
    expect(parseArchiveLength(undefined)).toBe(0)
    expect(archiveDownloadUrl('ird 059', 'disc 1/01 song.mp3')).toBe(
      'https://archive.org/download/ird%20059/disc%201/01%20song.mp3'
    )
  })

  it('优先选择 MP3，同一曲目去重，并排除图片/频谱', () => {
    const file = pickArchiveAudioFile([
      { name: '__ia_thumb.jpg', format: 'Item Tile', size: '9000' },
      { name: '01-song_spectrogram.png', format: 'Thumbnail' },
      { name: '01-song.ogg', format: 'Ogg Vorbis', track: '1', length: '240' },
      { name: '01-song.mp3', format: 'VBR MP3', track: '1', length: '241', title: 'Song One' },
      { name: '01-song_64kb.mp3', format: '64Kbps MP3', track: '1' },
      { name: '02-next.mp3', format: 'VBR MP3', track: '2' }
    ])
    expect(file?.name).toBe('01-song.mp3')
    expect(file?.title).toBe('Song One')
  })

  it('清洗 Lucene 查询符号', () => {
    expect(escapeArchiveQuery('jazz (live) "2024" +boot')).toBe('jazz live 2024 boot')
  })
})

describe('mapCommonsAudio', () => {
  const page = {
    pageid: 123,
    title: 'File:Aliens (trailer music).flac',
    imageinfo: [
      {
        url: 'https://upload.wikimedia.org/wikipedia/commons/6/65/Aliens.flac',
        mime: 'audio/flac',
        size: 17921675,
        duration: 150.02,
        descriptionurl: 'https://commons.wikimedia.org/wiki/File:Aliens.flac',
        extmetadata: {
          Artist: {
            value:
              '<a href="//commons.wikimedia.org/wiki/User:X">Raspberry Music</a>'
          },
          LicenseShortName: { value: 'CC BY 3.0' },
          LicenseUrl: { value: 'https://creativecommons.org/licenses/by/3.0/' },
          ImageDescription: { value: 'Trailer music' }
        }
      }
    ]
  }

  it('映射维基共享音频并清洗 HTML 作者', () => {
    const track = mapCommonsAudio(page)
    expect(track?.id).toBe('wikimedia-123')
    expect(track?.title).toBe('Aliens (trailer music)')
    expect(track?.artist).toBe('Raspberry Music')
    expect(track?.duration).toBeCloseTo(150.02)
    expect(track?.provider).toBe('wikimedia')
    expect(track?.license).toBe('CC BY 3.0')
    expect(track?.licenseUrl).toBe('https://creativecommons.org/licenses/by/3.0/')
    expect(track?.description).toContain('Trailer music')
  })

  it('过滤非音频 MIME 与超大文件', () => {
    expect(
      mapCommonsAudio({
        ...page,
        imageinfo: [{ ...page.imageinfo[0], mime: 'image/jpeg' }]
      })
    ).toBeNull()
    expect(
      mapCommonsAudio({
        ...page,
        imageinfo: [{ ...page.imageinfo[0], size: 60 * 1024 * 1024 }]
      })
    ).toBeNull()
  })
})

describe('mapNeteaseTrack', () => {
  it('正确映射网易云单曲数据并将 http 封面升级为 https', () => {
    const raw = {
      id: 66842,
      title: '十年',
      author: '陈奕迅',
      pic: 'http://p1.music.126.net/abc.jpg',
      url: 'https://met.liiiu.cn/meting/api?server=netease&type=url&id=66842'
    }
    const track = mapNeteaseTrack(raw)
    expect(track).not.toBeNull()
    expect(track?.id).toBe('netease-66842')
    expect(track?.title).toBe('十年')
    expect(track?.artist).toBe('陈奕迅')
    expect(track?.provider).toBe('netease')
    expect(track?.source).toBe('online')
    expect(track?.cover).toBe('https://p1.music.126.net/abc.jpg')
    expect(track?.url).toBe('https://met.liiiu.cn/meting/api?server=netease&type=url&id=66842')
    expect(track?.externalUrl).toBe('https://music.163.com/#/song?id=66842')
  })

  it('缺失显式 id 时从 url 参数中自动提取', () => {
    const raw = {
      title: '江南',
      author: '林俊杰',
      url: 'https://met.liiiu.cn/meting/api?server=netease&type=url&id=108914'
    }
    const track = mapNeteaseTrack(raw)
    expect(track).not.toBeNull()
    expect(track?.id).toBe('netease-108914')
    expect(track?.providerId).toBe('108914')
  })

  it('无效数据返回 null', () => {
    expect(mapNeteaseTrack(null)).toBeNull()
    expect(mapNeteaseTrack({})).toBeNull()
    expect(mapNeteaseTrack({ title: '   ' })).toBeNull()
  })
})
