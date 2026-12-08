import { describe, expect, it } from 'vitest'
import { parseFileName, readAudioTags } from './id3'

function syncsafe(value: number): number[] {
  return [
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f
  ]
}

function be32(value: number): number[] {
  return [(value >> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0))
}

function frame(id: string, body: number[]): number[] {
  return [...ascii(id), ...be32(body.length), 0, 0, ...body]
}

function textFrame(id: string, text: string): number[] {
  return frame(id, [3, ...new TextEncoder().encode(text)])
}

function buildMp3Tag(): Uint8Array {
  const image = [0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 40 }, (_, i) => i)]
  const frames = [
    ...textFrame('TIT2', '夜航'),
    ...textFrame('TPE1', '测试歌手'),
    ...textFrame('TALB', '测试专辑'),
    ...frame('APIC', [3, ...ascii('image/jpeg'), 0, 3, 0, ...image]),
    ...frame('USLT', [3, ...ascii('eng'), 0, ...new TextEncoder().encode('[00:01.00]第一句')])
  ]
  return new Uint8Array([
    0x49,
    0x44,
    0x33, // ID3
    3,
    0,
    0,
    ...syncsafe(frames.length),
    ...frames
  ])
}

describe('readAudioTags', () => {
  it('解析 ID3v2 文本、封面与歌词', async () => {
    const file = new File([buildMp3Tag() as unknown as BlobPart], 'demo.mp3', { type: 'audio/mpeg' })
    const tags = await readAudioTags(file)
    expect(tags.title).toBe('夜航')
    expect(tags.artist).toBe('测试歌手')
    expect(tags.album).toBe('测试专辑')
    expect(tags.lyrics).toBe('[00:01.00]第一句')
    expect(tags.cover?.type).toBe('image/jpeg')
    expect((await tags.cover!.arrayBuffer()).byteLength).toBe(44)
  })

  it('无标签文件返回空对象', async () => {
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'plain.mp3', { type: 'audio/mpeg' })
    expect(await readAudioTags(file)).toEqual({})
  })
})

describe('parseFileName', () => {
  it('识别「歌手 - 歌名」与序号前缀', () => {
    expect(parseFileName('01. 周杰伦 - 夜曲.mp3')).toEqual({ artist: '周杰伦', title: '夜曲' })
    expect(parseFileName('普通歌曲.flac')).toEqual({ title: '普通歌曲' })
    expect(parseFileName('Artist - Song.m4a')).toEqual({ artist: 'Artist', title: 'Song' })
  })
})
