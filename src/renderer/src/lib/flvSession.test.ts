import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFlvSession } from './flvSession'

function fakePlayer() {
  let error: (() => void) | undefined
  return {
    on: vi.fn((_event: string, listener: () => void) => { error = listener }),
    off: vi.fn(),
    load: vi.fn(),
    play: vi.fn((): Promise<void> | void => undefined),
    destroy: vi.fn(),
    emitError: (): void => error?.()
  }
}

function setup() {
  let active = true
  const players: ReturnType<typeof fakePlayer>[] = []
  const createPlayer = vi.fn(() => {
    const player = fakePlayer()
    players.push(player)
    return player
  })
  const attachPlayer = vi.fn()
  const onRetry = vi.fn()
  const onError = vi.fn()
  const session = createFlvSession({
    createPlayer,
    attachPlayer,
    errorEvent: 'error',
    isActive: () => active,
    onRetry,
    onError
  })
  return {
    session, players, createPlayer, attachPlayer, onRetry, onError,
    deactivate: (): void => { active = false }
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('FLV session', () => {
  it('错误后延迟重连，旧实例重复错误不能销毁新实例或多次重连', () => {
    const { session, players, createPlayer, onRetry } = setup()
    session.start()
    const first = players[0]
    first.emitError()
    first.emitError()
    session.start()
    expect(first.off).toHaveBeenCalledTimes(1)
    expect(first.destroy).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1199)
    expect(createPlayer).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(createPlayer).toHaveBeenCalledTimes(2)
    expect(players[1].play).toHaveBeenCalledTimes(1)
    first.emitError()
    vi.runAllTimers()
    expect(createPlayer).toHaveBeenCalledTimes(2)
    expect(players[1].destroy).not.toHaveBeenCalled()
    session.destroy()
  })

  it('重连期间销毁会清 timer，已排队的旧 timer 也不能重新创建或播放', () => {
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const { session, players, createPlayer, onRetry, onError } = setup()
    session.start()
    players[0].emitError()
    const staleTimer = timers.mock.calls[0][0] as () => void
    session.destroy()
    session.destroy()
    expect(vi.getTimerCount()).toBe(0)
    staleTimer()
    players[0].emitError()
    session.start()
    vi.runAllTimers()
    expect(createPlayer).toHaveBeenCalledTimes(1)
    expect(players[0].play).toHaveBeenCalledTimes(1)
    expect(players[0].destroy).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it('直接销毁幂等，destroy 同步发出的旧错误也不触发重连', () => {
    const { session, players, createPlayer, onRetry } = setup()
    session.start()
    players[0].destroy.mockImplementation(() => players[0].emitError())
    session.destroy()
    session.destroy()
    players[0].emitError()
    vi.runAllTimers()
    expect(players[0].off).toHaveBeenCalledTimes(1)
    expect(players[0].destroy).toHaveBeenCalledTimes(1)
    expect(createPlayer).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('session 已过期时错误与 timer 都不能创建新播放器', () => {
    const { session, players, createPlayer, deactivate } = setup()
    session.start()
    players[0].emitError()
    deactivate()
    players[0].emitError()
    vi.runAllTimers()
    session.start()
    expect(createPlayer).toHaveBeenCalledTimes(1)
    session.destroy()
  })

  it('最多重连两次，最终错误后不可再次启动', () => {
    const { session, players, createPlayer, onRetry, onError } = setup()
    session.start()
    players[0].emitError()
    vi.advanceTimersByTime(1200)
    players[1].emitError()
    vi.advanceTimersByTime(2399)
    expect(createPlayer).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    players[2].emitError()
    players[2].emitError()
    session.start()
    vi.runAllTimers()
    expect(createPlayer).toHaveBeenCalledTimes(3)
    expect(onRetry.mock.calls).toEqual([[1], [2]])
    expect(onError).toHaveBeenCalledTimes(1)
    for (const player of players) expect(player.destroy).toHaveBeenCalledTimes(1)
  })

  it('load 同步报错后不能继续调用已销毁实例的 play', () => {
    const { session, players, attachPlayer } = setup()
    attachPlayer.mockImplementation((player: ReturnType<typeof fakePlayer>) => {
      player.load.mockImplementation(() => player.emitError())
    })
    session.start()
    expect(players[0].destroy).toHaveBeenCalledTimes(1)
    expect(players[0].play).not.toHaveBeenCalled()
    session.destroy()
  })

  it('重连创建实例抛错时报告一次错误，清理后不再启动', () => {
    const { session, players, createPlayer, onError } = setup()
    session.start()
    players[0].emitError()
    createPlayer.mockImplementationOnce(() => { throw new Error('create failed') })
    vi.runAllTimers()
    session.destroy()
    session.start()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(createPlayer).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
