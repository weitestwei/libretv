import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ContinuousSegmentPrefetcher, type PrefetchFetcher, type PrefetchResult } from './prefetch'
import { VideoCacheDisk } from './video-cache-disk'
import type { HlsCachePlaylist } from './m3u8'

const CTX = { referer: 'https://source.test/', userAgent: 'agent', provenance: 'root-identity' }
const MEDIA = 'https://cdn.test/video/index.m3u8'
const SEG = (index: number): string => `https://cdn.test/video/${index}.ts`
const directories: string[] = []
const engines: ContinuousSegmentPrefetcher[] = []
afterEach(async () => {
  for (const engine of engines.splice(0)) {
    await engine.retire()
    await engine.disk.clear()
    expect(engine.disk.stats().bytes).toBe(0)
    // 杀软扫描时可能短暂生成同 key 的 .CACHE.tmp 影子文件；应用自己的 .part/.cache 必须为空。
    const leftovers = readdirSync(engine.disk.directory)
      .filter((name) => !/^[a-f0-9]{64}\.[a-f0-9]{16}\.CACHE\.tmp$/i.test(name))
    expect(leftovers).toEqual([])
  }
  // Windows 可能短暂占用已清空的目录；有限重试只处理临时目录删除，绝不掩盖残留文件。
  for (const directory of directories.splice(0)) removeEmptyDirectory(directory)
})

function removeEmptyDirectory(directory: string): void {
  try {
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  } catch (error) {
    // 杀软扫描可能短暂锁住空目录；只有确认目录内已无任何文件才允许留给系统清理。
    if ((error as NodeJS.ErrnoException).code !== 'EPERM' || !existsSync(directory)) throw error
    if (containsFiles(directory)) throw error
  }
}

