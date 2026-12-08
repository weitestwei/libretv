import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import type { IncomingMessage, IncomingHttpHeaders } from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getUpdater, WindowsUpdater } from './updater'
import type { ExecutableInspection, WindowsUpdaterOptions } from './updater'
import type { UpdateManifest } from '@shared/updates'

vi.mock('electron', () => ({
  app: { getVersion: vi.fn(() => '0.6.3'), getPath: vi.fn(() => '/not-used'), quit: vi.fn() },
  dialog: { showMessageBox: vi.fn() }, shell: { openPath: vi.fn(), showItemInFolder: vi.fn() }
}))
vi.mock('./store', () => ({ saveNow: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))

const URL = 'https://updates.example.test/latest.json'
const PAYLOAD = Buffer.from('offline signed-EXE fixture; no real executable')
const SIGNER = 'a'.repeat(64)
const roots: string[] = []
const streams: IncomingMessage[] = []

function manifest(patch: Partial<UpdateManifest> = {}): UpdateManifest {
  return {
    schemaVersion: 1, version: '0.6.4', publishedAt: '2026-12-07T00:00:00.000Z', notes: '离线测试更新',
    artifacts: [{
      platform: 'windows', arch: 'x64', kind: 'installer', url: 'https://cdn.example.test/setup.exe',
      sha256: createHash('sha256').update(PAYLOAD).digest('hex'), size: PAYLOAD.length
    }], ...patch
  }
}

function response(chunks: Array<string | Buffer> = [], statusCode = 200, headers: IncomingHttpHeaders = {}, end = true): IncomingMessage {
  const stream = new Readable({ read() {} }) as IncomingMessage
  stream.statusCode = statusCode
  stream.headers = headers
  stream.on('error', () => undefined)
  for (const chunk of chunks) stream.push(Buffer.from(chunk))
  if (end) stream.push(null)
  streams.push(stream)
  return stream
}

function json(value = manifest()): IncomingMessage { return response([JSON.stringify(value)]) }

async function fixture(items = [json(), response([PAYLOAD])], overrides: Partial<WindowsUpdaterOptions> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'libretv-updater-test-'))
  roots.push(directory)
  const events: string[] = []
  const request = vi.fn<NonNullable<WindowsUpdaterOptions['request']>>(async () => {
    const next = items.shift()
    if (!next) throw new Error('Unexpected offline request')
    return next
  })
  const inspect = vi.fn(async (file: string): Promise<ExecutableInspection> => ({
    status: 'Valid', signerSha256: SIGNER, productVersion: file.endsWith('current.exe') ? '0.6.3' : '0.6.4'
  }))
  const confirm = vi.fn(async () => true)
  const open = vi.fn(async () => { events.push('open'); return '' })
  const reveal = vi.fn(() => { events.push('reveal') })
  const save = vi.fn(() => { events.push('save') })
  const quit = vi.fn(() => { events.push('quit') })
  const options: WindowsUpdaterOptions = {
    manifestUrl: URL, currentVersion: '0.6.3', platform: 'win32', arch: 'x64',
    executablePath: join(directory, 'current.exe'), installerDirectory: join(directory, 'updates'),
    portableDirectory: join(directory, 'Downloads'), request, inspectExecutable: inspect,
    confirm, openInstaller: open, reveal, save, quit, ...overrides
  }
  const updater = new WindowsUpdater(options)
  return { updater, request, inspect, confirm, open, reveal, save, quit, directory, events, options }
}

async function finished(updater: WindowsUpdater, phase: string): Promise<void> {
  await expect.poll(() => updater.status().phase, { timeout: 1500, interval: 5 }).toBe(phase)
}

async function downloaded(f: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  expect((await f.updater.check()).phase).toBe('available')
  expect(f.updater.download().phase).toBe('downloading')
  await finished(f.updater, 'downloaded')
  return f.inspect.mock.calls[0][0]
}

async function files(directory: string): Promise<string[]> {
  return readdir(directory, { recursive: true }).catch(() => [])
}

