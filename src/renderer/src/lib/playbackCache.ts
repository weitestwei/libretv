import type { VideoCacheStatus } from '@shared/types'

interface PlaybackCacheApi {
  cacheStart(payload: { url: string; position: number }): Promise<string | null>
  cacheUpdate(payload: { sessionId: string; position: number }): Promise<VideoCacheStatus | null>
  cacheStop(payload: { sessionId: string }): Promise<boolean>
}

/** 缓存位置独立于历史记录；退出时也退休尚未完成的绑定与状态回调。 */
export function createPlaybackCacheClient(
  api: PlaybackCacheApi,
  url: string,
  position: number,
  readPosition: () => number,
  onStatus: (status: VideoCacheStatus | null) => void
): { ready: Promise<void>; update: () => Promise<void>; close: () => void } {
  let closed = false
  let sessionId: string | null = null
  let updating = false
  const stop = (id: string): void => { void api.cacheStop({ sessionId: id }).catch(() => undefined) }
  const update = async (): Promise<void> => {
    if (closed || !sessionId || updating) return
    const value = readPosition()
    if (!Number.isFinite(value) || value < 0) return
    updating = true
    try {
      const status = await api.cacheUpdate({ sessionId, position: value })
      if (!closed) onStatus(status)
    } catch {
      // 缓存状态失败不打断播放器本身。
    } finally {
      updating = false
    }
  }
  const ready = api.cacheStart({ url, position }).then(async (id) => {
    if (closed) {
      if (id) stop(id)
      return
    }
    sessionId = id
    await update()
  }).catch(() => undefined)
  return {
    ready,
    update,
    close: () => {
      if (closed) return
      closed = true
      if (sessionId) stop(sessionId)
      sessionId = null
    }
  }
}
