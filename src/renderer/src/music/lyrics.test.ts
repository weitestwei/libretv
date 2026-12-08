import { describe, expect, it } from 'vitest'
import { activeLyricIndex, isSyncedLyrics, parseLrc } from './lyrics'

describe('parseLrc', () => {
  it('解析时间标签、毫秒与一行多标签', () => {
    const lines = parseLrc('[00:12.50]第一句\n[00:20.00][00:30.00]重复句\n[01:02]最后一句')
    expect(lines).toEqual([
      { time: 12.5, text: '第一句' },
      { time: 20, text: '重复句' },
      { time: 30, text: '重复句' },
      { time: 62, text: '最后一句' }
    ])
  })

  it('支持 offset 并过滤元信息', () => {
    const lines = parseLrc('[ti:测试]\n[ar:歌手]\n[offset:500]\n[00:10.00]你好')
    expect(lines).toEqual([{ time: 10.5, text: '你好' }])
  })

  it('没有时间轴时按纯文本返回', () => {
    const lines = parseLrc('第一行\n\n第二行')
    expect(lines).toEqual([
      { time: -1, text: '第一行' },
      { time: -1, text: '第二行' }
    ])
    expect(isSyncedLyrics(lines)).toBe(false)
  })

  it('空歌词返回空数组', () => {
    expect(parseLrc()).toEqual([])
    expect(parseLrc('   ')).toEqual([])
  })
})

describe('activeLyricIndex', () => {
  const lines = parseLrc('[00:00.00]a\n[00:10.00]b\n[00:20.00]c')

  it('返回当前时间对应的最后一行', () => {
    expect(activeLyricIndex(lines, 0)).toBe(0)
    expect(activeLyricIndex(lines, 9.8)).toBe(0)
    expect(activeLyricIndex(lines, 9.9)).toBe(1)
    expect(activeLyricIndex(lines, 10)).toBe(1)
    expect(activeLyricIndex(lines, 25)).toBe(2)
  })

  it('无时间轴时返回 -1', () => {
    expect(activeLyricIndex(parseLrc('纯文本'), 10)).toBe(-1)
    expect(activeLyricIndex([], 10)).toBe(-1)
  })
})
