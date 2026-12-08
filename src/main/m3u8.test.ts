import { describe, expect, it } from 'vitest'
import { analyzeCachePlaylist, isAdUri, rewritePlaylist, isM3U8Body } from './m3u8'

const origin = 'https://cdn.example.com/hls/movie/index.m3u8'
const fakeRewrite = (url: string): string => `PROXY(${url})`

describe('rewritePlaylist', () => {
  it('改写分片相对地址为绝对代理地址', () => {
    const input = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXTINF:10.0,',
      'seg-1.ts',
      '#EXTINF:10.0,',
      'sub/dir/seg-2.ts',
      '#EXT-X-ENDLIST'
    ].join('\n')
    const out = rewritePlaylist(input, { playlistUrl: origin, rewrite: fakeRewrite })
    expect(out).toContain('PROXY(https://cdn.example.com/hls/movie/seg-1.ts)')
    expect(out).toContain('PROXY(https://cdn.example.com/hls/movie/sub/dir/seg-2.ts)')
    expect(out).toContain('#EXTM3U')
  })

  it('改写绝对地址与查询串保持原样', () => {
    const seg = 'https://other.com/a/b.ts?token=123&x=1'
    const out = rewritePlaylist(`#EXTM3U\n#EXTINF:5,\n${seg}\n`, {
      playlistUrl: origin,
      rewrite: fakeRewrite
    })
    expect(out).toContain(`PROXY(${seg})`)
  })

  it('改写 EXT-X-KEY / EXT-X-MAP / EXT-X-MEDIA 里的 URI', () => {
    const input = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",URI="audio/index.m3u8"',
      '#EXTINF:10,',
      's1.ts'
    ].join('\n')
    const out = rewritePlaylist(input, { playlistUrl: origin, rewrite: fakeRewrite })
    expect(out).toContain('URI="PROXY(https://cdn.example.com/hls/movie/key.bin)"')
    expect(out).toContain('URI="PROXY(https://cdn.example.com/hls/movie/init.mp4)"')
    expect(out).toContain('URI="PROXY(https://cdn.example.com/hls/movie/audio/index.m3u8)"')
  })

  it('默认不过滤广告分片', () => {
    const input = '#EXTM3U\n#EXTINF:5,\nhttps://cdn.example.com/ad/ad1.ts\n#EXTINF:5,\nreal.ts'
    const out = rewritePlaylist(input, { playlistUrl: origin, rewrite: fakeRewrite })
    expect(out).toContain('ad1.ts')
    expect(out).toContain('real.ts')
  })

  it('开启广告过滤时丢弃广告分片及其紧邻标签', () => {
    const input = [
      '#EXTM3U',
      '#EXTINF:5,',
      'https://cdn.example.com/ad/1.ts',
      '#EXTINF:10,',
      'https://cdn.example.com/normal/1.ts'
    ].join('\n')
    const out = rewritePlaylist(input, { playlistUrl: origin, rewrite: fakeRewrite, adFilter: true })
    expect(out).not.toContain('ad/1.ts')
    expect(out).toContain('normal/1.ts')
    // 对应 EXTINF 也应被移除
    expect(out.match(/#EXTINF/g)?.length).toBe(1)
  })

  it('保留注释标签内容（如 EXT-X-DISCONTINUITY）', () => {
    const input = '#EXTM3U\n#EXT-X-DISCONTINUITY\n#EXTINF:5,\ns.ts\n#EXT-X-ENDLIST'
    const out = rewritePlaylist(input, { playlistUrl: origin, rewrite: fakeRewrite })
    expect(out).toContain('#EXT-X-DISCONTINUITY')
    expect(out).toContain('#EXT-X-ENDLIST')
  })

  it('onSegment 回调带出每个分片时长，供按秒定位预取', () => {
    const input = [
      '#EXTM3U',
      '#EXTINF:4.5,',
      'a.ts',
      '#EXTINF:10.0,',
      'b.ts',
      '#EXTINF:6,',
      'c.ts'
    ].join('\n')
    const collected: Array<[string, number]> = []
    rewritePlaylist(input, {
      playlistUrl: origin,
      rewrite: fakeRewrite,
      onSegment: (absolute, duration) => collected.push([absolute, duration])
    })
    expect(collected.map(([, duration]) => duration)).toEqual([4.5, 10, 6])
  })

  it('onTagUri 回调带出 KEY/MAP 地址并区分类型', () => {
    const input = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",URI="audio/index.m3u8"',
      '#EXTINF:10,',
      's1.ts'
    ].join('\n')
    const collected: Array<[string, string]> = []
    rewritePlaylist(input, {
      playlistUrl: origin,
      rewrite: fakeRewrite,
      onTagUri: (absolute, kind) => collected.push([absolute, kind])
    })
    expect(collected).toEqual([
      ['https://cdn.example.com/hls/movie/key.bin', 'key'],
      ['https://cdn.example.com/hls/movie/key.bin', 'key'],
      ['https://cdn.example.com/hls/movie/init.mp4', 'map'],
      ['https://cdn.example.com/hls/movie/audio/index.m3u8', 'other']
    ])
  })
})

