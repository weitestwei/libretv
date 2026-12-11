import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { open, rename } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open), rename: vi.fn(actual.rename) }
})
const nativeFiles = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
import { DEFAULT_VIDEO_CACHE_BYTES, VIDEO_CACHE_FREE_RESERVE, VideoCacheDisk, VideoCacheLimitedError } from './video-cache-disk'

const directories: string[] = []
function makeDisk(maxBytes = 1024, availableBytes = () => 1e9): VideoCacheDisk {
  const directory = mkdtempSync(join(tmpdir(), 'libretv-disk-test-'))
  directories.push(directory)
  return new VideoCacheDisk(directory, { maxBytes, reserveBytes: 100, availableBytes })
}
afterEach(() => {
  for (const directory of directories.splice(0)) {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    } catch (error) {
      // 杀软扫描可能短暂锁住空目录；只有确认目录内已无任何文件才允许留给系统清理。
      if ((error as NodeJS.ErrnoException).code !== 'EPERM' || !existsSync(directory)) throw error
      if (containsFiles(directory)) throw error
    }
  }
})

function appEntries(directory: string): string[] {
  // 杀软扫描可能瞬时生成同 key 的 .CACHE.tmp 影子文件，不是应用写入。
  return readdirSync(directory).filter((name) => !/^[a-f0-9]{64}\.[a-f0-9]{16}\.CACHE\.tmp$/i.test(name))
}

function containsFiles(directory: string): boolean {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isFile() && !/^[a-f0-9]{64}\.[a-f0-9]{16}\.CACHE\.tmp$/i.test(entry.name)) return true
    if (entry.isDirectory() && containsFiles(join(directory, entry.name))) return true
  }
  return false
}

