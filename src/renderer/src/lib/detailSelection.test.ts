import { describe, expect, it } from 'vitest'
import type { HistoryItem, PlayLine } from '@shared/types'
import { recoverDetailResume } from './detailSelection'

const line = (name: string, episodes: string[]): PlayLine => ({
  name,
  episodes: episodes.map((episode, index) => ({ name: episode, url: `https://media.example/${name}/${index}` }))
})

const history: HistoryItem = {
  key: 'source:vod',
  title: '示例影片',
  sourceId: 'source',
  sourceName: '测试源',
  vodId: 'vod',
  lineIndex: 0,
  lineName: '主线',
  episodeIndex: 1,
  episodeName: '第2集',
  position: 125,
  duration: 600,
  updatedAt: 1
}

const lines = [line('主线', ['第1集', '第2集']), line('备用线', ['第2集', '第1集'])]

describe('recoverDetailResume', () => {
  it('continues the uniquely matching episode on the selected line from its beginning', () => {
    expect(recoverDetailResume(lines, history, 1)).toMatchObject({
      lineIndex: 1,
      episodeIndex: 0,
      episodeName: '第2集',
      position: 0,
      hasSavedProgress: false
    })
  })

  it('preserves progress only while the uniquely recovered original line remains selected', () => {
    expect(recoverDetailResume(lines, history, 0)).toMatchObject({
      lineIndex: 0,
      episodeIndex: 1,
      position: 125,
      hasSavedProgress: true
    })
  })

  it('does not map history onto an ambiguous or differently named episode', () => {
    expect(recoverDetailResume([lines[0], line('备用线', ['第2集', '第2集'])], history, 1)).toBeNull()
    expect(recoverDetailResume([lines[0], line('备用线', ['第3集'])], history, 1)).toBeNull()
  })

  it('does not show a resume target when progress memory is disabled', () => {
    expect(recoverDetailResume(lines, history, 0, false)).toBeNull()
  })
})
