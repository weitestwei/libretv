import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '@shared/updates'
import type { useUpdateStore as UpdateStore } from './updates'

const mocks = vi.hoisted(() => ({
  status: vi.fn<() => Promise<UpdateStatus>>(),
  check: vi.fn<() => Promise<UpdateStatus>>(),
  download: vi.fn<() => Promise<UpdateStatus>>(),
  cancel: vi.fn<() => Promise<UpdateStatus>>(),
  install: vi.fn<() => Promise<UpdateStatus>>(),
  toast: vi.fn()
}))

vi.mock('./app', () => ({ useAppStore: { getState: () => ({ toastShow: mocks.toast }) } }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function status(phase: UpdateStatus['phase'] = 'available', version = '0.6.5'): UpdateStatus {
  return {
    phase, currentVersion: '0.6.4', downloadedBytes: 0, totalBytes: phase === 'unavailable' ? 0 : 100,
    ...(['available', 'downloading', 'downloaded', 'error'].includes(phase) ? {
      release: { version, publishedAt: '2026-12-07T00:00:00.000Z', notes: '更新说明', size: 100 }
    } : {})
  }
}

let store: typeof UpdateStore
let startup: () => Promise<void>

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.stubGlobal('window', { libretv: { updates: mocks } })
  const module = await import('./updates')
  store = module.useUpdateStore
  startup = module.checkForUpdatesOnStartup
})

afterEach(() => vi.unstubAllGlobals())

describe('update state response ordering', () => {
  it('does not let an old refresh replace a completed check and newer refresh', async () => {
    const old = deferred<UpdateStatus>()
    mocks.status.mockReturnValueOnce(old.promise).mockResolvedValueOnce(status('available', '0.6.6'))
    mocks.check.mockResolvedValueOnce(status('available', '0.6.6'))
    const pending = store.getState().refresh()
    await store.getState().check()
    await store.getState().refresh()
    old.resolve(status('available', '0.6.5'))
    expect(await pending).toBeUndefined()
    expect(store.getState().status?.release?.version).toBe('0.6.6')
    expect(store.getState().busy).toBe(false)
  })

  it('keeps the latest requested refresh when snapshots arrive out of order', async () => {
    const old = deferred<UpdateStatus>()
    mocks.status.mockReturnValueOnce(old.promise).mockResolvedValueOnce(status('downloaded'))
    const pending = store.getState().refresh()
    await store.getState().refresh()
    old.resolve(status('downloading'))
    await pending
    expect(store.getState().status?.phase).toBe('downloaded')
  })

  it('ignores a late refresh failure after a successful manual operation', async () => {
    const old = deferred<UpdateStatus>()
    mocks.status.mockReturnValueOnce(old.promise)
    mocks.check.mockResolvedValueOnce(status())
    const pending = store.getState().refresh()
    await store.getState().check()
    old.reject(new Error('旧请求断开'))
    await pending
    expect(store.getState().error).toBeNull()
    expect(store.getState().status?.phase).toBe('available')
  })

  it('clears an old bridge error so a fresh native error can be displayed', async () => {
    mocks.status.mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce({ ...status('error'), error: '安装包摘要不符' })
    await store.getState().refresh()
    expect(store.getState().error).toBe('连接中断')
    await store.getState().refresh()
    expect(store.getState().error).toBeNull()
    expect(store.getState().status?.error).toBe('安装包摘要不符')
  })

  it.each(['refresh', 'check'] as const)('replaces stale release and errors with unavailable on %s', async (action) => {
    store.setState({
      status: { ...status('error'), downloadedBytes: 40, error: '安装包下载失败' },
      error: '连接中断'
    })
    const unavailable = status('unavailable')
    mocks[action === 'refresh' ? 'status' : action].mockResolvedValueOnce(unavailable)
    await store.getState()[action]()
    expect(store.getState().status).toEqual(unavailable)
    expect(store.getState().error).toBeNull()
    expect(store.getState().busy).toBe(false)
  })

  it('preserves native reveal semantics against a stale installation snapshot and passes no action arguments', async () => {
    const old = deferred<UpdateStatus>()
    const manual: UpdateStatus = { ...status('downloaded'), installAction: 'reveal', verificationNotice: '未验证发布者，请自行安装' }
    mocks.status.mockReturnValueOnce(old.promise)
    mocks.install.mockResolvedValueOnce(manual)
    const pending = store.getState().refresh()
    await store.getState().install()
    old.resolve({ ...status('downloaded'), installAction: 'install' })
    await pending
    expect(store.getState().status).toEqual(manual)
    expect(mocks.install.mock.calls).toEqual([[]])
    expect(store.getState().busy).toBe(false)
  })

  it('keeps legacy native installation status compatible when action metadata is omitted', async () => {
    mocks.install.mockResolvedValueOnce(status('downloaded'))
    await store.getState().install()
    expect(store.getState().status?.installAction).toBeUndefined()
    expect(store.getState().status?.verificationNotice).toBeUndefined()
    expect(mocks.install.mock.calls).toEqual([[]])
  })

  it('skips polling and duplicate actions while a manual check is in flight', async () => {
    const checking = deferred<UpdateStatus>()
    mocks.check.mockReturnValueOnce(checking.promise)
    const pending = store.getState().check()
    await store.getState().refresh()
    await store.getState().check()
    expect(mocks.status).not.toHaveBeenCalled()
    expect(mocks.check).toHaveBeenCalledTimes(1)
    checking.resolve(status())
    await pending
    expect(store.getState().busy).toBe(false)
  })
})

