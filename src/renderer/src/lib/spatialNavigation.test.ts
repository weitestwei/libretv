import { describe, expect, it } from 'vitest'
import { chooseSpatialCandidate, type FocusRect, type SpatialCandidate } from './spatialNavigation'

function rect(left: number, top: number, width = 160, height = 90): FocusRect {
  return { left, top, width, height, right: left + width, bottom: top + height }
}

function candidates(items: Array<[string, FocusRect]>): Array<SpatialCandidate<string>> {
  return items.map(([element, box]) => ({ element, rect: box }))
}

describe('chooseSpatialCandidate', () => {
  it('向右优先同一行的最近卡片，而不是斜下方更近的卡片', () => {
    const current = rect(0, 100)
    const next = chooseSpatialCandidate(current, candidates([
      ['same-row', rect(200, 100)],
      ['diagonal', rect(180, 210)]
    ]), 'right')
    expect(next).toBe('same-row')
  })

  it('向下优先同一列的下一行', () => {
    const current = rect(200, 100)
    const next = chooseSpatialCandidate(current, candidates([
      ['same-column', rect(200, 220)],
      ['right-row', rect(400, 210)]
    ]), 'down')
    expect(next).toBe('same-column')
  })

  it('不选择反方向或与当前重叠的候选', () => {
    const current = rect(200, 100)
    expect(chooseSpatialCandidate(current, candidates([
      ['behind', rect(0, 100)],
      ['overlap', rect(220, 100)]
    ]), 'right')).toBeNull()
    expect(chooseSpatialCandidate(current, candidates([
      ['above', rect(200, 0)],
      ['same', rect(200, 100)]
    ]), 'down')).toBeNull()
  })

  it('左侧和上方也按主轴距离与对齐程度选择', () => {
    const current = rect(400, 300)
    expect(chooseSpatialCandidate(current, candidates([
      ['left-row', rect(200, 300)],
      ['left-up', rect(220, 180)]
    ]), 'left')).toBe('left-row')
    expect(chooseSpatialCandidate(current, candidates([
      ['up-column', rect(400, 120)],
      ['up-left', rect(250, 150)]
    ]), 'up')).toBe('up-column')
  })

  it('没有候选时返回 null，调用方保留默认滚动', () => {
    expect(chooseSpatialCandidate(rect(0, 0), [], 'down')).toBeNull()
    expect(chooseSpatialCandidate(rect(0, 0), candidates([['tiny', rect(100, 0, 1, 1)]]), 'right')).toBeNull()
  })
})
