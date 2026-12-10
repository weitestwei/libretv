// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type BackHandlerModule = typeof import('./backHandler')

let module: BackHandlerModule
let back: () => boolean

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('window', {} as Window)
  module = await import('./backHandler')
  module.installAndroidBackHandler()
  back = (window as unknown as { __androidBack: () => boolean }).__androidBack
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('registerAndroidBackHandler', () => {
  it('未注册处理器时交给原生后退', () => {
    expect(back()).toBe(false)
  })

  it('后注册的弹层先消费返回键', () => {
    const first = vi.fn(() => true)
    const second = vi.fn(() => true)
    module.registerAndroidBackHandler(first)
    module.registerAndroidBackHandler(second)

    expect(back()).toBe(true)
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
  })

  it('上层返回 false 时继续交给下层，最后才交给原生', () => {
    const outer = vi.fn(() => true)
    const inner = vi.fn(() => false)
    module.registerAndroidBackHandler(outer)
    module.registerAndroidBackHandler(inner)

    expect(back()).toBe(true)
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).toHaveBeenCalledTimes(1)

    inner.mockReturnValue(false)
    outer.mockReturnValue(false)
    expect(back()).toBe(false)
  })

  it('注销只移除自己的处理器，重复注销不影响其他弹层', () => {
    const keep = vi.fn(() => true)
    const remove = vi.fn(() => true)
    module.registerAndroidBackHandler(keep)
    const unregister = module.registerAndroidBackHandler(remove)

    unregister()
    unregister()
    expect(back()).toBe(true)
    expect(remove).not.toHaveBeenCalled()
    expect(keep).toHaveBeenCalledTimes(1)
  })

  it('空注册返回可直接调用的注销函数', () => {
    const unregister = module.registerAndroidBackHandler(null)
    expect(() => unregister()).not.toThrow()
  })
})