describe('startup update check', () => {
  it('retires its initial snapshot when a manual check finishes first', async () => {
    const old = deferred<UpdateStatus>()
    mocks.status.mockReturnValueOnce(old.promise)
    mocks.check.mockResolvedValueOnce(status('available', '0.6.6'))
    const pending = startup()
    await store.getState().check()
    old.resolve(status('idle'))
    await pending
    expect(store.getState().status?.release?.version).toBe('0.6.6')
    expect(mocks.check).toHaveBeenCalledTimes(1)
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('checks and notifies only once across concurrent startup callers', async () => {
    mocks.status.mockResolvedValueOnce(status('idle'))
    mocks.check.mockResolvedValueOnce(status())
    await Promise.all([startup(), startup()])
    expect(mocks.status).toHaveBeenCalledTimes(1)
    expect(mocks.check).toHaveBeenCalledTimes(1)
    expect(mocks.toast).toHaveBeenCalledOnce()
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('0.6.5'))
  })

  it('describes manual startup updates as opening a folder and updating by hand', async () => {
    mocks.status.mockResolvedValueOnce({ ...status('idle'), installAction: 'reveal' })
    mocks.check.mockResolvedValueOnce({ ...status(), installAction: 'reveal', verificationNotice: '未验证发布者，请自行安装' })
    await startup()
    expect(mocks.toast).toHaveBeenCalledWith('发现新版本 v0.6.5，可在设置 → 在线更新中下载并打开文件位置，手动更新')
    expect(store.getState().status?.verificationNotice).toContain('未验证发布者')
  })

  it.each(['idle', 'up-to-date', 'unavailable'] as const)('does not notify about an unavailable Android package from %s', async (initialPhase) => {
    mocks.status.mockResolvedValueOnce(status(initialPhase))
    mocks.check.mockResolvedValueOnce(status('unavailable'))
    await startup()
    expect(store.getState().status).toEqual(status('unavailable'))
    expect(mocks.check).toHaveBeenCalledTimes(initialPhase === 'unavailable' ? 0 : 1)
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('does not check an unconfigured updater', async () => {
    mocks.status.mockResolvedValueOnce(status('unconfigured'))
    await startup()
    expect(store.getState().status?.phase).toBe('unconfigured')
    expect(mocks.check).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
  })
})