describe('analyzeCachePlaylist', () => {
  it('tracks rotated KEY/MAP dependencies including the key used to encrypt the map', () => {
    const result = analyzeCachePlaylist([
      '#EXTM3U', '#EXT-X-KEY:METHOD=AES-128,URI="key-a"', '#EXT-X-MAP:URI="init"',
      '#EXTINF:4,', 'first.ts', '#EXT-X-KEY:METHOD=AES-128,URI="key-b"', '#EXTINF:6,', 'second.ts',
      '#EXT-X-KEY:METHOD=NONE', '#EXTINF:5,', 'third.ts', '#EXT-X-ENDLIST'
    ].join('\n'), origin)
    expect(result.supported).toBe(true)
    expect(result.segments.map((segment) => segment.duration)).toEqual([4, 6, 5])
    expect(result.segments.map((segment) => segment.dependencies.map((dep) => new URL(dep.url).pathname.split('/').at(-1))))
      .toEqual([['key-a', 'init'], ['key-a', 'init', 'key-b'], ['key-a', 'init']])
  })

  it.each([
    '#EXT-X-BYTERANGE:10@0', '#EXT-X-MAP:URI="init",BYTERANGE="10@0"',
    '#EXT-X-PART:DURATION=1,URI="part.ts"', '#EXT-X-GAP', '#EXT-X-DEFINE:NAME="x",VALUE="y"',
    '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"', '#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"'
  ])('rejects unsupported ordinary-file caching for %s', (tag) => {
    expect(analyzeCachePlaylist(`#EXTM3U\n${tag}\n#EXTINF:4,\nseg.ts\n#EXT-X-ENDLIST`, origin).supported).toBe(false)
  })

  it('requires ENDLIST, valid durations and non-nested HTTP media', () => {
    expect(analyzeCachePlaylist('#EXTM3U\n#EXTINF:4,\ns.ts', origin).supported).toBe(false)
    expect(analyzeCachePlaylist('#EXTM3U\n#EXTINF:NaN,\ns.ts\n#EXT-X-ENDLIST', origin).supported).toBe(false)
    expect(analyzeCachePlaylist('#EXTM3U\n#EXTINF:4,\nchild.m3u8\n#EXT-X-ENDLIST', origin).supported).toBe(false)
    expect(analyzeCachePlaylist('#EXTM3U\n#EXTINF:4,\nfile:///s.ts\n#EXT-X-ENDLIST', origin).supported).toBe(false)
  })

  it('resolves master variants and keeps ad-filtered media duration aligned', () => {
    const master = analyzeCachePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh.m3u8', origin)
    expect(master.supported).toBe(true)
    expect(master.variants).toEqual([new URL('low.m3u8', origin).toString(), new URL('high.m3u8', origin).toString()])
    const media = analyzeCachePlaylist('#EXTM3U\n#EXTINF:2,\nad/a.ts\n#EXTINF:4,\ns.ts\n#EXT-X-ENDLIST', origin, true)
    expect(media.segments).toHaveLength(1)
    expect(media.segments[0].duration).toBe(4)
  })
})

describe('isAdUri', () => {
  it('命中常见广告路径', () => {
    expect(isAdUri('https://x.com/ad/1.ts')).toBe(true)
    expect(isAdUri('https://x.com/guanggao01.ts')).toBe(true)
    expect(isAdUri('https://x.com/sponsor2/seg.ts')).toBe(true)
  })
  it('不误伤正常地址', () => {
    expect(isAdUri('https://x.com/video/1.ts')).toBe(false)
    expect(isAdUri('https://x.com/address/1.ts')).toBe(false)
    expect(isAdUri('https://x.com/grads/1.ts')).toBe(false)
  })
})

describe('isM3U8Body', () => {
  it('识别 #EXTM3U 开头', () => {
    expect(isM3U8Body(new TextEncoder().encode('#EXTM3U\n#EXT-X-VERSION:3'))).toBe(true)
    expect(isM3U8Body(new TextEncoder().encode('\uFEFF#EXTM3U\n'))).toBe(true)
  })
  it('识别非播放列表', () => {
    expect(isM3U8Body(new TextEncoder().encode('{"code":1}'))).toBe(false)
    expect(isM3U8Body(new Uint8Array([0x00, 0x01, 0x02]))).toBe(false)
  })
})
