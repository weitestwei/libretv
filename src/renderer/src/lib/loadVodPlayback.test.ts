import { describe, expect, it, vi } from 'vitest'
import type { SourceConfig, VodItem } from '@shared/types'
import { loadVodPlayback, type PlaybackLoaderApi } from './loadVodPlayback'

const source: SourceConfig = { id: 's', name: '源', enabled: true, api: 'https://catalog.example/api', createdAt: 1 }
const detail = (token: string): VodItem => ({
  vod_id: 'v', vod_name: '测试', vod_play_from: '主线',
  vod_play_url: `第2集$https://media.example/2?token=${token}#第1集$https://media.example/1?token=${token}`
})
const selection = { lineIndex: 0, episodeIndex: 1, lineName: '主线', episodeName: '第2集', position: 88 }
function api(): PlaybackLoaderApi {
  return {
    settings: vi.fn(async () => ({ rememberProgress: true })),
    sources: vi.fn(async () => [source]),
    detail: vi.fn(async () => detail('new')),
    resolve: vi.fn(async ({ url }) => `https://proxy.example/?url=${encodeURIComponent(url)}`)
  }
}

describe('loadVodPlayback', () => {
  it('waits for cold-start settings before resolving or choosing resume position', async () => {
    const loader = api()
    let ready!: (value: { rememberProgress: boolean }) => void
    loader.settings = () => new Promise((resolve) => { ready = resolve })
    const pending = loadVodPlayback(loader, 's', 'v', selection)
    expect(loader.detail).not.toHaveBeenCalled()
    expect(loader.resolve).not.toHaveBeenCalled()
    ready({ rememberProgress: true })
    const result = await pending
    expect(result.recovery).toMatchObject({ episodeIndex: 0, position: 88 })
    expect(loader.detail).toHaveBeenCalledWith({ sourceId: 's', vodId: 'v', fresh: true })
  })

  it('refreshes details and resolution on every retry of an expired URL', async () => {
    const loader = api()
    loader.detail = vi.fn().mockResolvedValueOnce(detail('old')).mockResolvedValueOnce(detail('fresh'))
    const initial = await loadVodPlayback(loader, 's', 'v', selection)
    const retried = await loadVodPlayback(loader, 's', 'v', { ...selection, position: 134 }, { preservePosition: true })
    expect(initial.resolved.url).toContain('old')
    expect(retried.resolved.url).toContain('fresh')
    expect(retried.recovery.position).toBe(134)
    expect(loader.detail).toHaveBeenCalledTimes(2)
    expect(loader.resolve).toHaveBeenCalledTimes(2)
  })

  it('honors disabled progress and preserves only current-session position during retries', async () => {
    const loader = api()
    loader.settings = async () => ({ rememberProgress: false })
    expect((await loadVodPlayback(loader, 's', 'v', selection)).recovery.position).toBe(0)
    expect((await loadVodPlayback(loader, 's', 'v', selection, { preservePosition: true })).recovery.position).toBe(88)
  })

  it.each([null, undefined, {}, { ...detail('x'), vod_id: 'other' }])('rejects missing/wrong detail %s', async (value) => {
    const loader = api()
    loader.detail = async () => value
    await expect(loadVodPlayback(loader, 's', 'v', selection)).rejects.toThrow(/详情.*刷新/)
    expect(loader.resolve).not.toHaveBeenCalled()
  })

  it('does not spin forever when resolution fails or is empty', async () => {
    const loader = api()
    loader.resolve = async () => { throw new Error('token expired') }
    await expect(loadVodPlayback(loader, 's', 'v', selection)).rejects.toThrow('token expired')
    loader.resolve = async () => ({ url: '' })
    await expect(loadVodPlayback(loader, 's', 'v', selection)).rejects.toThrow(/重试/)
  })

  it('does not resolve stale in-flight details or a removed source', async () => {
    const loader = api()
    let current = true
    loader.detail = async () => { current = false; return detail('x') }
    await expect(loadVodPlayback(loader, 's', 'v', selection, { isCurrent: () => current }))
      .rejects.toThrow('已取消')
    expect(loader.resolve).not.toHaveBeenCalled()
    loader.detail = async () => detail('x')
    loader.sources = async () => []
    await expect(loadVodPlayback(loader, 's', 'v', selection)).rejects.toThrow(/来源已删除/)
  })
})
