import { describe, expect, it } from 'vitest'
import { normalizeResolvedPlay } from './platform'

describe('playback result handoff', () => {
  it('keeps desktop URL responses and header fallbacks', () => {
    expect(normalizeResolvedPlay('http://127.0.0.1:3000/proxy', {
      referer: 'https://source.test/', userAgent: 'LibreTV'
    })).toEqual({
      url: 'http://127.0.0.1:3000/proxy', referer: 'https://source.test/', userAgent: 'LibreTV'
    })
  })

  it('carries native kind and opaque ticket without copying origin claims', () => {
    const result = normalizeResolvedPlay({
      url: 'http://192.168.1.20/media', kind: 'hls', playTicket: 'native-ticket',
      localNetworkOrigin: 'http://192.168.1.20', allowLocalNetwork: true
    })
    expect(result).toEqual({
      url: 'http://192.168.1.20/media', referer: undefined, userAgent: undefined,
      kind: 'hls', playTicket: 'native-ticket'
    })
    expect(result).not.toHaveProperty('localNetworkOrigin')
    expect(result).not.toHaveProperty('allowLocalNetwork')
  })

  it('rejects malformed native fields and keeps valid fallback headers', () => {
    const fallback = { referer: 'https://source.test/', userAgent: 'LibreTV' }
    expect(normalizeResolvedPlay({
      url: 42, referer: null, userAgent: {}, kind: 'script', playTicket: 'a'.repeat(129)
    }, fallback)).toEqual({
      url: '', ...fallback, kind: undefined, playTicket: undefined
    })
    expect(normalizeResolvedPlay(null, fallback)).toEqual({ url: '', ...fallback })
    expect(normalizeResolvedPlay({ url: 'https://media.test/file', kind: 'flv', playTicket: 42 })).toMatchObject({
      url: 'https://media.test/file', kind: 'flv', playTicket: undefined
    })
  })
})
