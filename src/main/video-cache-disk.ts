import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, mkdirSync, readdirSync, statSync, statfsSync, unlinkSync } from 'node:fs'
import { open, rename, unlink, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { ReadStream } from 'node:fs'

export const DEFAULT_VIDEO_CACHE_BYTES = 4 * 1024 ** 3
export const VIDEO_CACHE_FREE_RESERVE = 512 * 1024 ** 2
/** 空间查询节流窗口：makeRoom/fits 每秒最多真正 statfsSync 一次，其余复用进程内缓存结果。 */
export const VIDEO_CACHE_FREE_SPACE_QUERY_MS = 1000

export class VideoCacheLimitedError extends Error {
  constructor(readonly requiredBytes = 1) { super('缓存空间不足'); this.name = 'VideoCacheLimitedError' }
}

/** 仅供主进程使用，不跨 IPC 传递。文件名不包含源地址、请求头或 token。 */
export interface VideoCacheFile {
  key: string
  path: string
  size: number
  contentType?: string
}

interface Entry extends VideoCacheFile { readers: number }
export interface VideoCacheWriter {
  append(chunk: Buffer): Promise<void>
  commit(contentType?: string): Promise<VideoCacheFile>
  abort(): Promise<void>
}

export class VideoCacheDisk {
  private entries = new Map<string, Entry>()
  private protectedKeys = new Set<string>()
  private writers = new Set<VideoCacheWriter>()
  private readers = new Set<ReadStream>()
  private clearing: Promise<void> | undefined
  private committedBytes = 0
  private reservedBytes = 0
  private writtenBytes = 0
  private epoch = 0
  private closed = false
  readonly directory: string
  maxBytes: number
  private readonly reserveBytes: number
  private readonly queryFreeSpace: () => number
  /** 上次真正查询空闲空间的时刻；窗口内直接复用 cachedFreeBytes。保守语义见 freeSpace()。 */
  private freeSpaceQueriedAt = 0
  private cachedFreeBytes = Number.POSITIVE_INFINITY

  constructor(directory: string, options: { maxBytes?: number; reserveBytes?: number; availableBytes?: () => number } = {}) {
    // 独占子目录；清理只触及本模块签名的文件，绝不递归删除调用者目录。
    this.directory = join(directory, 'segments-v1')
    this.maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes! > 0
      ? Math.floor(options.maxBytes!) : DEFAULT_VIDEO_CACHE_BYTES
    this.reserveBytes = options.reserveBytes ?? VIDEO_CACHE_FREE_RESERVE
    mkdirSync(this.directory, { recursive: true })
    this.queryFreeSpace = options.availableBytes ?? (() => {
      const stats = statfsSync(this.directory)
      return Number(stats.bavail) * Number(stats.bsize)
    })
    for (const name of readdirSync(this.directory)) {
      if (/^[a-f0-9]{64}\.[a-f0-9]{16}\.(?:part|cache\.tmp)$/i.test(name)) {
        try { unlinkSync(join(this.directory, name)) } catch { /* 下次再回收 */ }
      } else if (/^[a-f0-9]{64}(?:\.[a-f0-9]{16})?\.cache$/i.test(name)) {
        const path = join(this.directory, name)
        const stat = statSync(path)
        if (!stat.isFile()) continue
        this.entries.set(name.slice(0, 64), { key: name.slice(0, 64), path, size: stat.size, readers: 0 })
        this.committedBytes += stat.size
      }
    }
    this.makeRoom(0)
  }

  key(namespace: string, url: string): string {
    return createHash('sha256').update(JSON.stringify([namespace, url])).digest('hex')
  }

  get writeEpoch(): number { return this.epoch }

  protect(keys: Iterable<string>): void { this.protectedKeys = new Set(keys) }

  get(key: string): VideoCacheFile | undefined {
    if (this.closed || this.clearing) return undefined
    const entry = this.entries.get(key)
    if (!entry) return undefined
    try {
      const stat = statSync(entry.path)
      if (!stat.isFile() || stat.size !== entry.size || entry.size === 0) throw new Error('incomplete')
    } catch {
      this.entries.delete(key)
      this.committedBytes -= entry.size
      return undefined
    }
    return entry
  }

  stats(): { bytes: number } {
    for (const key of this.entries.keys()) this.get(key)
    return { bytes: this.committedBytes }
  }

  open(file: VideoCacheFile, range?: { start: number; end: number }): ReadStream {
    const entry = this.entries.get(file.key)
    if (!entry || entry.path !== file.path || !this.get(file.key)) throw new Error('缓存文件不可用')
    entry.readers += 1
    const stream = createReadStream(entry.path, range)
    this.readers.add(stream)
    stream.once('close', () => { entry.readers -= 1; this.readers.delete(stream) })
    return stream
  }

  async begin(key: string, signal?: AbortSignal, expectedBytes?: number, epoch = this.epoch): Promise<VideoCacheWriter> {
    if (this.closed || this.clearing || epoch !== this.epoch || signal?.aborted) throw new Error('缓存写入已取消')
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('无效缓存标识')
    if (expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0)) {
      throw new Error('无效缓存长度')
    }
    if (!this.makeRoom(expectedBytes ?? 1)) throw new VideoCacheLimitedError(expectedBytes ?? 1)
    const temporary = join(this.directory, `${key}.${randomBytes(8).toString('hex')}.part`)
    const destination = temporary.replace(/\.part$/, '.cache')
    let reserved = expectedBytes ?? 0
    this.reservedBytes += reserved
    let handle: FileHandle | undefined
    let created = false
    let moved = false
    let size = 0
    let ended = false
    let committing = false
    let released = false
    let disposal: Promise<void> | undefined
    const opening = open(temporary, 'wx').then((file) => { handle = file; created = true })
    let serial = opening.catch(() => undefined)
    const valid = (): boolean => !ended && !this.closed && epoch === this.epoch && !signal?.aborted
    const detach = (): void => {
      signal?.removeEventListener('abort', onAbort)
      this.writers.delete(writer)
    }
    const dispose = (): Promise<void> => {
      if (disposal) return disposal
      if (released) return Promise.resolve()
      released = true
      ended = true
      disposal = (async () => {
        const previous = handle
        handle = undefined
        await previous?.close().catch(() => undefined)
        if (created) await unlink(moved ? destination : temporary).catch(() => undefined)
        this.reservedBytes -= reserved
        this.writtenBytes -= size
        reserved = 0
        size = 0
        detach()
      })()
      return disposal
    }
    const writer: VideoCacheWriter = {
      append: (chunk) => {
        if (committing) return Promise.reject(new Error('缓存写入已结束'))
        const operation = serial.then(async () => {
          if (!valid()) throw new Error('缓存写入已取消')
          if (expectedBytes !== undefined && chunk.length > expectedBytes - size) throw new Error('缓存长度不匹配')
          const extra = Math.max(0, size + chunk.length - reserved)
          // 已预留字节也要检查实际磁盘空闲，避免外部写入挤占 512 MiB 保留空间。
          if (!this.makeRoom(extra)) throw new VideoCacheLimitedError(Math.max(extra, chunk.length))
          this.reservedBytes += extra
          reserved += extra
          let offset = 0
          while (offset < chunk.length) {
            const written = await handle!.write(chunk, offset, chunk.length - offset)
            if (written.bytesWritten === 0) throw new Error('缓存写入无进展')
            offset += written.bytesWritten
          }
          size += chunk.length
          this.writtenBytes += chunk.length
        }).catch(async (error: unknown) => { await dispose(); throw error })
        serial = operation.catch(() => undefined)
        return operation
      },
      commit: (contentType) => {
        if (committing) return Promise.reject(new Error('缓存写入已结束'))
        committing = true
        const operation = serial.then(async () => {
          if (!valid() || size === 0 || (expectedBytes !== undefined && size !== expectedBytes)) {
            throw new Error('缓存文件未完整接收')
          }
          await handle!.sync()
          await handle!.close()
          handle = undefined
          if (!valid()) throw new Error('缓存写入已取消')
          await rename(temporary, destination)
          moved = true
          if (!valid()) {
            // rename 后取消：必须把已落地的 .cache 一并删掉，否则 clear 后会残留半成品文件。
            await unlink(destination).catch(() => undefined)
            throw new Error('缓存写入已取消')
          }
          const previous = this.entries.get(key)
          if (previous) await unlink(previous.path).catch(() => undefined)
          if (!valid()) {
            await unlink(destination).catch(() => undefined)
            throw new Error('缓存写入已取消')
          }
          const entry: Entry = { key, path: destination, size, contentType, readers: 0 }
          this.entries.set(key, entry)
          this.committedBytes += size - (previous?.size ?? 0)
          this.reservedBytes -= reserved
          this.writtenBytes -= size
          reserved = 0
          released = true
          ended = true
          detach()
          return entry
        }).catch(async (error: unknown) => {
          if (released) throw error
          await dispose()
          throw error
        })
        // abort/clear 等待整个 sync/close/rename 事务，不能只等 append。
        serial = operation.then(() => undefined, () => undefined)
        return operation
      },
      abort: async () => { ended = true; await serial; await dispose() }
    }
    const onAbort = (): void => { void writer.abort() }
    // 在 open 完成前登记，退休/清理也必须等待仍在创建文件的任务。
    this.writers.add(writer)
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await opening
      if (!valid()) throw new Error('缓存写入已取消')
      return writer
    } catch (error) {
      await writer.abort()
      throw error
    }
  }

  clear(): Promise<void> {
    if (this.clearing) return this.clearing
    const writers = this.retireWriters()
    const readers = this.drainReaders()
    this.protectedKeys.clear()
    const operation = (async () => {
      await Promise.all([writers, readers])
      for (const [key, entry] of this.entries) {
        try {
          await unlink(entry.path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        this.entries.delete(key)
        this.committedBytes -= entry.size
      }
      // 回收已退休写入可能遗留的临时文件（含历史 .CACHE.tmp 命名残留），只碰本目录签名文件。
      try {
        for (const name of readdirSync(this.directory)) {
          if (/^[a-f0-9]{64}\.[a-f0-9]{16}\.(?:part|cache\.tmp)$/i.test(name)) {
            for (let attempt = 0; attempt < 3; attempt++) {
              try { await unlink(join(this.directory, name)); break } catch { /* Windows 短暂占用时有限重试 */ }
            }
          }
        }
      } catch { /* 目录不存在时视为已清空 */ }
    })()
    const promise = operation.finally(() => { if (this.clearing === promise) this.clearing = undefined })
    this.clearing = promise
    return promise
  }

  retireWriters(): Promise<void> {
    this.epoch += 1
    return Promise.all([...this.writers].map((writer) => writer.abort())).then(() => undefined)
  }

  close(): Promise<void> {
    this.closed = true
    return Promise.all([this.retireWriters(), this.drainReaders()]).then(() => undefined)
  }

  canWrite(bytes = 1): boolean { return !this.closed && !this.clearing && this.makeRoom(bytes) }

  /**
   * 节流的空闲空间查询：窗口内（1000ms）复用上次结果，不再每次 statfsSync。
   * 缓存结果可能过期：过期后仍可能误判空间不足而拒绝写入——这是可接受的保守行为
   * （拒绝写入优于写爆磁盘、侵占 512 MiB 保留空间）；空间真正恢复后下一个窗口即可重试。
   * 查询本身抛错时沿用原语义：由 makeRoom 的 fits() catch 视为空间不足。
   */
  private freeSpace(): number {
    const now = Date.now()
    if (now - this.freeSpaceQueriedAt < VIDEO_CACHE_FREE_SPACE_QUERY_MS) return this.cachedFreeBytes
    const free = this.queryFreeSpace()
    this.cachedFreeBytes = free
    this.freeSpaceQueriedAt = now
    return free
  }

  private drainReaders(): Promise<void> {
    return Promise.all([...this.readers].map((stream) => new Promise<void>((resolve) => {
      if (stream.closed) { resolve(); return }
      stream.once('close', resolve)
      stream.destroy()
    }))).then(() => undefined)
  }

  private makeRoom(extra: number): boolean {
    const fits = (): boolean => {
      try {
        return this.committedBytes + this.reservedBytes + extra <= this.maxBytes &&
          this.freeSpace() - Math.max(0, this.reservedBytes - this.writtenBytes) - extra >= this.reserveBytes
      } catch { return false }
    }
    if (fits()) return true
    // 只有已播/旧会话文件可回收；当前与前方完整缓存不得为后台下载让位。
    for (const [key, entry] of this.entries) {
      if (entry.readers > 0 || this.protectedKeys.has(key)) continue
      try {
        unlinkSync(entry.path)
        this.entries.delete(key)
        this.committedBytes -= entry.size
      } catch { continue }
      if (fits()) return true
    }
    return fits()
  }
}
