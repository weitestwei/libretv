import http from 'node:http'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { lookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import {
  BodyLimitError, BodyTimeoutError, NetworkPolicyError, clearDnsCacheForTests, fetchWithTimeout,
  readBoundedBytes, readBoundedJson, readBoundedText, requestPinned,
  responseLocalNetworkOrigin, sourceLocalNetworkOrigin
} from './http'
import { cmsDetail } from './cms'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))

const mockedLookup = vi.mocked(lookup)
let responses: Readable[] = []
let requests: http.RequestOptions[] = []
let requestSpy: MockInstance<typeof http.request>
let requestObjects: EventEmitter[] = []

function fakeResponse(
  chunks: Array<string | Buffer> = [],
  statusCode = 200,
  headers: http.IncomingHttpHeaders = {},
  end = true
): http.IncomingMessage {
  const response = new Readable({ read() {} }) as unknown as http.IncomingMessage
  response.statusCode = statusCode
  response.headers = headers
  for (const chunk of chunks) response.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  if (end) response.push(null)
  response.on('error', () => undefined)
  responses.push(response)
  return response
}

function setupTransport(items: http.IncomingMessage[]): void {
  requestSpy.mockImplementation(((options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    requests.push(options)
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: (error?: Error) => void }
    requestObjects.push(request)
    request.destroy = (error) => { queueMicrotask(() => request.emit('error', error ?? new Error('closed'))) }
    request.end = () => {
      const response = items.shift()
      if (!response) throw new Error('unexpected request')
      queueMicrotask(() => callback(response))
    }
    return request
  }) as typeof http.request)
}

beforeEach(() => {
  requests = []
  responses = []
  requestObjects = []
  clearDnsCacheForTests()
  mockedLookup.mockReset()
  mockedLookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }] as never)
  requestSpy = vi.spyOn(http, 'request')
})

afterEach(() => {
  for (const response of responses) response.destroy()
  requestSpy.mockRestore()
})

describe('bounded body readers', () => {
  it('text/JSON/bytes 按实际字节读取，UTF-8 可跨 chunk', async () => {
    const bytes = Buffer.from('测试')
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 2))
        controller.enqueue(bytes.subarray(2))
        controller.close()
      }
    }))
    expect(await readBoundedText(response, { maxBytes: 6 })).toBe('测试')
    expect(await readBoundedJson(new Response('{"ok":true}'))).toEqual({ ok: true })
    expect(await readBoundedBytes(new Response(bytes), { maxBytes: 6 })).toEqual(new Uint8Array(bytes))
  })

  it('慢 body 空闲超时会取消底层流', async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array([1])) },
      cancel
    }))
    await expect(readBoundedBytes(response, { idleTimeoutMs: 25, totalTimeoutMs: 500 })).rejects.toBeInstanceOf(BodyTimeoutError)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('持续有字节的慢 body 仍被 total timeout 截止', async () => {
    let timer: ReturnType<typeof setInterval>
    const cancel = vi.fn(() => clearInterval(timer))
    const response = new Response(new ReadableStream({
      start(controller) { timer = setInterval(() => controller.enqueue(new Uint8Array([1])), 5) },
      cancel
    }))
    await expect(readBoundedBytes(response, { idleTimeoutMs: 80, totalTimeoutMs: 35 })).rejects.toThrow(/总时限/)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('chunked 超大 body 在超限 chunk 立即取消并抛错', async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(4))
        controller.enqueue(new Uint8Array(5))
      },
      cancel
    }))
    await expect(readBoundedBytes(response, { maxBytes: 8 })).rejects.toBeInstanceOf(BodyLimitError)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('Content-Length 提前拒绝，不能因声明较小绕过实际字节限制', async () => {
    const cancel = vi.fn()
    const oversized = new Response(new ReadableStream({ cancel }), { headers: { 'Content-Length': '100' } })
    await expect(readBoundedBytes(oversized, { maxBytes: 8 })).rejects.toBeInstanceOf(BodyLimitError)
    expect(cancel).toHaveBeenCalledOnce()
    await expect(readBoundedBytes(new Response('123456789', { headers: { 'Content-Length': '1' } }), { maxBytes: 8 })).rejects.toBeInstanceOf(BodyLimitError)
  })

  it('读取前已取消也立即释放 body', async () => {
    const controller = new AbortController()
    const reason = new Error('already canceled')
    controller.abort(reason)
    const cancel = vi.fn()
    await expect(readBoundedText(new Response(new ReadableStream({ cancel })), { signal: controller.signal })).rejects.toBe(reason)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('调用方取消保留 reason，并立即取消 body', async () => {
    const controller = new AbortController()
    const reason = new Error('caller canceled')
    const cancel = vi.fn()
    const pending = readBoundedText(new Response(new ReadableStream({ cancel })), { signal: controller.signal })
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
    expect(cancel).toHaveBeenCalledOnce()
  })
})

