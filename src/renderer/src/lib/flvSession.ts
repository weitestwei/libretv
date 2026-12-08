/** FLV 实例与重连计时器共用一个生命周期，避免旧回调在切台后重新播放。 */
export interface FlvSessionPlayer {
  on: (event: string, listener: () => void) => void
  off: (event: string, listener: () => void) => void
  load: () => void
  play: () => Promise<void> | void
  destroy: () => void
}

export interface FlvSession {
  start: () => void
  destroy: () => void
}

interface FlvSessionOptions<T extends FlvSessionPlayer> {
  createPlayer: () => T
  attachPlayer: (player: T) => void
  errorEvent: string
  isActive: () => boolean
  onRetry: (attempt: number) => void
  onError: () => void
}

export function createFlvSession<T extends FlvSessionPlayer>({
  createPlayer,
  attachPlayer,
  errorEvent,
  isActive,
  onRetry,
  onError
}: FlvSessionOptions<T>): FlvSession {
  let disposed = false
  let attempts = 0
  let player: T | null = null
  let removeErrorListener: (() => void) | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  const active = (): boolean => !disposed && isActive()

  const releasePlayer = (): void => {
    const current = player
    const removeListener = removeErrorListener
    player = null
    removeErrorListener = null
    try {
      removeListener?.()
    } catch {
      /* ignore */
    }
    try {
      current?.destroy()
    } catch {
      /* ignore */
    }
  }

  const destroy = (): void => {
    if (disposed) return
    disposed = true
    if (reconnectTimer !== null) clearTimeout(reconnectTimer)
    reconnectTimer = null
    releasePlayer()
  }

  const fail = (): void => {
    if (!active()) return
    destroy()
    onError()
  }

  const start = (): void => {
    if (!active() || player || reconnectTimer !== null) return
    let next: T | null = null
    try {
      next = createPlayer()
      if (!active()) {
        next.destroy()
        return
      }
      const current = next
      player = current
      const onPlayerError = (): void => {
        if (!active() || player !== current) return
        releasePlayer()
        if (!active()) return
        // 直播流抖动：最多重连两次，之后交给用户换台。
        if (attempts >= 2) {
          fail()
          return
        }
        attempts += 1
        const timer = setTimeout(() => {
          if (!active() || reconnectTimer !== timer) return
          reconnectTimer = null
          start()
        }, 1200 * attempts)
        reconnectTimer = timer
        onRetry(attempts)
      }
      removeErrorListener = () => current.off(errorEvent, onPlayerError)
      current.on(errorEvent, onPlayerError)
      if (!active() || player !== current) return
      attachPlayer(current)
      if (!active() || player !== current) return
      current.load()
      if (!active() || player !== current) return
      void Promise.resolve(current.play()).catch(() => undefined)
    } catch {
      if (!active() || (next && player !== next)) return
      releasePlayer()
      fail()
    }
  }

  return { start, destroy }
}
