import { describe, expect, it } from 'vitest'
import { extractM3U8FromHtml } from './m3u8'

const page = 'https://v.example.com/play/abc123'

describe('extractM3U8FromHtml', () => {
  it('提取 const vid = 形式（光速资源实测格式）', () => {
    const html = `<script>
      const vid = 'https://v.gsuus.com/play/nelr86jb/index.m3u8';
      const videoConfig = { url: vid };
    </script>`
    expect(extractM3U8FromHtml(html, page)).toBe('https://v.gsuus.com/play/nelr86jb/index.m3u8')
  })

  it('提取 JSON 字段形式并处理转义斜杠', () => {
    const html = `{"url":"https:\\/\\/cdn.example.com\\/hls\\/movie.m3u8?token=1"}`
    expect(extractM3U8FromHtml(html, page)).toBe('https://cdn.example.com/hls/movie.m3u8?token=1')
  })

  it('提取协议相对地址并补全', () => {
    const html = `src: "//cdn.example.com/a/b.m3u8"`
    expect(extractM3U8FromHtml(html, page)).toBe('https://cdn.example.com/a/b.m3u8')
  })

  it('提取相对路径并基于页面地址解析', () => {
    const html = `player.load('/play/hls/abc/index.m3u8')`
    expect(extractM3U8FromHtml(html, page)).toBe('https://v.example.com/play/hls/abc/index.m3u8')
  })

  it('无 m3u8 返回 null', () => {
    expect(extractM3U8FromHtml('<html><body>普通页面</body></html>', page)).toBeNull()
  })

  it('多候选时取第一个可解析的', () => {
    const html = `
      <script>var a = 'noturl'; var b = 'https://real.example.com/v.m3u8';</script>`
    expect(extractM3U8FromHtml(html, page)).toBe('https://real.example.com/v.m3u8')
  })
})
