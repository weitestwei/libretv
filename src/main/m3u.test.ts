import { describe, expect, it } from 'vitest'
import { parseM3U } from './m3u'

describe('parseM3U', () => {
  it('解析标准 EXTINF 频道', () => {
    const text = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="cctv1" tvg-logo="https://x.com/1.png" group-title="央视",CCTV-1 综合',
      'http://iptv.example.com/cctv1.m3u8',
      '#EXTINF:-1 group-title="卫视",湖南卫视',
      'http://iptv.example.com/hunan.m3u8'
    ].join('\n')
    const channels = parseM3U(text)
    expect(channels).toHaveLength(2)
    expect(channels[0]).toMatchObject({
      name: 'CCTV-1 综合',
      url: 'http://iptv.example.com/cctv1.m3u8',
      group: '央视',
      tvgId: 'cctv1'
    })
    expect(channels[1].group).toBe('卫视')
  })

  it('支持 #EXTGRP 与 #EXTVLCOPT', () => {
    const text = [
      '#EXTM3U',
      '#EXTINF:-1,凤凰中文',
      '#EXTGRP:港澳',
      '#EXTVLCOPT:http-user-agent=MyUA',
      '#EXTVLCOPT:http-referrer=http://ref.example.com/',
      'http://h/a.m3u8'
    ].join('\n')
    const [ch] = parseM3U(text)
    expect(ch.group).toBe('港澳')
    expect(ch.userAgent).toBe('MyUA')
    expect(ch.referrer).toBe('http://ref.example.com/')
  })

  it('裸 URL 行也可解析', () => {
    const channels = parseM3U('http://a.com/1.m3u8\nhttp://a.com/2.m3u8')
    expect(channels).toHaveLength(2)
    expect(channels[0].group).toBe('未分组')
  })

  it('忽略空白与注释行', () => {
    const text = '\n# Hello\n\n#EXTINF:-1,台1\nhttp://a.com/1.m3u8\n'
    const channels = parseM3U(text)
    expect(channels).toHaveLength(1)
  })
})
