import type { MusicBridgeRequest, MusicBridgeTextResponse } from '@shared/musicBridge'
import type { MusicQuality, MusicTrack, OnlineProvider } from '../types'

/** 所有音源请求统一抽象，单元测试可注入 fake requester，生产环境走原生桥或 fetch。 */
export type SourceRequester = (req: MusicBridgeRequest) => Promise<MusicBridgeTextResponse>

export interface ProviderDeps {
  requester?: SourceRequester
}

export interface MusicSourceDescriptor {
  key: OnlineProvider
  name: string
  short: string
  accent: string
  defaultEnabled: boolean
  supportsLossless: boolean
  canDownload: boolean // 源整体是否允许下载（audius 逐首看 track.downloadable）
  note: string
  homepage: string
}

export interface ResolvedAudio {
  url: string
  ext: string
  quality: MusicQuality
  bitrate?: number
  size?: number
  duration?: number
  cover?: string
  title?: string
  /** 播放/下载/probe CDN 所需的安全请求头（Referer 等，绝不含 Cookie/Authorization） */
  headers?: Record<string, string>
}

export interface MusicSourceAdapter {
  descriptor: MusicSourceDescriptor
  search(keyword: string, options?: { signal?: AbortSignal; limit?: number }): Promise<MusicTrack[]>
  resolve(track: MusicTrack, options?: { signal?: AbortSignal; preferLossless?: boolean }): Promise<ResolvedAudio>
  lyrics?(track: MusicTrack, options?: { signal?: AbortSignal }): Promise<string>
}

export interface SearchOptions {
  signal?: AbortSignal
  limit?: number
}

export interface ResolveOptions {
  signal?: AbortSignal
  preferLossless?: boolean
}

export interface LyricOptions {
  signal?: AbortSignal
}