afterEach(async () => {
  for (const stream of streams.splice(0)) stream.destroy()
  for (const directory of roots.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('configuration and check ownership', () => {
  it('imports lazily and ignores runtime environment update URLs', async () => {
    const { app } = await import('electron')
    expect(app.getVersion).not.toHaveBeenCalled()
    expect(app.getPath).not.toHaveBeenCalled()
    vi.stubEnv('LIBRETV_UPDATE_URL', URL)
    vi.stubEnv('LIBRETV_WINDOWS_UPDATE_MODE', 'manual')
    expect(getUpdater().status()).toMatchObject({ phase: 'unconfigured', downloadedBytes: 0, installAction: 'install' })
    expect(getUpdater().status().verificationNotice).toBeUndefined()
    expect((await getUpdater().check()).phase).toBe('unconfigured')
  })

  it.each(['', 'http://updates.example.test/latest.json', 'https://user:pass@updates.example.test/latest.json'])('fails closed for unconfigured / unsafe build URL %s', async (manifestUrl) => {
    const f = await fixture([], { manifestUrl })
    expect((await f.updater.check()).phase).toBe('unconfigured')
    expect(f.updater.download().phase).toBe('unconfigured')
    expect(f.request).not.toHaveBeenCalled()
  })

  it.each(['', 'MANUAL', 'unsigned', 'manual ', null])('fails closed for unknown native mode %s', async (mode) => {
    const f = await fixture([], { mode: mode as WindowsUpdaterOptions['mode'] })
    expect((await f.updater.check()).error).toMatch(/更新模式无效/)
    expect(f.updater.download().phase).toBe('unconfigured')
    expect((await f.updater.install()).phase).toBe('unconfigured')
    expect(f.request).not.toHaveBeenCalled()
    expect(f.events).toEqual([])
  })

  it('ignores runtime mode changes and remote trust hints in the signed default', async () => {
    vi.stubEnv('LIBRETV_WINDOWS_UPDATE_MODE', 'manual')
    const source = Object.assign(manifest(), { mode: 'manual', installAction: 'reveal' })
    Object.assign(source.artifacts[0], { mode: 'manual', allowUnsigned: true })
    const f = await fixture([json(source), response([PAYLOAD])])
    f.options.mode = 'manual'
    f.inspect.mockResolvedValue({ status: 'NotSigned', productVersion: '0.6.4' })
    await f.updater.check()
    expect(f.updater.status().installAction).toBe('install')
    f.updater.download()
    await finished(f.updater, 'error')
    expect(f.updater.status().error).toMatch(/Authenticode Valid/)
    expect(f.events).toEqual([])
  })

  it('returns cloned status and uses numeric version comparison', async () => {
    const f = await fixture([json(manifest({ version: '0.6.10' }))])
    const status = await f.updater.check()
    expect(status.release?.version).toBe('0.6.10')
    status.release!.notes = 'renderer mutation'
    status.phase = 'error'
    expect(f.updater.status().phase).toBe('available')
    expect(f.updater.status().release?.notes).toBe('离线测试更新')
  })

  it.each(['0.6.3', '0.6.2'])('does not offer equal / older version %s', async (version) => {
    const f = await fixture([json(manifest({ version }))])
    expect((await f.updater.check()).phase).toBe('up-to-date')
    expect(f.updater.status().release).toBeUndefined()
  })

  it('coalesces checks and a download during checking cannot consume a stale manifest', async () => {
    let resolve!: (value: IncomingMessage) => void
    const request = vi.fn(() => new Promise<IncomingMessage>((done) => { resolve = done }))
    const f = await fixture([], { request })
    const first = f.updater.check()
    const second = f.updater.check()
    expect(f.updater.download().phase).toBe('checking')
    await expect.poll(() => request.mock.calls.length).toBe(1)
    resolve(json())
    expect((await first).phase).toBe('available')
    expect((await second).phase).toBe('available')
    expect(request).toHaveBeenCalledOnce()
  })

  it('cancelled check cannot overwrite a subsequent successful check even if transport ignores abort', async () => {
    let resolve!: (value: IncomingMessage) => void
    const request = vi.fn<NonNullable<WindowsUpdaterOptions['request']>>()
      .mockImplementationOnce(() => new Promise<IncomingMessage>((done) => { resolve = done }))
      .mockResolvedValueOnce(json())
    const f = await fixture([], { request })
    const oldCheck = f.updater.check()
    await expect.poll(() => request.mock.calls.length).toBe(1)
    expect(f.updater.cancel().phase).toBe('idle')
    expect((await f.updater.check()).phase).toBe('available')
    const stale = json(manifest({ version: '9.0.0' }))
    resolve(stale)
    await oldCheck
    expect(f.updater.status().release?.version).toBe('0.6.4')
    expect(stale.destroyed).toBe(true)
  })

  it('prefers an installer over portable and ignores the Android artifact', async () => {
    const source = manifest()
    const installer = source.artifacts[0]
    source.artifacts.unshift({ ...installer, kind: 'portable', url: 'https://cdn.example.test/portable.exe' })
    source.artifacts.unshift({ ...installer, platform: 'android', arch: 'universal', kind: 'apk', versionCode: 64 })
    const f = await fixture([json(source), response([PAYLOAD])])
    await downloaded(f)
    expect(f.request.mock.calls[1][0]).toBe(installer.url)
  })
})

describe('HTTPS-only, pinned transport and bounded manifest', () => {
  it('validates each redirect before dispatch and sends no authorization or LAN allowance', async () => {
    const f = await fixture([
      response([], 302, { location: 'https://cdn.example.test/latest.json' }),
      response([], 302, { location: 'http://cdn.example.test/unsafe.json' })
    ])
    expect((await f.updater.check()).phase).toBe('error')
    expect(f.request).toHaveBeenCalledTimes(2)
    for (const [, options] of f.request.mock.calls) {
      expect(options).not.toHaveProperty('localNetworkOrigin')
      expect(options?.headers).toEqual({ Accept: 'application/json', 'Accept-Encoding': 'identity', 'User-Agent': 'LibreTV-Updater' })
    }
  })

  it('follows at most five redirects', async () => {
    const f = await fixture(Array.from({ length: 6 }, () => response([], 302, { location: '/again.json' })))
    expect((await f.updater.check()).error).toMatch(/5 次/)
    expect(f.request).toHaveBeenCalledTimes(6)
  })

  it.each([
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '10.0.0.2', family: 4 }],
    [{ address: '8.8.8.8', family: 4 }, { address: '192.168.1.1', family: 4 }]
  ])('uses requestPinned to reject private or mixed DNS results without any socket', async (...addresses) => {
    vi.mocked(lookup).mockResolvedValue(addresses as never)
    const request = vi.spyOn(https, 'request').mockImplementation(() => { throw new Error('Network must remain offline') })
    const f = await fixture([], { request: undefined })
    expect((await f.updater.check()).phase).toBe('error')
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    () => response(['{}'], 200, { 'content-length': String(256 * 1024 + 1) }),
    () => response([Buffer.alloc(256 * 1024), Buffer.from('x')]),
    () => response(['{}'], 200, { 'content-encoding': 'gzip' }),
    () => response(['not JSON']),
    () => json(manifest({ artifacts: [{ ...manifest().artifacts[0], size: 2 * 1024 * 1024 * 1024 + 1 }] }))
  ])('rejects oversized, compressed, malformed or unsafe manifests', async (make) => {
    const f = await fixture([make()])
    expect((await f.updater.check()).phase).toBe('error')
    expect(f.updater.status().release).toBeUndefined()
  })

  it('bounds even a transport that never finishes DNS / response setup', async () => {
    const f = await fixture([], {
      request: () => new Promise<IncomingMessage>(() => undefined), timeouts: { checkMs: 20 }
    })
    expect((await f.updater.check()).error).toMatch(/12 秒/)
  })

  it('bounds a body that stalls after response headers', async () => {
    const f = await fixture([response(['{'], 200, {}, false)], { timeouts: { checkMs: 25 } })
    expect((await f.updater.check()).error).toMatch(/12 秒/)
  })
})

describe('streamed download lifecycle', () => {
  it('returns immediately, streams progress to a private .part file, and stages atomically after verification', async () => {
    const body = response([], 200, {}, false)
    const f = await fixture([json(), body])
    await f.updater.check()
    expect(f.updater.download().phase).toBe('downloading')
    expect(f.updater.download().phase).toBe('downloading')
    expect((await f.updater.check()).phase).toBe('downloading')
    body.push(PAYLOAD.subarray(0, 10))
    await expect.poll(() => f.updater.status().downloadedBytes).toBe(10)
    const partialFiles = await files(f.directory)
    expect(partialFiles.some((name) => name.endsWith('.part'))).toBe(true)
    expect(partialFiles.some((name) => name.endsWith('.exe'))).toBe(false)
    expect(f.inspect).not.toHaveBeenCalled()
    body.push(PAYLOAD.subarray(10))
    body.push(null)
    await finished(f.updater, 'downloaded')
    const file = f.inspect.mock.calls[0][0]
    expect(await readFile(file)).toEqual(PAYLOAD)
    expect((await files(f.directory)).some((name) => name.endsWith('.part'))).toBe(false)
    expect(f.request).toHaveBeenCalledTimes(2)
    expect(f.updater.download().phase).toBe('downloaded')
    expect((await f.updater.check()).phase).toBe('downloaded')
  })

  it.each([
    () => response([Buffer.alloc(PAYLOAD.length)]),
    () => response([PAYLOAD.subarray(0, 10)]),
    () => response([PAYLOAD, Buffer.from('x')]),
    () => response([PAYLOAD], 200, { 'content-length': '1' }),
    () => response([PAYLOAD], 200, { 'content-length': String(2 * 1024 * 1024 * 1024 + 1) })
  ])('cleans incomplete, oversized or hash-mismatching files and permits a clean retry', async (makeBody) => {
    const f = await fixture([json(), makeBody(), response([PAYLOAD])])
    await f.updater.check()
    f.updater.download()
    await finished(f.updater, 'error')
    expect((await files(f.directory)).some((name) => /\.(part|exe)$/.test(name))).toBe(false)
    expect(f.updater.download().phase).toBe('downloading')
    await finished(f.updater, 'downloaded')
    expect(f.inspect).toHaveBeenCalledOnce()
  })

  it('cancellation and immediate retry use distinct directories; an old job cannot corrupt the new one', async () => {
    const stalled = response([], 200, {}, false)
    const f = await fixture([json(), stalled, response([PAYLOAD])])
    await f.updater.check()
    f.updater.download()
    stalled.push(PAYLOAD.subarray(0, 8))
    await expect.poll(() => f.updater.status().downloadedBytes).toBe(8)
    expect(f.updater.cancel()).toMatchObject({ phase: 'available', downloadedBytes: 0 })
    expect(f.updater.cancel().phase).toBe('available')
    expect(f.updater.download().phase).toBe('downloading')
    await finished(f.updater, 'downloaded')
    expect(stalled.destroyed).toBe(true)
    await expect.poll(async () => (await files(f.directory)).filter((name) => name.endsWith('.part')).length).toBe(0)
    expect((await files(f.directory)).filter((name) => name.endsWith('.exe')).length).toBe(1)
  })

  it('download total deadline destroys stalled bodies and removes partial files', async () => {
    const f = await fixture([json(), response([PAYLOAD.subarray(0, 4)], 200, {}, false)], { timeouts: { downloadMs: 30 } })
    await f.updater.check()
    f.updater.download()
    await finished(f.updater, 'error')
    expect(f.updater.status().error).toMatch(/超时/)
    expect((await files(f.directory)).some((name) => name.endsWith('.part'))).toBe(false)
  })

  it.each([
    { status: 'NotSigned' },
    { status: 'Valid', signerSha256: SIGNER, productVersion: '9.0.0' },
    { status: 'Valid', signerSha256: SIGNER },
    { status: 'UnknownError', signerSha256: SIGNER, productVersion: '0.6.4' }
  ])('requires valid Authenticode and matching embedded version before downloaded state', async (inspection) => {
    const f = await fixture(undefined, { inspectExecutable: async () => inspection })
    await f.updater.check()
    f.updater.download()
    await finished(f.updater, 'error')
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    expect(f.open).not.toHaveBeenCalled()
  })
})

describe('installation trust and native user confirmation', () => {
  it('refuses the unsigned current test app instead of executing even a signed download', async () => {
    const f = await fixture()
    await downloaded(f)
    f.inspect.mockImplementation(async (file) => file.endsWith('current.exe')
      ? { status: 'NotSigned' } : { status: 'Valid', signerSha256: SIGNER, productVersion: '0.6.4' })
    expect((await f.updater.install()).error).toMatch(/未签名测试版/)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.open).not.toHaveBeenCalled()
  })

  it('matches the downloaded signer to the proven current-app certificate', async () => {
    const f = await fixture()
    await downloaded(f)
    f.inspect.mockImplementation(async (file) => ({
      status: 'Valid', signerSha256: file.endsWith('current.exe') ? SIGNER : 'b'.repeat(64), productVersion: '0.6.4'
    }))
    expect((await f.updater.install()).error).toMatch(/发布者不一致/)
    expect(f.open).not.toHaveBeenCalled()
  })

  it('detects on-disk modification after the download / before the confirmation completes', async () => {
    const f = await fixture()
    const file = await downloaded(f)
    f.confirm.mockImplementation(async () => { await writeFile(file, Buffer.alloc(PAYLOAD.length)); return true })
    expect((await f.updater.install()).error).toMatch(/SHA-256/)
    expect(f.save).not.toHaveBeenCalled()
    expect(f.open).not.toHaveBeenCalled()
  })

  it('declining confirmation keeps the verified download without saving, launching or quitting', async () => {
    const f = await fixture()
    await downloaded(f)
    f.confirm.mockResolvedValue(false)
    expect((await f.updater.install()).phase).toBe('downloaded')
    expect(f.events).toEqual([])
  })

  it('saves watching progress before launching once and quits through normal app lifecycle', async () => {
    const f = await fixture()
    const file = await downloaded(f)
    const first = f.updater.install()
    const second = f.updater.install()
    expect((await first).phase).toBe('installing')
    await second
    expect(f.confirm).toHaveBeenCalledOnce()
    expect(f.open).toHaveBeenCalledExactlyOnceWith(file)
    expect(f.events).toEqual(['save', 'open', 'quit'])
    expect(f.inspect.mock.calls.filter(([path]) => path === file)).toHaveLength(2)
    expect((await f.updater.install()).phase).toBe('installing')
    expect(f.updater.cancel().phase).toBe('installing')
    expect(f.open).toHaveBeenCalledOnce()
    expect(f.quit).toHaveBeenCalledOnce()
  })

  it('launch commitment cannot be cancelled after Windows begins opening the installer', async () => {
    const f = await fixture()
    await downloaded(f)
    let resolve!: (value: string) => void
    f.open.mockImplementation(() => new Promise<string>((done) => { resolve = done }))
    const pending = f.updater.install()
    await expect.poll(() => f.open.mock.calls.length).toBe(1)
    expect(f.updater.cancel().phase).toBe('installing')
    resolve('')
    await pending
    expect(f.quit).toHaveBeenCalledOnce()
    expect(f.open).toHaveBeenCalledOnce()
  })

  it('clears a modified staged file so retry can download a fresh verified package', async () => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])])
    const file = await downloaded(f)
    await writeFile(file, Buffer.alloc(PAYLOAD.length))
    expect((await f.updater.install()).phase).toBe('error')
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    expect(f.updater.download().phase).toBe('downloading')
    await finished(f.updater, 'downloaded')
    expect(f.updater.status().error).toBeUndefined()
  })

  it('save failure prevents installer launch and application quit', async () => {
    const f = await fixture(undefined, { save: () => { throw new Error('Disk full: cannot save progress') } })
    await downloaded(f)
    expect((await f.updater.install()).error).toMatch(/Disk full/)
    expect(f.open).not.toHaveBeenCalled()
    expect(f.quit).not.toHaveBeenCalled()
  })

  it('shell launch failure is visible and does not quit', async () => {
    const f = await fixture()
    await downloaded(f)
    f.open.mockResolvedValue('Permission denied')
    expect((await f.updater.install()).error).toMatch(/Permission denied/)
    expect(f.quit).not.toHaveBeenCalled()
  })

  it('a cancelled native confirmation cannot launch when it eventually resolves', async () => {
    const f = await fixture()
    await downloaded(f)
    let resolve!: (value: boolean) => void
    f.confirm.mockImplementation(() => new Promise<boolean>((done) => { resolve = done }))
    const pending = f.updater.install()
    await expect.poll(() => f.confirm.mock.calls.length).toBe(1)
    expect(f.updater.cancel().phase).toBe('downloaded')
    resolve(true)
    await pending
    expect(f.events).toEqual([])
    expect(f.updater.status().phase).toBe('downloaded')
  })

  it('portable updates remain in Downloads, explain the manual workflow, and only reveal the file', async () => {
    const source = manifest()
    source.artifacts[0].kind = 'portable'
    const f = await fixture([json(source), response([PAYLOAD])])
    const file = await downloaded(f)
    expect(file.startsWith(join(f.directory, 'Downloads'))).toBe(true)
    expect(f.updater.status()).toMatchObject({ installAction: 'reveal' })
    expect(f.updater.status().verificationNotice).toBeUndefined()
    expect(f.updater.status().release?.notes).toMatch(/只打开下载位置/)
    expect((await f.updater.install()).phase).toBe('downloaded')
    expect(f.reveal).toHaveBeenCalledExactlyOnceWith(file)
    expect(f.events).toEqual(['reveal'])
    expect(f.open).not.toHaveBeenCalled()
    expect(f.quit).not.toHaveBeenCalled()
  })
})

