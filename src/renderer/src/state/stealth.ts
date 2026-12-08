import { create } from 'zustand'
import { STEALTH_TEMPLATE_MAP } from '@shared/stealth'
import type {
  StealthEnterPayload,
  StealthHotkeyStatus,
  StealthMode,
  StealthRuntimeState,
  StealthTemplate
} from '@shared/types'
import { getPlayerControls, type PlayerSnapshot } from '../lib/playerBus'
import { useAppStore } from './app'

interface StealthSnapshot {
  player: PlayerSnapshot | null
  wasFullscreen: boolean
}

interface StealthStore {
  initialized: boolean
  active: boolean
  mode: StealthMode | null
  template: StealthTemplate
  previewTemplate: StealthTemplate | null
  hotkeyStatus: StealthHotkeyStatus
  snapshot: StealthSnapshot | null
  init: () => Promise<void>
  refresh: () => Promise<void>
  enter: () => Promise<void>
  hide: () => Promise<void>
  exit: () => Promise<void>
  preview: (template?: StealthTemplate | null) => void
  handleEntered: (payload: StealthEnterPayload) => void
  handleExited: () => void
  pauseForSafety: () => void
}

export const useStealthStore = create<StealthStore>((set, get) => ({
  initialized: false,
  active: false,
  mode: null,
  template: 'excel',
  previewTemplate: null,
  hotkeyStatus: { normal: false, panic: false },
  snapshot: null,

  init: async () => {
    if (get().initialized) return
    set({ initialized: true })

    window.libretv.stealth.onEntered((payload) => get().handleEntered(payload))
    window.libretv.stealth.onExited(() => get().handleExited())
    window.libretv.stealth.onAutoPause(() => get().pauseForSafety())
    window.libretv.stealth.onShortcutStatus((status) => set({ hotkeyStatus: status }))

    await get().refresh()
  },

  refresh: async () => {
    try {
      const state = (await window.libretv.stealth.get()) as StealthRuntimeState
      set({
        active: state.active,
        mode: state.mode,
        template: state.template,
        hotkeyStatus: state.hotkeyStatus
      })
      if (state.active) document.documentElement.dataset.stealth = 'active'
      else delete document.documentElement.dataset.stealth
    } catch {
      /* 安卓/旧版主进程没有该接口时静默降级 */
    }
  },

  enter: async () => {
    await window.libretv.stealth.enter()
  },

  hide: async () => {
    await window.libretv.stealth.hide()
  },

  exit: async () => {
    await window.libretv.stealth.exit()
  },

  preview: (template) => {
    set({ previewTemplate: template === undefined ? get().template : template })
  },

  handleEntered: (payload) => {
    // 伪装中再按紧急隐身键会再次收到 entered；此时不能重复暂停，
    // 否则会把 wasPlaying=true 的现场覆盖成 false，退出后无法自动续播
    if (get().active) {
      set({ mode: payload.mode, template: payload.template })
      return
    }

    // 把焦点从被遮住的页面移走，避免回车/空格误触底层按钮
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()

    const controls = getPlayerControls()
    const player = controls?.pauseAndSnapshot() ?? null
    controls?.setVideoVisible(false)

    const wasFullscreen = Boolean(document.fullscreenElement)
    document.documentElement.style.setProperty(
      '--stealth-cover',
      STEALTH_TEMPLATE_MAP[payload.template].cover
    )
    // 先同步盖上纯色遮罩，避免 React 渲染前闪出播放画面
    document.documentElement.dataset.stealth = 'pending'

    const apply = (): void => {
      set({
        active: true,
        mode: payload.mode,
        template: payload.template,
        previewTemplate: null,
        snapshot: { player, wasFullscreen }
      })
    }

    // 全屏元素只渲染它自己，伪装层会被挡住，必须先退出全屏
    if (wasFullscreen) {
      void document
        .exitFullscreen()
        .catch(() => undefined)
        .finally(apply)
    } else {
      apply()
    }
  },

  handleExited: () => {
    const { snapshot } = get()
    const controls = getPlayerControls()
    const settings = useAppStore.getState().settings

    if (controls) {
      controls.setVideoVisible(true)
      if (settings?.stealth?.resumeOnExit !== false) controls.resume(snapshot?.player ?? null)
      if (snapshot?.wasFullscreen) controls.restoreFullscreen()
    }

    delete document.documentElement.dataset.stealth
    document.documentElement.style.removeProperty('--stealth-cover')
    set({ active: false, mode: null, snapshot: null })
  },

  pauseForSafety: () => {
    getPlayerControls()?.pause()
  }
}))
