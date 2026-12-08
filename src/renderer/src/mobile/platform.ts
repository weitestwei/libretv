/**
 * 平台判定：桌面（Electron）与安卓（WebView + NativeBridge）共用同一套页面代码。
 * 构建时通过 define 注入 __PLATFORM__（electron.vite.config.ts / vite.android.config.ts）。
 */

import type { PlayKind } from '@shared/types'

declare const __PLATFORM__: 'android' | 'desktop' | undefined

export const isAndroid: boolean = typeof __PLATFORM__ !== 'undefined' && __PLATFORM__ === 'android'

export interface ResolvedPlay {
  /** 可直接交给播放器的 URL */
  url: string
  /** 播放器应携带的请求头（安卓原生播放器使用） */
  referer?: string
  userAgent?: string
  /** Only Android native playback metadata; never an authorization claim. */
  kind?: PlayKind
  /** Opaque, one-use native provenance for an explicitly authorized source. */
  playTicket?: string
}

/** 从 resolvePlay 返回值中取统一形状（桌面是字符串，安卓是对象） */
export function normalizeResolvedPlay(value: unknown, fallback?: { referer?: string; userAgent?: string }): ResolvedPlay {
  if (typeof value === 'string') return { url: value, ...fallback }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return {
      url: typeof obj.url === 'string' ? obj.url : '',
      referer: typeof obj.referer === 'string' ? obj.referer : fallback?.referer,
      userAgent: typeof obj.userAgent === 'string' ? obj.userAgent : fallback?.userAgent,
      kind: obj.kind === 'hls' || obj.kind === 'flv' || obj.kind === 'other' ? obj.kind : undefined,
      playTicket: typeof obj.playTicket === 'string' && obj.playTicket.length <= 128
        ? obj.playTicket : undefined
    }
  }
  return { url: '', ...fallback }
}