describe('pinned HTTP transport', () => {
  it('验证全部 DNS answers 后 lookup 固定公网地址，保留原 Host', async () => {
    setupTransport([fakeResponse(['ok'])])
    const response = await requestPinned('http://media.example.test:8080/path')
    expect(response.statusCode).toBe(200)
    expect(mockedLookup).toHaveBeenCalledWith('media.example.test', { all: true, verbatim: true })
    expect(requests[0].hostname).toBe('media.example.test')
    expect(requests[0].headers).toMatchObject({ host: 'media.example.test:8080' })
    expect(requests[0].family).toBe(4)
    const callback = vi.fn()
    requests[0].lookup!('media.example.test', { all: false }, callback)
    expect(callback).toHaveBeenCalledWith(null, '8.8.8.8', 4)
    const allCallback = vi.fn()
    requests[0].lookup!('media.example.test', { all: true }, allCallback)
    expect(allCallback).toHaveBeenCalledWith(null, [{ address: '8.8.8.8', family: 4 }])
  })

  it.each([
    'http://127.0.0.1/', 'http://10.0.0.1/', 'http://169.254.169.254/',
    'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[fc00::1]/',
    'http://[fe80::1]/', 'file:///tmp/media', 'http://user:pass@media.example.test/'
  ])('拒绝私网/保留地址或不支持的 URL %s', async (url) => {
    await expect(requestPinned(url)).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(requestSpy).not.toHaveBeenCalled()
  })

  it('混合公网/私网 DNS answers 失败关闭', async () => {
    mockedLookup.mockResolvedValue([
      { address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }
    ] as never)
    await expect(requestPinned('http://mixed.example.test/')).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(requestSpy).not.toHaveBeenCalled()
  })

  it.each([
    ['http://10.0.0.2:8080/list', 'http://10.0.0.2:8080'],
    ['http://172.16.1.2/list', 'http://172.16.1.2'],
    ['http://192.168.1.20/list', 'http://192.168.1.20'],
    ['http://[fd12::20]/list', 'http://[fd12::20]']
  ])('仅明确授权的同 origin 局域网地址可连接 %s', async (url, origin) => {
    setupTransport([fakeResponse(['local'])])
    await requestPinned(url, { localNetworkOrigin: origin })
    expect(requestSpy).toHaveBeenCalledOnce()
    const callback = vi.fn()
    requests[0].lookup!('ignored', { all: false }, callback)
    expect(callback).toHaveBeenCalledWith(null, new URL(url).hostname.replace(/^\[|\]$/g, ''), requests[0].family)
  })

  it.each([
    ['http://192.168.1.20:8081/', 'http://192.168.1.20:8080'],
    ['http://192.168.1.21/', 'http://192.168.1.20'],
    ['http://192.168.1.20/', 'https://192.168.1.20'],
    ['http://127.0.0.1/', 'http://127.0.0.1'],
    ['http://169.254.169.254/', 'http://169.254.169.254'],
    ['http://100.64.0.1/', 'http://100.64.0.1'],
    ['http://[::1]/', 'http://[::1]'],
    ['http://[fe80::1]/', 'http://[fe80::1]'],
    ['http://[::ffff:192.168.1.20]/', 'http://[::ffff:192.168.1.20]']
  ])('授权不覆盖其他 origin、回环或保留地址 %s', async (url, origin) => {
    await expect(requestPinned(url, { localNetworkOrigin: origin })).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(requestSpy).not.toHaveBeenCalled()
  })

  it('局域网域名仍校验全部解析结果并固定已验证 IP', async () => {
    mockedLookup.mockResolvedValue([{ address: '192.168.1.20', family: 4 }] as never)
    setupTransport([fakeResponse(['local'])])
    await requestPinned('http://iptv.lan:8080/list', { localNetworkOrigin: 'http://iptv.lan:8080' })
    const callback = vi.fn()
    requests[0].lookup!('iptv.lan', { all: true }, callback)
    expect(callback).toHaveBeenCalledWith(null, [{ address: '192.168.1.20', family: 4 }])
    mockedLookup.mockResolvedValue([
      { address: '192.168.1.20', family: 4 }, { address: '169.254.169.254', family: 4 }
    ] as never)
    await expect(requestPinned('http://iptv.lan:8080/list', {
      localNetworkOrigin: 'http://iptv.lan:8080'
    })).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(requestSpy).toHaveBeenCalledOnce()
  })

  it('配置权限只接受显式 true，旧配置和无效地址均无授权', () => {
    expect(sourceLocalNetworkOrigin({ api: 'http://192.168.1.2/api' })).toBeUndefined()
    expect(sourceLocalNetworkOrigin({ api: 'http://192.168.1.2/api', allowLocalNetwork: false })).toBeUndefined()
    expect(sourceLocalNetworkOrigin({ api: 'file:///tmp/a', allowLocalNetwork: true })).toBeUndefined()
    expect(sourceLocalNetworkOrigin({ url: 'builtin:default', allowLocalNetwork: true })).toBeUndefined()
    expect(sourceLocalNetworkOrigin({ api: 'http://192.168.1.2:8080/api', allowLocalNetwork: true })).toBe('http://192.168.1.2:8080')
  })

  it('拒绝过长 URL 后不发起 DNS 或连接', async () => {
    await expect(requestPinned(`http://media.example.test/${'a'.repeat(8192)}`)).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(mockedLookup).not.toHaveBeenCalled()
    expect(requestSpy).not.toHaveBeenCalled()
  })

  it('DNS 等待期间也可由调用方取消', async () => {
    mockedLookup.mockImplementation(() => new Promise<LookupAddress[]>(() => {}) as never)
    const controller = new AbortController()
    const reason = new Error('cancel DNS')
    const pending = requestPinned('http://media.example.test/', { signal: controller.signal })
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
    expect(requestSpy).not.toHaveBeenCalled()
  })
})

