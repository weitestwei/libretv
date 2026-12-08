import { create } from 'zustand'
import type { UpdateStatus } from '@shared/updates'
import { useAppStore } from './app'

interface UpdateState {
  status: UpdateStatus | null
  busy: boolean
  error: string | null
  refresh: () => Promise<UpdateStatus | undefined>
  check: () => Promise<void>
  download: () => Promise<void>
  cancel: () => Promise<void>
  install: () => Promise<void>
}

type UpdateAction = 'check' | 'download' | 'cancel' | 'install'

export const useUpdateStore = create<UpdateState>((set, get) => {
  let revision = 0
  const perform = async (action: UpdateAction): Promise<void> => {
    if (get().busy) return
    const request = ++revision
    set({ busy: true, error: null, ...(action === 'check' && get().status ? { status: { ...get().status!, phase: 'checking' } } : {}) })
    try {
      const status = await window.libretv.updates[action]()
      if (request === revision) set({ status, error: null })
    } catch (error) {
      if (request !== revision) return
      const message = error instanceof Error ? error.message : String(error)
      set({ error: message, ...(get().status ? { status: { ...get().status!, phase: 'error' } } : {}) })
    } finally {
      if (request === revision) set({ busy: false })
    }
  }
  return {
    status: null,
    busy: false,
    error: null,
    refresh: async () => {
      if (get().busy) return
      const request = ++revision
      try {
        const status = await window.libretv.updates.status()
        if (request !== revision || get().busy) return
        set({ status, error: null })
        return status
      } catch (error) {
        if (request === revision && !get().busy) {
          set({ error: error instanceof Error ? error.message : String(error) })
        }
      }
    },
    check: () => perform('check'),
    download: () => perform('download'),
    cancel: () => perform('cancel'),
    install: () => perform('install')
  }
})

let startupCheck: Promise<void> | undefined

/** 首屏完成后检查一次；原生服务未配置时不会发起网络请求。 */
export function checkForUpdatesOnStartup(): Promise<void> {
  startupCheck ??= (async () => {
    if (!window.libretv.updates) return
    try {
      const initial = await useUpdateStore.getState().refresh()
      if (!initial || (initial.phase !== 'idle' && initial.phase !== 'up-to-date')) return
      await useUpdateStore.getState().check()
      const status = useUpdateStore.getState().status
      if (status?.phase === 'available' && status.release) {
        const action = status.installAction === 'reveal' ? '下载并打开文件位置，手动更新' : '下载安装'
        useAppStore.getState().toastShow(`发现新版本 v${status.release.version}，可在设置 → 在线更新中${action}`)
      }
    } catch { /* 手动检查时显示网络错误，启动检查不打断观看。 */ }
  })()
  return startupCheck
}
