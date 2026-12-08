/**
 * 摸鱼 / 隐私应急模式（桌面端）。
 *
 * 设计目标：按下全局快捷键后，先由主进程同步静音，再通知渲染层暂停并盖上伪装壳；
 * 退出时恢复进入前的标题、图标、任务栏、全屏与播放状态。
 */
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, powerMonitor, Tray } from 'electron'
import { IPC } from '@shared/ipc'
import { STEALTH_TEMPLATE_MAP } from '@shared/stealth'
import type {
  StealthEnterPayload,
  StealthHotkeyStatus,
  StealthMode,
  StealthRuntimeState,
  StealthTemplate
} from '@shared/types'
import { getDb } from './store'
import { STEALTH_ICONS } from './stealthIcons'

interface WindowSnapshot {
  bounds: Electron.Rectangle
  maximized: boolean
  fullscreen: boolean
  title: string
  wasMuted: boolean
}

let win: BrowserWindow | null = null
let active = false
let mode: StealthMode | null = null
let snapshot: WindowSnapshot | null = null
let tray: Tray | null = null
let registered: string[] = []
let lastHotkeyStatus: StealthHotkeyStatus = { normal: false, panic: false }
let blurMuted = false
let safetyMuted = false
let globalListenersInstalled = false
/** 设置页录制快捷键时临时挂起全局快捷键，避免录制组合键时误触发 */
let shortcutSuspendCount = 0

function stealthSettings() {
  return getDb().settings.stealth
}

function isUsable(target: BrowserWindow | null): target is BrowserWindow {
  return Boolean(target && !target.isDestroyed())
}

export function getStealthState(): StealthRuntimeState {
  return {
    active,
    mode,
    template: stealthSettings().template,
    hotkeyStatus: lastHotkeyStatus,
    platformSupported: true
  }
}

/** 窗口创建/重建时调用；全局监听只安装一次 */
export function initStealth(window: BrowserWindow): void {
  win = window
  installWindowListeners(window)

  if (!globalListenersInstalled) {
    globalListenersInstalled = true
    powerMonitor.on('lock-screen', pauseForSafety)
    powerMonitor.on('suspend', pauseForSafety)
    powerMonitor.on('unlock-screen', resumeAfterSafety)
    powerMonitor.on('resume', resumeAfterSafety)
    app.on('will-quit', disposeStealth)
  }

  refreshStealthShortcuts()
}

/** 设置变更后重新注册快捷键（禁用时同时退出伪装） */
export function refreshStealthShortcuts(): StealthHotkeyStatus {
  unregisterHotkeys()
  // 录制期间保持挂起，等录制结束后再按最新设置注册
  if (shortcutSuspendCount > 0) return lastHotkeyStatus

  const settings = stealthSettings()

  if (!settings.enabled) {
    if (active) exitStealth()
    lastHotkeyStatus = { normal: false, panic: false }
    broadcastShortcutStatus()
    return lastHotkeyStatus
  }

  let normal = false
  let panic = false

  if (settings.hotkey) {
    try {
      normal = globalShortcut.register(settings.hotkey, () => handleHotkey('disguise'))
      if (normal) registered.push(settings.hotkey)
    } catch {
      normal = false
    }
  }

  // 两个快捷键相同时不再重复注册，设置页会提示冲突
  if (settings.panicHotkey && settings.panicHotkey !== settings.hotkey) {
    try {
      panic = globalShortcut.register(settings.panicHotkey, () => handleHotkey('hide'))
      if (panic) registered.push(settings.panicHotkey)
    } catch {
      panic = false
    }
  }

  lastHotkeyStatus = { normal, panic }
  broadcastShortcutStatus()
  return lastHotkeyStatus
}

/** 设置页开始/结束录制快捷键；用计数兼容两个录制框同时存在的情况 */
export function setStealthRecording(recording: boolean): void {
  shortcutSuspendCount = Math.max(0, shortcutSuspendCount + (recording ? 1 : -1))
  if (shortcutSuspendCount > 0) {
    unregisterHotkeys()
  } else {
    refreshStealthShortcuts()
  }
}

export function enterStealth(nextMode: StealthMode): StealthRuntimeState {
  if (!isUsable(win)) return getStealthState()
  const settings = stealthSettings()
  if (!settings.enabled) return getStealthState()

  if (!active) {
    snapshot = captureSnapshot(win)
    active = true
  }
  mode = nextMode

  // 先由主进程静音，避免渲染层来不及暂停时漏出声音
  try {
    win.webContents.setAudioMuted(true)
  } catch {
    /* ignore */
  }

  const meta = STEALTH_TEMPLATE_MAP[settings.template]
  const payload: StealthEnterPayload = { mode: nextMode, template: settings.template }

  // 全屏视频会盖住 React 伪装层，必须先退出全屏
  if (win.isFullScreen()) {
    try {
      win.setFullScreen(false)
    } catch {
      /* ignore */
    }
  }

  try {
    win.setTitle(meta.windowTitle)
  } catch {
    /* ignore */
  }
  try {
    win.setIcon(iconFor(settings.template))
  } catch {
    /* ignore */
  }
  try {
    if (settings.hideFromTaskbar) win.setSkipTaskbar(true)
  } catch {
    /* ignore */
  }
  try {
    if (settings.contentProtection) win.setContentProtection(true)
  } catch {
    /* ignore */
  }

  // 通知渲染层：暂停播放、保存进度、显示伪装壳
  try {
    win.webContents.send(IPC.stealthEntered, payload)
  } catch {
    /* ignore */
  }

  if (nextMode === 'hide') {
    ensureTray(settings.template, settings.trayFallback)
    try {
      win.hide()
    } catch {
      /* ignore */
    }
  } else {
    // 最小化/隐藏状态下恢复窗口时，给渲染层几十毫秒把伪装壳挂上
    if (win.isMinimized() || !win.isVisible()) {
      const target = win
      setTimeout(() => {
        if (!isUsable(target) || !active || mode !== 'disguise') return
        try {
          if (target.isMinimized()) target.restore()
          target.show()
          target.focus()
        } catch {
          /* ignore */
        }
      }, 70)
    }
  }

  return getStealthState()
}

