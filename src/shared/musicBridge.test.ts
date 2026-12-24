import { describe, expect, it } from 'vitest'
import {
  sanitizeMusicBridgeHeaders,
  sanitizeMusicBridgeRequest
} from './musicBridge'

describe('sanitizeMusicBridgeHeaders', () => {
  it('只放行白名单请求头并规范化大小写', () => {
    expect(sanitizeMusicBridgeHeaders({ referer: 'https://y.qq.com/', 'user-agent': 'okhttp/3.10.0' })).toEqual({
      Referer: 'https://y.qq.com/',
      'User-Agent': 'okhttp/3.10.0'
    })
  })

  it('拒绝 Cookie、Authorization 等凭据头与 CRLF 注入', () => {
    expect(() => sanitizeMusicBridgeHeaders({ Cookie: 'a=1' })).toThrow()
    expect(() => sanitizeMusicBridgeHeaders({ Authorization: 'Bearer x' })).toThrow()
    expect(() => sanitizeMusicBridgeHeaders({ Referer: 'https://a.com/\r\nX-Evil: 1' })).toThrow()
  })
})

describe('sanitizeMusicBridgeRequest', () => {
  it('规范化表单并限制超时与字节预算', () => {
    const out = sanitizeMusicBridgeRequest({
      url: 'https://music.163.com/api/cloudsearch/pc',
      method: 'POST',
      timeoutMs: 999999,
      maxBytes: 999 * 1024 * 1024,
      form: { s: 'hello', type: 1, empty: undefined }
    })
    expect(out.method).toBe('POST')
    expect(out.timeoutMs).toBe(30000)
    expect(out.maxBytes).toBe(16 * 1024 * 1024)
    expect(out.form).toEqual({ s: 'hello', type: '1' })
  })

  it('GET 请求忽略 form，拒绝内嵌凭据与非 http(s) 协议', () => {
    expect(sanitizeMusicBridgeRequest({ url: 'https://ccmixter.org/api/query', form: { a: 'b' } }).form).toBeUndefined()
    expect(() => sanitizeMusicBridgeRequest({ url: 'https://user:pass@example.com/a' })).toThrow()
    expect(() => sanitizeMusicBridgeRequest({ url: 'file:///C:/Windows/win.ini' })).toThrow()
  })
})