describe.each(['installer', 'portable'] as const)('manual %s workflow', (kind) => {
  it.each<ExecutableInspection>([
    { status: 'NotSigned', productVersion: '0.6.4' },
    { status: 'NotSigned', signerSha256: null, fileVersion: '0.6.4.0' },
    { status: 'Valid', signerSha256: SIGNER, productVersion: '0.6.4' }
  ])('only reveals accepted inspection %j after native confirmation and fresh verification', async (inspection) => {
    const source = manifest()
    source.artifacts[0].kind = kind
    const f = await fixture([json(source), response([PAYLOAD])], { mode: 'manual' })
    f.inspect.mockResolvedValue(inspection)
    const file = await downloaded(f)
    expect(file.startsWith(join(f.directory, 'Downloads'))).toBe(true)
    expect(f.updater.status()).toMatchObject({ installAction: 'reveal', verificationNotice: expect.stringContaining('未验证发布者') })
    expect(f.events).toEqual([])
    let resolve!: (value: boolean) => void
    f.confirm.mockImplementation(() => new Promise<boolean>((done) => { resolve = done }))
    const first = f.updater.install()
    const second = f.updater.install()
    await expect.poll(() => f.confirm.mock.calls.length).toBe(1)
    expect(f.confirm).toHaveBeenCalledWith({ version: '0.6.4', portable: kind === 'portable', manual: true })
    expect(f.inspect).toHaveBeenCalledOnce()
    expect(f.events).toEqual([])
    resolve(true)
    expect((await first).phase).toBe('downloaded')
    await second
    expect(f.inspect.mock.calls.map(([path]) => path)).toEqual([file, file])
    expect(f.reveal).toHaveBeenCalledExactlyOnceWith(file)
    expect(f.events).toEqual(['reveal'])
    expect(f.open).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
    expect(f.quit).not.toHaveBeenCalled()
  })
})