export function exitStealth(): StealthRuntimeState {
  if (!isUsable(win) || !active) return getStealthState()

  const previousMode = mode
  const saved = snapshot
  active = false
  mode = null
  snapshot = null

  try {
    win.setContentProtection(false)
  } catch {
    /* ignore */
  }
  try {
    win.setSkipTaskbar(false)
  } catch {
    /* ignore */
  }
  try {
    win.setTitle(saved?.title || 'LibreTV Desktop')
  } catch {
    /* ignore */
  }
  try {
    win.setIcon(iconFor(null))
  } catch {
    /* ignore */
  }

  if (saved) {
    // 紧急隐藏期间用户无法操作窗口，可以安全恢复原位置；伪装期间允许用户拖动，不强行还原
    if (previousMode === 'hide') {
      try {
        if (saved.maximized) win.maximize()
        else win.setBounds(saved.bounds)
      } catch {
        /* ignore */
      }
    }
    if (saved.fullscreen) {
      try {
        win.setFullScreen(true)
      } catch {
        /* ignore */
      }
    }
  }

  blurMuted = false
  safetyMuted = false
  if (saved && !saved.wasMuted) {
    try {
      win.webContents.setAudioMuted(false)
    } catch {
      /* ignore */
    }
  }

  // 先让渲染层撤掉伪装壳，再显示窗口
  try {
    win.webContents.send(IPC.stealthExited)
  } catch {
    /* ignore */
  }
  try {
    if (!win.isVisible()) win.show()
    win.focus()
  } catch {
    /* ignore */
  }

  destroyTray()
  return getStealthState()
}

export function disposeStealth(): void {
  unregisterHotkeys()
  destroyTray()
}

function handleHotkey(kind: StealthMode): void {
  if (kind === 'hide') {
    if (active && mode === 'hide') {
      exitStealth()
      return
    }
    // 已经处于伪装时，紧急键直接切到隐藏（而不是退出暴露内容）
    enterStealth('hide')
    return
  }

  if (active) exitStealth()
  else enterStealth('disguise')
}

function captureSnapshot(target: BrowserWindow): WindowSnapshot {
  return {
    bounds: target.getBounds(),
    maximized: target.isMaximized(),
    fullscreen: target.isFullScreen(),
    title: target.getTitle(),
    // 失焦静音/锁屏静音都是临时状态，不应在退出伪装时被当成用户主动静音
    wasMuted: target.webContents.isAudioMuted() && !blurMuted && !safetyMuted
  }
}

function installWindowListeners(target: BrowserWindow): void {
  target.on('blur', () => {
    if (active) return
    if (!stealthSettings().enabled || !stealthSettings().muteOnBlur) return
    try {
      if (!target.webContents.isAudioMuted()) {
        blurMuted = true
        target.webContents.setAudioMuted(true)
      }
    } catch {
      /* ignore */
    }
  })

  target.on('focus', () => {
    if (active || !blurMuted) return
    blurMuted = false
    try {
      target.webContents.setAudioMuted(safetyMuted)
    } catch {
      /* ignore */
    }
  })

  // 伪装期间屏蔽常见的“露出真身”快捷键
  target.webContents.on('before-input-event', (event, input) => {
    if (!active || input.type !== 'keyDown') return
    const key = input.key.toLowerCase()
    const ctrl = input.control || input.meta
    if (
      key === 'f11' ||
      key === 'f12' ||
      (ctrl && input.shift && key === 'i') ||
      (ctrl && key === 'r')
    ) {
      event.preventDefault()
    }
  })
}

function pauseForSafety(): void {
  if (!isUsable(win) || active) return
  try {
    win.webContents.send(IPC.stealthAutoPause)
    if (!win.webContents.isAudioMuted()) {
      safetyMuted = true
      win.webContents.setAudioMuted(true)
    }
  } catch {
    /* ignore */
  }
}

function resumeAfterSafety(): void {
  if (!isUsable(win) || active) return
  if (!safetyMuted) return
  safetyMuted = false
  try {
    win.webContents.setAudioMuted(false)
  } catch {
    /* ignore */
  }
}

function unregisterHotkeys(): void {
  for (const accelerator of registered) {
    try {
      globalShortcut.unregister(accelerator)
    } catch {
      /* ignore */
    }
  }
  registered = []
}

function broadcastShortcutStatus(): void {
  if (!isUsable(win)) return
  try {
    win.webContents.send(IPC.stealthShortcutStatus, lastHotkeyStatus)
  } catch {
    /* ignore */
  }
}

function iconFor(template: StealthTemplate | null) {
  const key = template ?? 'default'
  return nativeImage.createFromDataURL(STEALTH_ICONS[key] ?? STEALTH_ICONS.default)
}

function ensureTray(template: StealthTemplate, enabled: boolean): void {
  if (!enabled || tray) return
  try {
    tray = new Tray(iconFor(template))
    // 托盘提示保持中性，避免在任务栏角落暴露用途
    tray.setToolTip('工作文档')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主界面', click: () => exitStealth() },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() }
      ])
    )
    tray.on('double-click', () => exitStealth())
  } catch {
    tray = null
  }
}

function destroyTray(): void {
  if (!tray) return
  try {
    tray.destroy()
  } catch {
    /* ignore */
  }
  tray = null
}
