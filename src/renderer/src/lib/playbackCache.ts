import type { VideoCacheStatus } from '@shared/types'

interface PlaybackCacheApi {
  cacheStart(payload: { url: string; position: number }): Promise<string | null>
  cacheUpdate(payload: { sessionId: string; position: number; paused?: boolean }): Promise<VideoCacheStatus | null>
  cacheStop(payload: { sessionId: string }): Promise<boolean>
}

/** 缓存位置独立于历史记录；退出时也退休尚未完成的绑定与状态回调。 */
export function createPlaybackCacheClient(
  api: PlaybackCacheApi,
  url: string,
  position: number,
  readPosition: () => number,
  onStatus: (status: VideoCacheStatus | null) => void
): { ready: Promise<void>; update: (paused?: boolean) => Promise<void>; close: () => void } {
  let closed = false
  let sessionId: string | null = null
  let updating = false
  // 在途请求期间到来的暂停/恢复状态先记住，请求结束后立刻补发，避免刹车迟到一个周期。
  let pendingPaused: boolean | undefined
  const stop = (id: string): void => { void api.cacheStop({ sessionId: id }).catch(() => undefined) }
  const update = async (paused?: boolean): Promise<void> => {
    if (closed || !sessionId) return
    if (updating) {
      if (paused !== undefined) pendingPaused = paused
      return
    }
    const value = readPosition()
    if (!Number.isFinite(value) || value < 0) return
    updating = true
    try {
      const status = await api.cacheUpdate(paused === undefined ? { sessionId, position: value } : { sessionId, position: value, paused })
      if (!closed) onStatus(status)
    } catch {
      // 缓存状态失败不打断播放器本身。
    } finally {
      updating = false
      const next = pendingPaused
      pendingPaused = undefined
      if (next !== undefined && !closed) void update(next)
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
