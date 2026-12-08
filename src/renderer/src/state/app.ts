import { create } from 'zustand'
import type { AppSettings, FavoriteItem, HistoryItem } from '@shared/types'

export type ToastKind = 'info' | 'error' | 'success'

export interface ToastItem {
  id: number
  text: string
  kind: ToastKind
}

interface AppState {
  settings: AppSettings | null
  favorites: FavoriteItem[]
  history: HistoryItem[]
  toasts: ToastItem[]
  loadSettings: () => Promise<void>
  loadFavorites: () => Promise<void>
  loadHistory: () => Promise<void>
  upsertHistory: (item: Omit<HistoryItem, 'updatedAt'>) => Promise<void>
  removeHistory: (key: string) => Promise<void>
  clearHistory: () => Promise<void>
  toggleFavorite: (payload: {
    key: string
    title: string
    pic?: string
    sourceId: string
    sourceName: string
    vodId: string
  }) => Promise<boolean>
  toastShow: (text: string, kind?: ToastKind) => void
  toastDismiss: (id: number) => void
  toastHide: () => void
}

let toastSeq = 0
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()

export const useAppStore = create<AppState>((set) => ({
  settings: null,
  favorites: [],
  history: [],
  toasts: [],

  loadSettings: async () => {
    const settings = (await window.libretv.settings.get()) as AppSettings
    set({
      settings: {
        ...settings,
        videoCacheContinuous: typeof settings.videoCacheContinuous === 'boolean' ? settings.videoCacheContinuous : true,
        videoCacheMaxMb: Number.isSafeInteger(settings.videoCacheMaxMb) && settings.videoCacheMaxMb >= 256 && settings.videoCacheMaxMb <= 16384
          ? settings.videoCacheMaxMb : 4096
      }
    })
  },

  loadFavorites: async () => {
    const favorites = (await window.libretv.favorites.list()) as FavoriteItem[]
    set({ favorites })
  },

  loadHistory: async () => {
    const history = (await window.libretv.history.list()) as HistoryItem[]
    set({ history })
  },

  upsertHistory: async (item) => {
    const history = (await window.libretv.history.upsert(item)) as HistoryItem
    set((s) => ({ history: [history, ...s.history.filter((h) => h.key !== item.key)].slice(0, 200) }))
  },

  removeHistory: async (key) => {
    await window.libretv.history.remove(key)
    set((s) => ({ history: s.history.filter((h) => h.key !== key) }))
  },

  clearHistory: async () => {
    await window.libretv.history.clear()
    set({ history: [] })
  },

  toggleFavorite: async (payload) => {
    const added = (await window.libretv.favorites.toggle(payload)) as boolean
    set((s) => ({
      favorites: added
        ? [{ ...payload, addedAt: Date.now() }, ...s.favorites]
        : s.favorites.filter((f) => f.key !== payload.key)
    }))
    return added
  },

  toastShow: (text, kind = 'info') => {
    const id = ++toastSeq
    set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, kind }] }))
    const timer = setTimeout(
      () => {
        toastTimers.delete(id)
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
      },
      kind === 'error' ? 5000 : 2500
    )
    toastTimers.set(id, timer)
  },

  toastDismiss: (id) => {
    const timer = toastTimers.get(id)
    if (timer) clearTimeout(timer)
    toastTimers.delete(id)
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },

  toastHide: () => {
    for (const timer of toastTimers.values()) clearTimeout(timer)
    toastTimers.clear()
    set({ toasts: [] })
  }
}))