describe('fetchWithTimeout 与 CMS', () => {
  it('收到响应头后依然限制慢 body', async () => {
    const upstream = fakeResponse(['partial'], 200, {}, false)
    setupTransport([upstream])
    const response = await fetchWithTimeout('http://media.example.test/', { timeoutMs: 35 })
    await expect(response.text()).rejects.toBeInstanceOf(BodyTimeoutError)
    expect(upstream.destroyed).toBe(true)
  })

  it('调用方 AbortSignal 在响应头之后仍能取消上游', async () => {
    const upstream = fakeResponse(['partial'], 200, {}, false)
    setupTransport([upstream])
    const controller = new AbortController()
    const reason = new Error('caller after headers')
    const response = await fetchWithTimeout('http://media.example.test/', { signal: controller.signal })
    const pending = response.text()
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
    expect(upstream.destroyed).toBe(true)
  })

  it('fetch 的 bytes 限制覆盖 chunked body，超限中止上游', async () => {
    const upstream = fakeResponse(['1234', '56789'], 200, {}, false)
    setupTransport([upstream])
    const response = await fetchWithTimeout('http://media.example.test/', { maxBytes: 8 })
    await expect(response.arrayBuffer()).rejects.toBeInstanceOf(BodyLimitError)
    expect(upstream.destroyed).toBe(true)
  })

  it.each(['http://[', 'file:///video.m3u8', 'http://127.0.0.1/private'])('无效或私网 redirect %s 不自动跟随', async (location) => {
    setupTransport([fakeResponse([], 302, { location })])
    await expect(fetchWithTimeout('http://media.example.test/')).rejects.toBeInstanceOf(Error)
    expect(requestSpy).toHaveBeenCalledOnce()
  })

  it('合法跳转逐跳 DNS 校验并 pin，跨源清除鉴权头', async () => {
    setupTransport([
      fakeResponse([], 302, { location: 'http://cdn.example.test/video' }), fakeResponse(['ok'])
    ])
    const response = await fetchWithTimeout('http://media.example.test/', { headers: { Authorization: 'secret', Cookie: 'secret' } })
    expect(await response.text()).toBe('ok')
    expect(response.url).toBe('http://cdn.example.test/video')
    expect(response.redirected).toBe(true)
    expect(mockedLookup).toHaveBeenCalledTimes(2)
    expect(requests[1].headers).not.toHaveProperty('authorization')
    expect(requests[1].headers).not.toHaveProperty('cookie')
  })

  it('同 origin LAN 跳转保留授权，跨 origin 后不能跳回私网', async () => {
    setupTransport([
      fakeResponse([], 302, { location: '/same-origin' }), fakeResponse(['local'])
    ])
    const response = await fetchWithTimeout('http://192.168.1.20/start', {
      localNetworkOrigin: 'http://192.168.1.20'
    })
    expect(await response.text()).toBe('local')
    expect(responseLocalNetworkOrigin(response)).toBe('http://192.168.1.20')
    setupTransport([
      fakeResponse([], 302, { location: 'http://public.example.test/away' }),
      fakeResponse([], 302, { location: 'http://192.168.1.20/back' })
    ])
    await expect(fetchWithTimeout('http://192.168.1.20/start', {
      localNetworkOrigin: 'http://192.168.1.20'
    })).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(requests).toHaveLength(4)
  })

  it('LAN 列表跳转到公网后不再记录为获授权来源', async () => {
    setupTransport([
      fakeResponse([], 302, { location: 'http://public.example.test/list.m3u' }), fakeResponse(['#EXTM3U'])
    ])
    const response = await fetchWithTimeout('http://192.168.1.20/list.m3u', {
      localNetworkOrigin: 'http://192.168.1.20'
    })
    expect(await response.text()).toBe('#EXTM3U')
    expect(responseLocalNetworkOrigin(response)).toBeUndefined()
  })

  it('公网入口不能携带另一个 LAN origin 的授权', async () => {
    setupTransport([fakeResponse([], 302, { location: 'http://192.168.1.20/private' })])
    await expect(fetchWithTimeout('http://public.example.test/', {
      localNetworkOrigin: 'http://192.168.1.20'
    })).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(requestSpy).toHaveBeenCalledOnce()
  })

  it('CMS 仅在该源明确授权后读取同 origin 局域网接口', async () => {
    const source = { api: 'http://192.168.1.20/api' }
    await expect(cmsDetail(source, 1)).rejects.toBeInstanceOf(NetworkPolicyError)
    expect(requestSpy).not.toHaveBeenCalled()
    setupTransport([fakeResponse(['{"list":[{"vod_id":1,"vod_name":"local"}]}'])])
    expect(await cmsDetail({ ...source, allowLocalNetwork: true }, 1)).toMatchObject([{ vod_id: 1, vod_name: 'local' }])
  })

  it('CMS 使用 bounded text 并允许注入小字节上限', async () => {
    const upstream = fakeResponse(['{"list":', '[{"vod_id":1,"vod_name":"oversized"}]}'], 200, {}, false)
    setupTransport([upstream])
    await expect(cmsDetail({ api: 'http://cms.example.test/api' }, 1, { maxBytes: 16 })).rejects.toBeInstanceOf(BodyLimitError)
    expect(upstream.destroyed).toBe(true)
  })

  it('CMS 正常 JSON 仍能解析，慢 body 受请求总预算限制', async () => {
    setupTransport([fakeResponse(['{"list":[{"vod_id":1,"vod_name":"ok"}]}'])])
    expect(await cmsDetail({ api: 'http://cms.example.test/api' }, 1)).toMatchObject([{ vod_id: 1, vod_name: 'ok' }])
    setupTransport([fakeResponse(['{"list":'], 200, {}, false)])
    await expect(cmsDetail({ api: 'http://cms.example.test/api' }, 1, { timeoutMs: 35 })).rejects.toThrow(/超时/)
  })
})