describe('Windows update build configuration', () => {
  it.each([undefined, 'signed', 'manual'])('injects only the main-process mode for build value %s', async (mode) => {
    vi.stubEnv('LIBRETV_WINDOWS_UPDATE_MODE', mode)
    vi.resetModules()
    const { default: config } = await import('../../electron.vite.config.mjs')
    expect(config).toMatchObject({ main: { define: { __LIBRETV_WINDOWS_UPDATE_MODE__: JSON.stringify(mode ?? 'signed') } } })
    expect(config).not.toHaveProperty('preload.define.__LIBRETV_WINDOWS_UPDATE_MODE__')
    expect(config).not.toHaveProperty('renderer.define.__LIBRETV_WINDOWS_UPDATE_MODE__')
  }, 15_000)

  it.each(['', 'SIGNED', 'unsigned', 'manual '])('rejects invalid build mode %s', async (mode) => {
    vi.stubEnv('LIBRETV_WINDOWS_UPDATE_MODE', mode)
    vi.resetModules()
    await expect(import('../../electron.vite.config.mjs')).rejects.toThrow('LIBRETV_WINDOWS_UPDATE_MODE must be signed or manual')
  }, 15_000)
})

describe('manual update verification and operation ownership', () => {
  it.each<ExecutableInspection>([
    { status: 'NotSigned', signerSha256: SIGNER, productVersion: '0.6.4' },
    { status: 'NotSigned', signerSha256: '', productVersion: '0.6.4' },
    { status: 'HashMismatch', productVersion: '0.6.4' },
    { status: 'NotTrusted', signerSha256: SIGNER, productVersion: '0.6.4' },
    { status: 'UnknownError', productVersion: '0.6.4' },
    { status: 'NotSupportedFileFormat', productVersion: '0.6.4' },
    { status: 'notsigned', productVersion: '0.6.4' },
    { status: 'Valid', productVersion: '0.6.4' },
    { status: 'Valid', signerSha256: 'invalid', productVersion: '0.6.4' },
    { status: 'NotSigned', productVersion: '9.0.0' },
    { status: 'NotSigned' }
  ])('rejects and cleans unsafe / ambiguous inspection %j', async (inspection) => {
    const f = await fixture(undefined, { mode: 'manual' })
    f.inspect.mockResolvedValue(inspection)
    await f.updater.check()
    f.updater.download()
    await finished(f.updater, 'error')
    expect((await files(f.directory)).some((name) => /\.(part|exe)$/.test(name))).toBe(false)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.events).toEqual([])
  })

  it.each([
    () => response([Buffer.alloc(PAYLOAD.length)]),
    () => response([PAYLOAD.subarray(0, 10)]),
    () => response([PAYLOAD, Buffer.from('x')]),
    () => response([PAYLOAD], 200, { 'content-length': '1' })
  ])('retains streamed hash / size enforcement and permits a clean manual retry', async (makeBody) => {
    const f = await fixture([json(), makeBody(), response([PAYLOAD])], { mode: 'manual' })
    f.inspect.mockResolvedValue({ status: 'NotSigned', productVersion: '0.6.4' })
    await f.updater.check()
    f.updater.download()
    await finished(f.updater, 'error')
    expect(f.inspect).not.toHaveBeenCalled()
    expect((await files(f.directory)).some((name) => /\.(part|exe)$/.test(name))).toBe(false)
    f.updater.download()
    await finished(f.updater, 'downloaded')
    expect(f.events).toEqual([])
  })

  it('retains HTTPS redirect enforcement in manual mode', async () => {
    const f = await fixture([response([], 302, { location: 'http://cdn.example.test/unsafe.json' })], { mode: 'manual' })
    expect((await f.updater.check()).phase).toBe('error')
    expect(f.request).toHaveBeenCalledOnce()
    expect(f.events).toEqual([])
  })

  it('retains pinned DNS rejection in manual mode without opening a socket', async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as never)
    const request = vi.spyOn(https, 'request').mockImplementation(() => { throw new Error('Network must remain offline') })
    const f = await fixture([], { mode: 'manual', request: undefined })
    expect((await f.updater.check()).phase).toBe('error')
    expect(request).not.toHaveBeenCalled()
  })

  it('declining manual confirmation preserves the download without revealing or re-inspecting', async () => {
    const f = await fixture(undefined, { mode: 'manual' })
    const file = await downloaded(f)
    f.confirm.mockResolvedValue(false)
    expect((await f.updater.install()).phase).toBe('downloaded')
    expect(await readFile(file)).toEqual(PAYLOAD)
    expect(f.inspect).toHaveBeenCalledOnce()
    expect(f.events).toEqual([])
  })

  it.each(['hash', 'size', 'file type'] as const)('rechecks staged %s after confirmation, cleans failure and allows a fresh download', async (change) => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])], { mode: 'manual' })
    const file = await downloaded(f)
    f.confirm.mockImplementation(async () => {
      if (change === 'file type') {
        await rm(file)
        await mkdir(file)
      } else await writeFile(file, Buffer.alloc(change === 'hash' ? PAYLOAD.length : 1))
      return true
    })
    expect((await f.updater.install()).phase).toBe('error')
    expect(f.inspect).toHaveBeenCalledOnce()
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    expect(f.events).toEqual([])
    expect(f.updater.download().phase).toBe('downloading')
    await finished(f.updater, 'downloaded')
  })

  it('rejects a staged directory replaced by a junction before revealing', async () => {
    const f = await fixture(undefined, { mode: 'manual' })
    const file = await downloaded(f)
    const staged = dirname(file)
    const moved = join(f.directory, 'moved-update')
    f.confirm.mockImplementation(async () => {
      await rename(staged, moved)
      await symlink(moved, staged, 'junction')
      return true
    })
    expect((await f.updater.install()).error).toMatch(/文件类型/)
    expect(f.inspect).toHaveBeenCalledOnce()
    expect(f.events).toEqual([])
    expect(await readFile(join(moved, file.slice(staged.length + 1)))).toEqual(PAYLOAD)
  })

  it.each<ExecutableInspection>([
    { status: 'HashMismatch', productVersion: '0.6.4' },
    { status: 'NotTrusted', signerSha256: SIGNER, productVersion: '0.6.4' },
    { status: 'NotSigned', signerSha256: SIGNER, productVersion: '0.6.4' },
    { status: 'UnknownError', productVersion: '0.6.4' },
    { status: 'NotSigned', productVersion: '9.0.0' }
  ])('revalidates signature / version %j after confirmation and discards failures', async (inspection) => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])], { mode: 'manual' })
    await downloaded(f)
    f.inspect.mockResolvedValueOnce(inspection)
    expect((await f.updater.install()).phase).toBe('error')
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    expect(f.events).toEqual([])
    expect(f.updater.download().phase).toBe('downloading')
    await finished(f.updater, 'downloaded')
  })

  it('inspection errors fail closed and can be retried', async () => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])], { mode: 'manual' })
    f.inspect.mockRejectedValueOnce(new Error('Authenticode unavailable'))
    await f.updater.check()
    f.updater.download()
    await finished(f.updater, 'error')
    expect(f.updater.status().error).toMatch(/Authenticode unavailable/)
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    f.updater.download()
    await finished(f.updater, 'downloaded')
    expect(f.events).toEqual([])
  })

  it('bounds a stalled download inspection and ignores its late success after retry', async () => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])], { mode: 'manual', timeouts: { downloadMs: 100 } })
    let resolve!: (inspection: ExecutableInspection) => void
    f.inspect.mockImplementationOnce(() => new Promise<ExecutableInspection>((done) => { resolve = done }))
    await f.updater.check()
    f.updater.download()
    await expect.poll(() => f.inspect.mock.calls.length).toBe(1)
    await finished(f.updater, 'error')
    expect(f.updater.status().error).toMatch(/超时/)
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    f.updater.download()
    await finished(f.updater, 'downloaded')
    resolve({ status: 'NotSigned', productVersion: '0.6.4' })
    await Promise.resolve()
    expect(f.updater.status().phase).toBe('downloaded')
    expect((await files(f.directory)).filter((name) => name.endsWith('.exe'))).toHaveLength(1)
    expect(f.events).toEqual([])
  })

  it('a cancelled download inspection cannot stage or delete a newer download', async () => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])], { mode: 'manual' })
    let resolve!: (inspection: ExecutableInspection) => void
    f.inspect.mockImplementationOnce(() => new Promise<ExecutableInspection>((done) => { resolve = done }))
    await f.updater.check()
    f.updater.download()
    await expect.poll(() => f.inspect.mock.calls.length).toBe(1)
    expect(f.updater.cancel().phase).toBe('available')
    f.updater.download()
    await finished(f.updater, 'downloaded')
    resolve({ status: 'NotSigned', productVersion: '0.6.4' })
    await Promise.resolve()
    expect(f.updater.status().phase).toBe('downloaded')
    expect((await files(f.directory)).filter((name) => name.endsWith('.exe'))).toHaveLength(1)
    expect(f.events).toEqual([])
  })

  it('a cancelled confirmation cannot reveal after a newer install request completes', async () => {
    const f = await fixture(undefined, { mode: 'manual' })
    await downloaded(f)
    let resolve!: (value: boolean) => void
    f.confirm.mockImplementationOnce(() => new Promise<boolean>((done) => { resolve = done }))
    const old = f.updater.install()
    await expect.poll(() => f.confirm.mock.calls.length).toBe(1)
    expect(f.updater.cancel().phase).toBe('downloaded')
    expect((await f.updater.install()).phase).toBe('downloaded')
    resolve(true)
    await old
    expect(f.events).toEqual(['reveal'])
    expect(f.confirm).toHaveBeenCalledTimes(2)
  })

  it('a cancelled staged inspection cannot reveal or invalidate a newer request', async () => {
    const f = await fixture(undefined, { mode: 'manual' })
    await downloaded(f)
    let resolve!: (inspection: ExecutableInspection) => void
    f.inspect.mockImplementationOnce(() => new Promise<ExecutableInspection>((done) => { resolve = done }))
    const old = f.updater.install()
    await expect.poll(() => f.inspect.mock.calls.length).toBe(2)
    expect(f.updater.cancel().phase).toBe('downloaded')
    await f.updater.install()
    resolve({ status: 'NotTrusted' })
    await old
    expect(f.updater.status().phase).toBe('downloaded')
    expect(f.events).toEqual(['reveal'])
    expect((await files(f.directory)).filter((name) => name.endsWith('.exe'))).toHaveLength(1)
  })

  it('bounds staged inspection, cleans timed-out files and prevents a late reveal', async () => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])], { mode: 'manual', timeouts: { installMs: 100 } })
    await downloaded(f)
    let resolve!: (inspection: ExecutableInspection) => void
    f.inspect.mockImplementationOnce(() => new Promise<ExecutableInspection>((done) => { resolve = done }))
    expect((await f.updater.install()).error).toMatch(/超时/)
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    f.updater.download()
    await finished(f.updater, 'downloaded')
    resolve({ status: 'Valid', signerSha256: SIGNER, productVersion: '0.6.4' })
    await Promise.resolve()
    expect(f.updater.status().phase).toBe('downloaded')
    expect(f.events).toEqual([])
  })

  it('cleans files when revealing fails and never falls back to execution', async () => {
    const f = await fixture([json(), response([PAYLOAD]), response([PAYLOAD])], { mode: 'manual' })
    await downloaded(f)
    f.reveal.mockImplementationOnce(() => { throw new Error('Explorer unavailable') })
    expect((await f.updater.install()).error).toMatch(/Explorer unavailable/)
    expect((await files(f.directory)).some((name) => name.endsWith('.exe'))).toBe(false)
    expect(f.open).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
    expect(f.quit).not.toHaveBeenCalled()
    f.updater.download()
    await finished(f.updater, 'downloaded')
  })
})
