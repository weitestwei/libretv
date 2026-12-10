// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isTelevisionUserAgent } from './tvMode'

const TELEVISION_USER_AGENT = 'Mozilla/5.0 (Linux; Android 12; Android TV) AppleWebKit/537.36'
const LIBRETV_TV_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) LibreTVTV/1.0'
const ANDROID_PHONE_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36'
const DESKTOP_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0'
const TV_LAYOUT_KEY = 'libretv.tv-layout'
const TV_NAVIGATION_KEY = 'libretv.tv-navigation'

type BrowserOptions = {
  userAgent?: string
  coarsePointer?: boolean
  hoverNone?: boolean
  storedValues?: Record<string, string>
  failWrites?: boolean
}

function stubBrowser(options: BrowserOptions = {}) {
  const values = new Map<string, string>(Object.entries(options.storedValues ?? {}))
  const localStorage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      if (options.failWrites) throw new Error('storage unavailable')
      values.set(key, String(value))
    }),
    removeItem: vi.fn((key: string) => values.delete(key)),
    clear: vi.fn(() => values.clear()),
    key: vi.fn((index: number) => [...values.keys()][index] ?? null),
    get length() {
      return values.size
    }
  }
  const documentElement = { dataset: {} as Record<string, string> }
  const window = {
    matchMedia: vi.fn((query: string) => ({
      matches: query === '(pointer: coarse)'
        ? options.coarsePointer ?? false
        : query === '(hover: none)' ? options.hoverNone ?? false : false
    })),
    dispatchEvent: vi.fn(() => true),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }

  vi.stubGlobal('localStorage', localStorage as unknown as Storage)
  vi.stubGlobal('navigator', { userAgent: options.userAgent ?? DESKTOP_USER_AGENT } as Navigator)
  vi.stubGlobal('window', window as unknown as Window)
  vi.stubGlobal('document', { documentElement } as unknown as Document)

  return { values, localStorage, documentElement }
}

let tvMode: typeof import('./tvMode')

beforeEach(async () => {
  vi.resetModules()
  tvMode = await import('./tvMode')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('isTelevisionUserAgent', () => {
  it('识别 Android TV / 盒子 / 厂商电视 UA', () => {
    expect(isTelevisionUserAgent('Mozilla/5.0 (Linux; Android 12; Android TV) AppleWebKit/537.36')).toBe(true)
    expect(isTelevisionUserAgent('Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233) AppleWebKit/537.36')).toBe(true)
    expect(isTelevisionUserAgent('Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36')).toBe(true)
  })

  it('识别原生注入的 LibreTVTV 标记', () => {
    expect(isTelevisionUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel) LibreTVTV/1.0')).toBe(true)
  })

  it('不把桌面应用名 LibreTV 或普通 Android 手机误判为电视', () => {
    expect(isTelevisionUserAgent('Mozilla/5.0 LibreTV/0.6.8 Chrome/120 Electron/45')).toBe(false)
    expect(isTelevisionUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36')).toBe(false)
  })
})

describe('TV layout and navigation preferences', () => {
  it.each([TELEVISION_USER_AGENT, LIBRETV_TV_USER_AGENT])('auto-enables layout for TV UA: %s', (userAgent) => {
    stubBrowser({ userAgent })

    expect(tvMode.getTvLayoutEnabled()).toBe(true)
    expect(tvMode.getTvNavigationEnabled()).toBe(true)
  })

  it('keeps layout off for an Android phone with coarse-pointer remote navigation', () => {
    const { documentElement } = stubBrowser({
      userAgent: ANDROID_PHONE_USER_AGENT,
      coarsePointer: true
    })

    expect(tvMode.getTvLayoutEnabled()).toBe(false)
    expect(tvMode.getTvNavigationEnabled()).toBe(true)
    tvMode.applyTvNavigation()
    expect(documentElement.dataset.tv).toBe('on')
    expect(documentElement.dataset.tvLayout).toBe('off')
  })

  it.each([
    { enabled: true, userAgent: DESKTOP_USER_AGENT },
    { enabled: false, userAgent: TELEVISION_USER_AGENT }
  ])('uses persisted layout $enabled over UA defaults', ({ enabled, userAgent }) => {
    stubBrowser({
      userAgent,
      storedValues: { [TV_LAYOUT_KEY]: JSON.stringify(enabled) }
    })

    expect(tvMode.getTvLayoutEnabled()).toBe(enabled)
  })

  it('enables navigation for manually enabled desktop layout unless navigation is explicitly off', () => {
    stubBrowser()

    tvMode.setTvLayoutEnabled(true)
    expect(tvMode.getTvLayoutEnabled()).toBe(true)
    expect(tvMode.getTvNavigationEnabled()).toBe(true)

    tvMode.setTvNavigationEnabled(false)
    expect(tvMode.getTvLayoutEnabled()).toBe(true)
    expect(tvMode.getTvNavigationEnabled()).toBe(false)
  })

  it('allows navigation to toggle without changing an explicitly disabled layout', () => {
    stubBrowser({ storedValues: { [TV_LAYOUT_KEY]: 'false' } })

    tvMode.setTvNavigationEnabled(true)
    expect(tvMode.getTvNavigationEnabled()).toBe(true)
    expect(tvMode.getTvLayoutEnabled()).toBe(false)

    tvMode.setTvNavigationEnabled(false)
    expect(tvMode.getTvNavigationEnabled()).toBe(false)
    expect(tvMode.getTvLayoutEnabled()).toBe(false)
  })

  it('falls back to UA and pointer defaults for malformed stored values', () => {
    stubBrowser({
      userAgent: ANDROID_PHONE_USER_AGENT,
      coarsePointer: true,
      storedValues: {
        [TV_LAYOUT_KEY]: '{',
        [TV_NAVIGATION_KEY]: '1'
      }
    })

    expect(tvMode.getTvLayoutEnabled()).toBe(false)
    expect(tvMode.getTvNavigationEnabled()).toBe(true)
  })

  it('retains session preferences after storage writes fail and updates document flags', () => {
    const { documentElement, localStorage } = stubBrowser({ failWrites: true })

    tvMode.setTvLayoutEnabled(true)
    expect(localStorage.setItem).toHaveBeenCalledWith(TV_LAYOUT_KEY, 'true')
    expect(tvMode.getTvLayoutEnabled()).toBe(true)
    expect(tvMode.getTvNavigationEnabled()).toBe(true)
    expect(documentElement.dataset.tv).toBe('on')
    expect(documentElement.dataset.tvLayout).toBe('on')

    tvMode.setTvNavigationEnabled(false)
    expect(localStorage.setItem).toHaveBeenCalledWith(TV_NAVIGATION_KEY, 'false')
    expect(tvMode.getTvNavigationEnabled()).toBe(false)
    expect(tvMode.getTvLayoutEnabled()).toBe(true)
    expect(documentElement.dataset.tv).toBe('off')
    expect(documentElement.dataset.tvLayout).toBe('on')
  })
})
