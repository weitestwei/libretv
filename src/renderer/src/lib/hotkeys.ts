/** 快捷键录制工具的纯函数，方便单测；Electron accelerator 使用 Control/Alt/Shift/Super */

export function normalizeHotkeyKey(key: string): string | null {
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase()
  if (/^[0-9]$/.test(key)) return key
  // F11 全屏、F12 开发者工具都容易误触/泄露，不开放录制
  if (/^F([1-9]|10)$/i.test(key)) return key.toUpperCase()
  return null
}

export function formatHotkeyKey(key: string): string {
  if (key === 'Control' || key === 'CommandOrControl') return 'Ctrl'
  if (key === 'Meta' || key === 'Super') return 'Win'
  return key
}