function gate(): { promise: Promise<void>; release: () => void } {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

async function put(disk: VideoCacheDisk, url: string, body: string): Promise<string> {
  const key = disk.key('session', url)
  const writer = await disk.begin(key, undefined, Buffer.byteLength(body))
  await writer.append(Buffer.from(body))
  await writer.commit('video/mp2t')
  return key
}

describe('VideoCacheDisk', () => {
  it('uses 4 GiB and a 512 MiB free-space reserve by default', () => {
    expect(DEFAULT_VIDEO_CACHE_BYTES).toBe(4 * 1024 ** 3)
    expect(VIDEO_CACHE_FREE_RESERVE).toBe(512 * 1024 ** 2)
  })

  it('publishes complete files atomically and never counts the partial file', async () => {
    const disk = makeDisk()
    const key = disk.key('opaque-session', 'https://cdn.test/segment?secret=123')
    const writer = await disk.begin(key, undefined, 8)
    await writer.append(Buffer.from('1234'))
    expect(disk.get(key)).toBeUndefined()
    expect(disk.stats()).toEqual({ bytes: 0 })
    expect(readdirSync(disk.directory).join('')).not.toContain('secret')
    await writer.append(Buffer.from('5678'))
    const file = await writer.commit('video/mp2t')
    expect(readFileSync(file.path).toString()).toBe('12345678')
    expect(disk.stats()).toEqual({ bytes: 8 })
    expect(readdirSync(disk.directory).some((name) => name.endsWith('.part'))).toBe(false)
  })

  it('rejects truncated/oversized declared lengths and abort removes temporary files', async () => {
    const disk = makeDisk()
    const key = disk.key('session', 'truncated')
    const writer = await disk.begin(key, undefined, 10)
    await writer.append(Buffer.from('short'))
    await expect(writer.commit()).rejects.toThrow('未完整')
    expect(disk.get(key)).toBeUndefined()
    const controller = new AbortController()
    const second = await disk.begin(key, controller.signal)
    await second.append(Buffer.from('data'))
    controller.abort()
    await second.abort()
    expect(appEntries(disk.directory)).toEqual([])
    expect(disk.stats().bytes).toBe(0)
  })

  it('accounts for concurrent reservations and protects upcoming files before reclaiming played files', async () => {
    const disk = makeDisk(12)
    const firstKey = await put(disk, 'played', '1234')
    const nextKey = await put(disk, 'upcoming', '5678')
    disk.protect([nextKey])
    const writer = await disk.begin(disk.key('session', 'new'), undefined, 8)
    expect(disk.get(firstKey)).toBeUndefined()
    expect(disk.get(nextKey)).toBeDefined()
    await expect(disk.begin(disk.key('session', 'parallel'), undefined, 1)).rejects.toBeInstanceOf(VideoCacheLimitedError)
    await writer.append(Buffer.from('abcdefgh'))
    await writer.commit()
    expect(disk.stats().bytes).toBe(12)
  })

  it('retains the free reserve even when budget remains and external disk use changes', async () => {
    let free = 110
    const disk = makeDisk(1000, () => free)
    const first = await disk.begin(disk.key('session', 'reserved'), undefined, 8)
    await expect(disk.begin(disk.key('session', 'parallel'), undefined, 8)).rejects.toBeInstanceOf(VideoCacheLimitedError)
    free = 105
    // 空间查询节流后窗口内复用缓存值（110）放行 append；窗口过期后必须按新值 105 拒绝。
    await new Promise<void>((resolve) => setTimeout(resolve, 1100))
    await expect(first.append(Buffer.from('12345678'))).rejects.toBeInstanceOf(VideoCacheLimitedError)
    await first.abort()
  })

  it('clear/configuration retires old writers without deleting a replacement complete file', async () => {
    const disk = makeDisk()
    const key = disk.key('session', 'same-url')
    const old = await disk.begin(key)
    await old.append(Buffer.from('old'))
    await disk.clear()
    const replacement = await disk.begin(key)
    await replacement.append(Buffer.from('new'))
    const file = await replacement.commit()
    await expect(old.commit()).rejects.toThrow()
    await old.abort()
    expect(readFileSync(file.path).toString()).toBe('new')
    expect(disk.stats().bytes).toBe(3)
    const delayed = await disk.begin(disk.key('session', 'delayed'))
    await delayed.append(Buffer.from('partial'))
    disk.retireWriters()
    await expect(delayed.commit()).rejects.toThrow()
    await delayed.abort()
    expect(disk.stats().bytes).toBe(3)
  })

  it.each(['clear', 'retire', 'close'] as const)('%s waits for a late file open and leaves no handle or partial file behind', async (operation) => {
    const disk = makeDisk(8)
    const key = disk.key('session', 'late-open')
    const epoch = disk.writeEpoch
    const opened = gate()
    const release = gate()
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await nativeFiles.open(...args)
      opened.release()
      await release.promise
      return handle
    })
    const beginning = disk.begin(key, undefined, 8)
    const rejected = expect(beginning).rejects.toThrow('已取消')
    await opened.promise
    const retirement = operation === 'clear' ? disk.clear() : operation === 'retire' ? disk.retireWriters() : disk.close()
    let settled = false
    void retirement.then(() => { settled = true })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const endedEarly = settled
    release.release()
    await rejected
    await retirement
    expect(endedEarly).toBe(false)
    expect(disk.get(key)).toBeUndefined()
    expect(disk.stats().bytes).toBe(0)
    expect(appEntries(disk.directory)).toEqual([])
    await expect(disk.begin(key, undefined, 8, epoch)).rejects.toThrow('已取消')
    if (operation !== 'close') {
      await put(disk, 'replacement', '12345678')
      expect(disk.stats().bytes).toBe(8)
      await disk.clear()
    }
  })

  it.each(['clear', 'retire'] as const)('%s waits for a pending commit rename and prevents late publication', async (operation) => {
    const disk = makeDisk()
    const key = disk.key('session', 'late-rename')
    const writer = await disk.begin(key, undefined, 4)
    await writer.append(Buffer.from('data'))
    const renaming = gate()
    const release = gate()
    vi.mocked(rename).mockImplementationOnce(async (...args) => {
      renaming.release()
      await release.promise
      return nativeFiles.rename(...args)
    })
    const committing = writer.commit()
    const rejected = expect(committing).rejects.toThrow('已取消')
    await renaming.promise
    const retirement = operation === 'clear' ? disk.clear() : disk.retireWriters()
    let settled = false
    void retirement.then(() => { settled = true })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const endedEarly = settled
    release.release()
    await rejected
    await retirement
    expect(endedEarly).toBe(false)
    expect(disk.get(key)).toBeUndefined()
    expect(disk.stats().bytes).toBe(0)
    expect(appEntries(disk.directory)).toEqual([])
  })

  it.each([false, true])('clear closes owned readers before unlinking, including pending opens (opened=%s)', async (opened) => {
    const disk = makeDisk()
    const key = await put(disk, 'reader', 'complete')
    const stream = disk.open(disk.get(key)!)
    if (opened) await new Promise<void>((resolve) => stream.once('open', () => resolve()))
    await disk.clear()
    expect(stream.closed).toBe(true)
    expect(disk.get(key)).toBeUndefined()
    expect(disk.stats().bytes).toBe(0)
    expect(appEntries(disk.directory)).toEqual([])
  })

  it('a failed append cannot later publish a partial file even without a declared length', async () => {
    const disk = makeDisk(4)
    const key = disk.key('session', 'failed-append')
    const writer = await disk.begin(key)
    await writer.append(Buffer.from('data'))
    await expect(writer.append(Buffer.from('extra'))).rejects.toBeInstanceOf(VideoCacheLimitedError)
    await expect(writer.commit()).rejects.toThrow('未完整')
    expect(disk.get(key)).toBeUndefined()
    expect(appEntries(disk.directory)).toEqual([])
  })

  it('validates that externally removed files cannot be reported complete', async () => {
    const disk = makeDisk()
    const key = await put(disk, 'resource', 'data')
    rmSync(disk.get(key)!.path)
    expect(disk.get(key)).toBeUndefined()
    expect(disk.stats().bytes).toBe(0)
    writeFileSync(join(disk.directory, 'unrelated.txt'), 'preserve')
    await disk.clear()
    expect(readFileSync(join(disk.directory, 'unrelated.txt')).toString()).toBe('preserve')
  })

  it('clear sweeps legacy uppercase .CACHE.tmp artifacts without touching unrelated files', async () => {
    const disk = makeDisk()
    const legacy = join(disk.directory, `${'a'.repeat(64)}.${'b'.repeat(16)}.CACHE.tmp`)
    writeFileSync(legacy, 'partial')
    await disk.clear()
    expect(appEntries(disk.directory)).toEqual([])
  })
})
