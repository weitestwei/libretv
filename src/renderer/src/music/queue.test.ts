import { describe, expect, it } from 'vitest'
import { insertNext, nextTrackId, prevTrackId } from './queue'

const queue = ['a', 'b', 'c']
const base = { shuffle: false, repeat: 'all' as const, auto: false }

describe('nextTrackId', () => {
  it('顺序推进并在列表循环时回绕', () => {
    expect(nextTrackId(queue, 'a', base)).toBe('b')
    expect(nextTrackId(queue, 'c', base)).toBe('a')
  })

  it('自动播完且循环关闭时在队尾停止', () => {
    expect(nextTrackId(queue, 'c', { ...base, repeat: 'off', auto: true })).toBeNull()
    expect(nextTrackId(queue, 'c', { ...base, repeat: 'off', auto: false })).toBe('a')
  })

  it('单曲循环只在自动推进时生效', () => {
    expect(nextTrackId(queue, 'b', { ...base, repeat: 'one', auto: true })).toBe('b')
    expect(nextTrackId(queue, 'b', { ...base, repeat: 'one', auto: false })).toBe('c')
  })

  it('随机模式避免选中当前曲目', () => {
    const random = () => 0
    expect(nextTrackId(queue, 'a', { ...base, shuffle: true, random })).toBe('b')
    expect(nextTrackId(queue, 'b', { ...base, shuffle: true, random: () => 0.99 })).toBe('c')
  })

  it('空队列或未知当前曲目', () => {
    expect(nextTrackId([], 'a', base)).toBeNull()
    expect(nextTrackId(queue, 'x', base)).toBe('a')
    expect(nextTrackId(queue, null, base)).toBe('a')
  })
})

describe('prevTrackId', () => {
  it('队首回绕到队尾', () => {
    expect(prevTrackId(queue, 'a')).toBe('c')
    expect(prevTrackId(queue, 'c')).toBe('b')
    expect(prevTrackId([], 'a')).toBeNull()
  })
})

describe('insertNext', () => {
  it('插到当前曲目之后并去重', () => {
    expect(insertNext(['a', 'b', 'c'], 'a', 'c')).toEqual(['a', 'c', 'b'])
    expect(insertNext(['a', 'b'], 'b', 'x')).toEqual(['a', 'b', 'x'])
    expect(insertNext(['a'], null, 'x')).toEqual(['x', 'a'])
  })
})
