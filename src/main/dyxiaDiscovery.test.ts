import { createCipheriv } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { decodeRouteRecord, discoverDyxiaRoutes } from './dyxiaDiscovery'
import { DYXIA_HTTP_BOOTSTRAPS, DYXIA_TXT_DOMAINS, parseDiscoveredRoute, parseTxtData } from '@shared/dyxia'

// Generated independently with Python cryptography, not by the implementation under test.
const FIXTURE = 'Vc08wSdeoZtMg1wZkohJ+uCAzPjb7za1SUsjKgU7TGe5Iiu/jSfQfOFi6mHlLTNfh5zglCmp6EjNygTPmKmF4Q=='
const ROUTE = { id: 'fixture-1', name: '测试线路', logic: 'https://logic.example.com', cache: 'https://cache.example.com' }
function encode(plain: string): string {
  const cipher = createCipheriv('aes-256-cbc', Buffer.from('6630633962623732396339333961333530623565353630343966643536326663', 'hex'), Buffer.from('64393662323132333338656337373563', 'hex'))
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString('base64')
}
function fakeTransport() {
  return {
    txt: vi.fn(async (_domain: string) => [[FIXTURE]]),
    json: vi.fn(async (_url: string) => ({ Status: 0, Answer: [{ type: 16, data: `"${FIXTURE}"` }] }))
  }
}

describe('dyxia discovery record contract', () => {
  it('decodes an independently generated AES-CBC/PKCS7 UTF-8 fixture', () => {
    expect(decodeRouteRecord(FIXTURE)).toEqual(ROUTE)
    expect(decodeRouteRecord(FIXTURE.slice(0, 40) + '\n' + FIXTURE.slice(40))).toEqual(ROUTE)
  })

  it('rejects malformed base64, oversized payloads, and invalid cipher blocks', () => {
    for (const token of ['', '%%%=', 'A'.repeat(4097), 'AQ==', FIXTURE.slice(0, -4)]) {
      expect(() => decodeRouteRecord(token)).toThrow()
    }
  })

  it('requires four fields and origin-only public HTTPS hosts', () => {
    for (const text of [
      '1,name,logic.example.com', '1,name,logic.example.com,cache.example.com,extra',
      '1,name,localhost,cache.example.com', '1,name,127.0.0.1,cache.example.com',
      '1,name,192.168.1.20,cache.example.com', '1,name,0x7f000001,cache.example.com',
      '1,name,https://user:pass@logic.example.com,cache.example.com',
      '1,name,logic.example.com/path,cache.example.com', '1,name,http://logic.example.com,cache.example.com',
      '1,name,logic.example.com:0,cache.example.com', '1,name,https://logic.example.com?q=1,cache.example.com',
      '1,name,logic.example.com\\@10.0.0.1,cache.example.com', '1,name\n,logic.example.com,cache.example.com'
    ]) expect(() => parseDiscoveredRoute(text)).toThrow()
    expect(parseDiscoveredRoute('4,备用,43.248.103.33:51010,43.248.103.33:51020')).toMatchObject({ logic: 'https://43.248.103.33:51010' })
  })

  it('parses quoted TXT character strings without accepting trailing garbage', () => {
    expect(parseTxtData('"abc" "def"')).toEqual(['abc', 'def'])
    expect(parseTxtData('abc def')).toEqual(['abc', 'def'])
    expect(() => parseTxtData('"abc" garbage')).toThrow()
    expect(() => parseTxtData('"unterminated')).toThrow()
  })
})

describe('bounded bootstrap discovery', () => {
  it('deduplicates the five bootstrap answers and never requests discovered business hosts', async () => {
    const io = fakeTransport()
    const result = await discoverDyxiaRoutes({}, io)
    expect(result.routes).toEqual([ROUTE])
    expect(result.errors).toEqual([])
    expect(io.txt.mock.calls.map(([domain]) => domain)).toEqual([...DYXIA_TXT_DOMAINS])
    expect(io.json.mock.calls.map(([url]) => url)).toEqual([...DYXIA_HTTP_BOOTSTRAPS])
  })

  it('returns good routes with bounded diagnostics for a failed bootstrap and bad record', async () => {
    const io = fakeTransport()
    io.txt.mockRejectedValueOnce(new Error('certificate dump must not be exposed'))
    io.txt.mockResolvedValueOnce([['not ciphertext']])
    const result = await discoverDyxiaRoutes({}, io)
    expect(result.routes).toEqual([ROUTE])
    expect(result.errors).toHaveLength(2)
    expect(JSON.stringify(result.errors)).not.toContain('certificate dump')
  })

  it('reassembles a split TXT only when its fragments are not valid independent records', async () => {
    const io = fakeTransport()
    io.txt.mockResolvedValue([[FIXTURE.slice(0, 30), FIXTURE.slice(30)]])
    const result = await discoverDyxiaRoutes({}, io)
    expect(result.routes).toEqual([ROUTE])
    expect(result.errors).toEqual([])
  })

  it('decodes space-separated records and still accepts wrapped ciphertext', async () => {
    const io = fakeTransport()
    const second = encode('fixture-2,备用,second.example.com,cache.example.com')
    io.txt.mockResolvedValue([[`${FIXTURE} ${second}`]])
    io.json.mockResolvedValue({ Status: 0, Answer: [{ type: 16, data: `"${FIXTURE.slice(0, 40)} ${FIXTURE.slice(40)}"` }] })
    const result = await discoverDyxiaRoutes({}, io)
    expect(result.routes.map((route) => route.id)).toEqual(['fixture-1', 'fixture-2'])
    expect(result.errors).toEqual([])
  })

  it('finishes at its deadline even if a transport does not cooperate', async () => {
    const io = fakeTransport()
    io.txt.mockImplementation(() => new Promise(() => undefined))
    io.json.mockImplementation(() => new Promise(() => undefined))
    const result = await discoverDyxiaRoutes({ timeoutMs: 25 }, io)
    expect(result.routes).toEqual([])
    expect(result.errors).toHaveLength(5)
    expect(result.errors.every((error) => error.error === '引导请求超时')).toBe(true)
  })

  it('rejects oversized TXT answers without discarding other bootstrap results', async () => {
    const io = fakeTransport()
    io.txt.mockResolvedValue([['A'.repeat(256 * 1024 + 1)]])
    const result = await discoverDyxiaRoutes({}, io)
    expect(result.routes).toEqual([ROUTE])
    expect(result.errors).toHaveLength(3)
  })

  it('rejects contradictory definitions for the same route ID', async () => {
    const io = fakeTransport()
    io.txt.mockResolvedValueOnce([[encode('fixture-1,冲突,other.example.com,cache.example.com')]])
    await expect(discoverDyxiaRoutes({}, io)).rejects.toThrow(/冲突线路/)
  })

  it('cancels without returning or adopting partial results', async () => {
    const controller = new AbortController()
    const io = fakeTransport()
    io.txt.mockImplementation(() => new Promise(() => undefined))
    const pending = discoverDyxiaRoutes({ signal: controller.signal }, io)
    controller.abort(new Error('retired source'))
    await expect(pending).rejects.toThrow('retired source')
  })

  it('limits TXT counts and ignores non-TXT DoH answers', async () => {
    const io = fakeTransport()
    io.txt.mockResolvedValue(Array.from({ length: 257 }, () => [FIXTURE]))
    io.json.mockResolvedValue({ Status: 0, Answer: [{ type: 1, data: '8.8.8.8' }] })
    const result = await discoverDyxiaRoutes({}, io)
    expect(result.routes).toEqual([])
    expect(result.errors).toHaveLength(5)
  })
})
