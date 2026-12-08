import { describe, expect, it } from 'vitest'
import type { PlayLine } from './types'
import { playbackIndex, playbackSearchParams, recoverPlayback } from './playbackRecovery'

const line = (name: string, episodes: string[]): PlayLine => ({
  name, episodes: episodes.map((name) => ({ name, url: `https://media.example/${name}` }))
})
const saved = { lineIndex: 1, episodeIndex: 2, lineName: '主线', episodeName: '第3集', position: 125.5 }

describe('recoverPlayback', () => {
  it('relocates line and episode by stable names after both reorder', () => {
    expect(recoverPlayback([line('主线', ['第3集', '第1集']), line('备用', ['第1集'])], saved))
      .toMatchObject({ ok: true, lineIndex: 0, episodeIndex: 0, sameEpisode: true, position: 125.5 })
  })

  it('keeps the named episode but drops progress when a line is deleted', () => {
    expect(recoverPlayback([line('备用', ['第1集', '第3集'])], saved))
      .toMatchObject({ ok: true, lineIndex: 0, episodeIndex: 1, sameEpisode: false, position: 0, notice: expect.any(String) })
  })

  it('clamps a removed episode to a playable fallback without relabeling its old position', () => {
    expect(recoverPlayback([line('主线', ['第1集', '第2集'])], saved))
      .toMatchObject({ ok: true, episodeIndex: 1, sameEpisode: false, position: 0 })
  })

  it.each([NaN, Infinity, -1, 0.5, '', 'NaN', 'Infinity', 'x', null, undefined, {}, 2 ** 54])(
    'normalizes invalid index %s', (invalid) => {
      expect(playbackIndex(invalid)).toBeNull()
      expect(recoverPlayback([line('主线', ['第1集'])], { lineIndex: invalid, episodeIndex: invalid, position: 80 }))
        .toMatchObject({ ok: true, lineIndex: 0, episodeIndex: 0, position: 0 })
    })

  it('rejects missing/empty detail playlists with an actionable error', () => {
    for (const lines of [null, undefined, [], [line('空', [])]]) {
      expect(recoverPlayback(lines, saved)).toMatchObject({ ok: false, error: expect.stringMatching(/刷新详情.*切换来源/) })
    }
  })

  it('does not infer identity from indexes, ambiguous names or changed names', () => {
    const cases = [
      { lines: [line('主线', ['第3集'])], input: { lineIndex: 0, episodeIndex: 0, position: 200 } },
      { lines: [line('主线', ['第3集', '第3集'])], input: saved },
      { lines: [line('主线', ['第3集']), line('主线', ['第3集'])], input: saved },
      { lines: [line('主线', ['第4集'])], input: saved }
    ]
    for (const { lines, input } of cases) {
      expect(recoverPlayback(lines, input)).toMatchObject({ ok: true, sameEpisode: false, position: 0 })
    }
  })

  it('normalizes harmless name width/case/whitespace but preserves episode numbering', () => {
    expect(recoverPlayback([line(' ＭＡＩＮ ', [' EP03 '])], { lineName: 'main', episodeName: 'ep03', position: 20 }))
      .toMatchObject({ ok: true, sameEpisode: true, position: 20 })
    expect(recoverPlayback([line('主线', ['第30集'])], saved)).toMatchObject({ ok: true, position: 0 })
  })

  it('ignores nonfinite positions and rememberProgress=false', () => {
    const lines = [line('主线', ['第3集'])]
    for (const position of [NaN, Infinity, -1, 'bad', {}]) {
      expect(recoverPlayback(lines, { ...saved, position })).toMatchObject({ ok: true, position: 0 })
    }
    expect(recoverPlayback(lines, saved, false)).toMatchObject({ ok: true, sameEpisode: true, position: 0 })
  })

  it('carries encoded stable identity through Home/History/Detail route parameters', () => {
    const input = { ...saved, lineName: '主线 & A', episodeName: '03#特别篇' }
    const params = new URLSearchParams(playbackSearchParams(input).toString())
    expect(params.get('lineName')).toBe(input.lineName)
    expect(params.get('episodeName')).toBe(input.episodeName)
    expect(params.get('t')).toBe('125.5')
    expect(playbackSearchParams(input, false).has('t')).toBe(false)
  })
})
