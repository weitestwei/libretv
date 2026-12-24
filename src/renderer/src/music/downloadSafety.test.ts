import { describe, expect, it } from 'vitest'
import { validateDownloadHeader } from './downloadSafety'

function flacHeader(size = 1024 * 1024): Uint8Array {
  const out = new Uint8Array(size)
  out.set([0x66, 0x4c, 0x61, 0x43], 0)
  return out
}

describe('validateDownloadHeader', () => {
  it('拦截 HTML / JSON 错误页与过小文件', () => {
    const html = new TextEncoder().encode('<html><body>403 Forbidden</body></html>'.repeat(2000))
    expect(() => validateDownloadHeader(html, 'text/html; charset=utf-8')).toThrow('错误页')
    expect(() => validateDownloadHeader(new Uint8Array(4096), 'audio/flac')).toThrow('文件太小')
  })

  it('魔数优先：Content-Type 错标 text/html 的真 FLAC 依然放行', () => {
    const bytes = flacHeader()
    expect(validateDownloadHeader(bytes, 'text/html').ext).toBe('flac')
  })

  it('识别 ID3 MP3 容器', () => {
    const bytes = new Uint8Array(64 * 1024)
    bytes.set([0x49, 0x44, 0x33, 0x04], 0)
    expect(validateDownloadHeader(bytes, 'application/octet-stream').ext).toBe('mp3')
  })
})