function containsFiles(directory: string): boolean {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isFile() && !/^[a-f0-9]{64}\.[a-f0-9]{16}\.CACHE\.tmp$/i.test(entry.name)) return true
    if (entry.isDirectory() && containsFiles(join(directory, entry.name))) return true
  }
  return false
}
function fixture(count = 12, maxBytes = 1024) {
  const directory = mkdtempSync(join(tmpdir(), 'libretv-continuous-test-'))
  directories.push(directory)
  const disk = new VideoCacheDisk(directory, { maxBytes, reserveBytes: 0, availableBytes: () => 1e9 })
  const playlist: HlsCachePlaylist = {
    supported: true, endList: true, variants: [],
    segments: Array.from({ length: count }, (_, index) => ({ url: SEG(index), duration: 4, dependencies: [] }))
  }
  const calls: string[] = []
  const signals = new Map<string, AbortSignal>()
  const blocked = new Map<string, () => void>()
  const fetcher: PrefetchFetcher = async (url, _ctx, signal, _kind, storage) => {
    calls.push(url)
    signals.set(url, signal!)
    if (blocked.has(url)) await new Promise<void>((resolve) => blocked.set(url, resolve))
    if (signal?.aborted) return null
    const writer = await storage!.disk.begin(storage!.key, signal, 4, storage!.epoch)
    await writer.append(Buffer.from('data'))
    const file = await writer.commit()
    return { body: Buffer.alloc(0), file } satisfies PrefetchResult
  }
  const engine = new ContinuousSegmentPrefetcher(fetcher, disk, 2)
  engines.push(engine)
  engine.registerPlaylist(MEDIA, playlist, CTX)
  return { engine, playlist, disk, calls, blocked, signals }
}
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('continuous condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('ContinuousSegmentPrefetcher', () => {
  it('continues from resume position to ENDLIST without any additional hints or updates', async () => {
    const { engine, calls } = fixture(20)
    expect(calls).toEqual([])
    expect(engine.start('opaque', MEDIA, CTX, 17)).toBe(true)
    await until(() => engine.status('opaque').state === 'complete')
    expect(calls).toEqual(Array.from({ length: 16 }, (_, offset) => SEG(offset + 4)))
    expect(engine.status('opaque')).toEqual({
      state: 'complete', cachedUntil: 80, duration: 80, cachedSegments: 16, totalSegments: 20, cacheBytes: 64
    })
    expect(engine.get(SEG(4))?.body.length).toBe(0)
    expect(engine.get(SEG(4))?.file?.size).toBe(4)
  })

  it('counts only contiguous complete files together with each segment KEY/MAP dependencies', async () => {
    const { engine, playlist, blocked } = fixture(3)
    const key = 'https://cdn.test/video/key'
    playlist.segments[1].dependencies = [{ url: key, kind: 'key' }]
    engine.registerPlaylist(MEDIA, playlist, CTX)
    blocked.set(key, () => undefined)
    engine.start('opaque', MEDIA, CTX, 0)
    await until(() => Boolean(engine.get(SEG(2))))
    expect(engine.status('opaque')).toMatchObject({ state: 'downloading', cachedUntil: 4, cachedSegments: 2 })
    blocked.get(key)!()
    await until(() => engine.status('opaque').state === 'complete')
    expect(engine.status('opaque').cachedSegments).toBe(3)
  })

  it('seek prioritizes the new target, cancels old unfinished media and retains completed files', async () => {
    const { engine, blocked, calls, signals } = fixture(20)
    blocked.set(SEG(1), () => undefined)
    blocked.set(SEG(2), () => undefined)
    engine.start('opaque', MEDIA, CTX, 0)
    await until(() => Boolean(engine.get(SEG(0))) && calls.includes(SEG(2)))
    engine.update('opaque', 60)
    expect(signals.get(SEG(1))?.aborted).toBe(true)
    expect(signals.get(SEG(2))?.aborted).toBe(true)
    expect(engine.get(SEG(0))?.file).toBeDefined()
    blocked.get(SEG(1))!()
    blocked.get(SEG(2))!()
    await until(() => engine.status('opaque').state === 'complete')
    expect(calls.at(3)).toBe(SEG(15))
    expect(engine.get(SEG(0))?.file).toBeDefined()
    expect(engine.get(SEG(1))).toBeUndefined()
  })

  it('pauses at budget without evicting future files; later playback progress reclaims played data and resumes', async () => {
    const { engine, calls, disk } = fixture(6, 8)
    engine.start('opaque', MEDIA, CTX, 0)
    await until(() => engine.status('opaque').state === 'limited' && engine.stats().inflight === 0)
    expect(engine.status('opaque')).toMatchObject({ cachedUntil: 8, cachedSegments: 2, cacheBytes: 8 })
    const before = calls.length
    expect(engine.update('opaque', 0).state).toBe('limited')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls.length).toBe(before)
    engine.update('opaque', 8)
    await until(() => Boolean(engine.get(SEG(2))) && Boolean(engine.get(SEG(3))))
    expect(engine.get(SEG(0))).toBeUndefined()
    expect(disk.stats().bytes).toBeLessThanOrEqual(8)
    engine.update('opaque', 16)
    await until(() => engine.status('opaque').state === 'complete')
    expect(engine.status('opaque').cachedUntil).toBe(24)
  })

  it('clear retains the session and subsequent update restores downloads; wrong stop cannot stop it', async () => {
    const { engine } = fixture(3)
    engine.start('opaque', MEDIA, CTX, 0)
    await until(() => engine.status('opaque').state === 'complete')
    await engine.clearFiles()
    expect(engine.status('opaque').cachedSegments).toBe(0)
    engine.stop('stale-id')
    engine.update('opaque', 4)
    await until(() => engine.status('opaque').state === 'complete')
    engine.stop('opaque')
    expect(engine.status('opaque').state).toBe('idle')
  })

  it('replacement sessions wait for canceled physical tasks and cannot adopt their old result', async () => {
    const { engine, blocked, calls, signals } = fixture(3)
    blocked.set(SEG(0), () => undefined)
    blocked.set(SEG(1), () => undefined)
    engine.start('old', MEDIA, CTX, 0)
    await until(() => calls.length === 2)
    engine.start('replacement', MEDIA, CTX, 0)
    expect(signals.get(SEG(0))?.aborted).toBe(true)
    expect(signals.get(SEG(1))?.aborted).toBe(true)
    expect(engine.waitInflight(SEG(0))).toBeUndefined()
    expect(engine.stats().inflight).toBe(2)
    blocked.get(SEG(0))!()
    blocked.delete(SEG(0))
    await until(() => engine.stats().inflight === 1)
    expect(calls).toHaveLength(2)
    blocked.get(SEG(1))!()
    blocked.delete(SEG(1))
    await until(() => engine.status('replacement').state === 'complete')
    expect(calls).toEqual([SEG(0), SEG(1), SEG(0), SEG(1), SEG(2)])
    expect(engine.status('old').state).toBe('idle')
  })

  it('retirement during clear cannot revive the engine when clear finishes', async () => {
    const { engine, calls } = fixture(3)
    engine.start('opaque', MEDIA, CTX, 0)
    await until(() => engine.status('opaque').state === 'complete')
    const clearing = engine.clearFiles()
    const retirement = engine.retire()
    await Promise.all([clearing, retirement])
    expect(engine.start('new', MEDIA, CTX, 0)).toBe(false)
    expect(calls).toHaveLength(3)
    expect(engine.stats().inflight).toBe(0)
    expect(engine.disk.stats().bytes).toBe(0)
  })

  it('isolates provenance, headers, grant and opaque playback session even for identical segment URLs', async () => {
    const { engine, calls } = fixture(2)
    engine.start('one', MEDIA, CTX, 0)
    await until(() => engine.status('one').state === 'complete')
    expect(engine.matchesContext(SEG(0), { ...CTX, provenance: 'forged' })).toBe(false)
    expect(engine.matchesContext(SEG(0), { ...CTX, userAgent: 'different' })).toBe(false)
    expect(engine.matchesContext(SEG(0), { ...CTX, localNetworkGrant: 'forged' })).toBe(false)
    engine.start('two', MEDIA, CTX, 0)
    expect(engine.status('two').cachedSegments).toBe(0)
    await until(() => engine.status('two').state === 'complete')
    expect(calls).toHaveLength(4)
  })
})
