import { useSyncExternalStore } from 'react'
import { isAndroid } from '../mobile/platform'

/**
 * 遥控器导航与电视布局分别保存：手机可使用方向键，但仍保留触屏布局。
 * 电视 UA 默认开启大屏布局，用户可在设置中覆盖；偏好只保存在本机。
 */

const KEY_TV_NAVIGATION = 'libretv.tv-navigation'
const KEY_TV_LAYOUT = 'libretv.tv-layout'
const TV_MODE_CHANGED = 'libretv:tv-mode-changed'
const sessionOverrides = new Map<string, boolean>()

function readOverride(key: string): boolean | null {
  if (sessionOverrides.has(key)) return sessionOverrides.get(key)!
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    const value = JSON.parse(raw)
    return typeof value === 'boolean' ? value : null
  } catch {
    return null
  }
}

function writeOverride(key: string, enabled: boolean): void {
  try {
    localStorage.setItem(key, JSON.stringify(enabled))
    sessionOverrides.delete(key)
  } catch {
    // 隐私模式/配额不足时仍保留本次会话的设置。
    sessionOverrides.set(key, enabled)
  }
}

export function isTelevisionUserAgent(userAgent: string): boolean {
  // 不能只匹配 "TV"：Electron 的 UA 可能包含应用名 LibreTV。
  return /\b(?:Android TV|Google TV|AFT[A-Z0-9]+|BRAVIA|SmartTV|Tizen|Web0S|HbbTV|CrKey|LibreTVTV)\b/i.test(userAgent)
}

function autoEnabled(): boolean {
  if (isAndroid) return true
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  if (isTelevisionUserAgent(navigator.userAgent)) return true
  try {
    return window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches
  } catch {
    return false
  }
}

export function getTvLayoutEnabled(): boolean {
  return readOverride(KEY_TV_LAYOUT) ??
    (typeof navigator !== 'undefined' && isTelevisionUserAgent(navigator.userAgent))
}

export function getTvNavigationEnabled(): boolean {
  return readOverride(KEY_TV_NAVIGATION) ?? (getTvLayoutEnabled() || autoEnabled())
}

export function applyTvNavigation(enabled: boolean = getTvNavigationEnabled()): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.tv = enabled ? 'on' : 'off'
  document.documentElement.dataset.tvLayout = getTvLayoutEnabled() ? 'on' : 'off'
}

function notifyChanged(): void {
  applyTvNavigation()
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TV_MODE_CHANGED))
}

function subscribe(listener: () => void): () => void {
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== KEY_TV_LAYOUT && event.key !== KEY_TV_NAVIGATION) return
    applyTvNavigation()
    listener()
  }
  window.addEventListener(TV_MODE_CHANGED, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(TV_MODE_CHANGED, listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useTvLayout(): boolean {
  return useSyncExternalStore(subscribe, getTvLayoutEnabled, () => false)
}

export function setTvLayoutEnabled(enabled: boolean): void {
  writeOverride(KEY_TV_LAYOUT, enabled)
  notifyChanged()
}

export function setTvNavigationEnabled(enabled: boolean): void {
  writeOverride(KEY_TV_NAVIGATION, enabled)
  notifyChanged()
}
