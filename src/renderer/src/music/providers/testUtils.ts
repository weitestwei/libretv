import { vi } from 'vitest'
import type { MusicBridgeRequest, MusicBridgeTextResponse } from '@shared/musicBridge'
import type { MusicTrack } from '../types'
import type { SourceRequester } from './types'

export function textResponse(text: string, status = 200): MusicBridgeTextResponse {
  return { text, status, contentType: 'text/plain;charset=utf-8' }
}

export function jsonResponse(data: unknown, status = 200): MusicBridgeTextResponse {
  return { text: typeof data === 'string' ? data : JSON.stringify(data), status, contentType: 'application/json' }
}

export type FakeHandler = (
  req: MusicBridgeRequest
) => MusicBridgeTextResponse | string | Promise<MusicBridgeTextResponse | string>

export function createRecordingRequester(handler: FakeHandler): {
  requester: SourceRequester
  calls: MusicBridgeRequest[]
} {
  const calls: MusicBridgeRequest[] = []
  const requester: SourceRequester = async (req) => {
    calls.push(req)
    const result = await handler(req)
    return typeof result === 'string' ? textResponse(result) : result
  }
  return { requester, calls }
}

export function makeTrack(partial: Partial<MusicTrack> & { id: string }): MusicTrack {
  return {
    title: partial.title ?? partial.id,
    artist: partial.artist ?? '测试歌手',
    duration: partial.duration ?? 200,
    source: 'online',
    addedAt: 1_700_000_000_000,
    ...partial
  }
}

/** 禁网保险：任何未显式 mock 的 fetch 调用立即抛错，保证测试绝不真实联网。 */
export function installOfflineFetchGuard(): ReturnType<typeof vi.fn> {
  const spy = vi.fn(async () => {
    throw new Error('测试环境禁止真实联网 fetch')
  })
  vi.stubGlobal('fetch', spy)
  return spy
}
