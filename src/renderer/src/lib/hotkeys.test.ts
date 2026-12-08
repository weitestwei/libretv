import { describe, expect, it } from 'vitest'
import { formatHotkeyKey, normalizeHotkeyKey } from './hotkeys'

describe('快捷键录制', () => {
  it('字母统一大写，数字原样保留', () => {
    expect(normalizeHotkeyKey('m')).toBe('M')
    expect(normalizeHotkeyKey('K')).toBe('K')
    expect(normalizeHotkeyKey('5')).toBe('5')
  })

  it('只开放 F1–F10，避免 F11/F12 全屏和开发者工具', () => {
    expect(normalizeHotkeyKey('f1')).toBe('F1')
    expect(normalizeHotkeyKey('F10')).toBe('F10')
    expect(normalizeHotkeyKey('F11')).toBeNull()
    expect(normalizeHotkeyKey('F12')).toBeNull()
  })

  it('拒绝回车、空格等不适合做全局热键的按键', () => {
    expect(normalizeHotkeyKey('Enter')).toBeNull()
    expect(normalizeHotkeyKey(' ')).toBeNull()
    expect(normalizeHotkeyKey('Escape')).toBeNull()
  })

  it('展示层把修饰键转换为 Windows 习惯的叫法', () => {
    expect(formatHotkeyKey('Control')).toBe('Ctrl')
    expect(formatHotkeyKey('CommandOrControl')).toBe('Ctrl')
    expect(formatHotkeyKey('Super')).toBe('Win')
    expect(formatHotkeyKey('Meta')).toBe('Win')
    expect(formatHotkeyKey('Alt')).toBe('Alt')
    expect(formatHotkeyKey('M')).toBe('M')
  })
})
