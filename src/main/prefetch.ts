/**
 * HLS 分片预取缓存
 *
 * 背景（实测数据）：
 *  - 很多源站 CDN 按「单连接」限速且吞吐抖动大：
 *    光速资源 4.1Mbps 的流单连接只能跑出 2.3~4.2Mbps，偶发 3~10s 的慢分片；
 *    魔都资源更极端，单连接 1.1Mbps，3 条连接并发才能到 4.8Mbps。
 *  - 播放器（hls.js）默认沿单连接按需串行拉片，CDN 每抖一下，进度条就卡一下。
 *
 * 解决：播放器请求第 N 片时，后台并行预取 N+1..N+AHEAD 片缓存到内存。
 * 抖动由后台预取吸收；播放器要下一片时直接命中内存，几乎零等待。
 * 慢分片在后台慢慢重试也不影响正在播放的画面（这 3 片就是缓冲余量）。
 *
 * 正确性约束：只对 VOD 播放列表启用（含 #EXT-X-ENDLIST 或 PLAYLIST-TYPE:VOD）。
 * 直播分片 URL 变化快、且可能复用路径，缓存有放送错内容的正确性风险，一律不缓存。
 *
 * 辅助资源：EXT-X-KEY / EXT-X-MAP 不进入媒体时间轴索引，但会优先预取并缓存；
 * seek 取消媒体窗口时不会中止它们。
 */

import type { VideoCacheStatus } from '../shared/types'
import type { HlsCachePlaylist, HlsCacheSegment } from './m3u8'
import { VideoCacheDisk, VideoCacheLimitedError, type VideoCacheFile } from './video-cache-disk'

export interface PrefetchContext {
  referer?: string
  userAgent?: string
  localNetworkGrant?: string
  provenance?: string
  adFilter?: boolean
}

export interface PrefetchResult {
  body: Buffer
  contentType?: string
  file?: VideoCacheFile
}

export interface PrefetchStorage { disk: VideoCacheDisk; key: string; epoch: number }

export type PrefetchAuxiliaryKind = 'key' | 'map'

export interface PrefetchAuxiliary {
  url: string
  kind: PrefetchAuxiliaryKind
}

export type PrefetchFetcher = (
  url: string,
  ctx: PrefetchContext,
  signal?: AbortSignal,
  auxiliary?: PrefetchAuxiliaryKind,
  storage?: PrefetchStorage
) => Promise<PrefetchResult | null>

interface Session {
  mediaUrl: string
  /** 播放列表里按顺序出现的分片绝对地址 */
  uris: string[]
  /** 每个分片的时长（秒），用于按时间秒数定位分片 */
  durations: number[]
  index: Map<string, number>
  /** 解密 key / init 段等辅助资源；与媒体时间轴分离，避免影响 seek 定位 */
  aux: Map<string, PrefetchAuxiliaryKind>
  ctx: PrefetchContext
  updatedAt: number
  /** 最近一次播放器请求/预取提示的分片下标，用于识别 seek 跳转 */
  lastHintIndex?: number
}

interface CacheEntry {
  body: Buffer
  contentType?: string
}

export interface PrefetcherOptions {
  /** 内存缓存上限（字节） */
  maxCacheBytes?: number
  /** 单个分片缓存上限（超过的不缓存，防异常大文件） */
  maxSegmentBytes?: number
  /** 预取前方片数（默认 5，约 40~75 秒缓冲，够吸收源站抖动） */
  ahead?: number
  /** 预取并发上限（默认 3：实测 3 条连接可绕开多数 CDN 的单连接限速，又不至于抢走播放器当前片的带宽） */
  maxConcurrent?: number
}

const DEFAULTS = {
  maxCacheBytes: 96 * 1024 * 1024,
  maxSegmentBytes: 24 * 1024 * 1024,
  ahead: 5,
  maxConcurrent: 3
}

/** 单个播放列表最多预取多少个辅助资源（key 轮换/重复 init 去重后通常远小于此值） */
const MAX_AUXILIARY_URLS = 16

export class SegmentPrefetcher {
  private sessions = new Map<string, Session>()
  private cache = new Map<string, CacheEntry>()
  private cacheBytes = 0
  private inflight = new Set<string>()
  private inflightPromises = new Map<string, Promise<PrefetchResult | null>>()
  /** 每次预取请求的唯一 token：跳转中止后旧 promise 的 finally 不会误删新任务 */
  private inflightToken = new Map<string, number>()
  private inflightControllers = new Map<string, AbortController>()
  private requestSeq = 0
  private pending = new Map<string, PrefetchContext>()
  /** key/init 优先队列：seek 清空媒体窗口时不受影响 */
  private auxPending = new Map<string, { ctx: PrefetchContext; kind: PrefetchAuxiliaryKind }>()
  private auxInflight = new Set<string>()
  private generation = 0
  private readonly opts: Required<PrefetcherOptions>
  private readonly fetchFn: PrefetchFetcher

  constructor(fetchFn: PrefetchFetcher, opts: PrefetcherOptions = {}) {
    this.fetchFn = fetchFn
    this.opts = { ...DEFAULTS, ...opts }
  }

  /**
   * 播放列表改写完成后登记分片表。
   * @param isVod 必须为 VOD（有 ENDLIST / PLAYLIST-TYPE:VOD）才启用
   */
  register(
    mediaUrl: string,
    uris: string[],
    isVod: boolean,
    ctx: PrefetchContext,
    durations: number[] = [],
    auxiliary: readonly PrefetchAuxiliary[] = []
  ): void {
    if (!isVod || uris.length === 0) return
    const aux = new Map<string, PrefetchAuxiliaryKind>()
    for (const item of auxiliary) {
      if (aux.size >= MAX_AUXILIARY_URLS) break
      if (!aux.has(item.url)) aux.set(item.url, item.kind)
    }
    const existing = this.sessions.get(mediaUrl)
    if (
      existing &&
      existing.uris.length === uris.length &&
      existing.uris.every((uri, index) => uri === uris[index]) &&
      existing.ctx.referer === ctx.referer &&
      existing.ctx.userAgent === ctx.userAgent &&
      this.sameAux(existing.aux, aux)
    ) {
      // hls.js 刷新列表或重新选择同一清晰度时会重复登记，不能丢弃已下载的缓冲。
      existing.updatedAt = Date.now()
      return
    }
    const index = new Map<string, number>()
    uris.forEach((u, i) => index.set(u, i))
    this.generation += 1
    const sameGroup = [...this.sessions.values()].some((session) => this.sameMediaGroup(session.mediaUrl, mediaUrl))
    if (!sameGroup || [...this.sessions.values()].some((session) => !this.sameContext(session.ctx, ctx))) {
      // 换集/换源可能复用相同 URL，但请求头和字节内容已经不同，必须隔离。
      this.cache.clear()
      this.cacheBytes = 0
      this.pending.clear()
      this.auxPending.clear()
      this.abortInflight(true)
      this.sessions.clear()
    }
    // 同一媒体目录下的清晰度列表只新增会话，不清空旧清晰度已下载的分片。
    this.sessions.set(mediaUrl, {
      mediaUrl,
      uris,
      durations: durations.length === uris.length ? durations : [],
      index,
      aux,
      ctx,
      updatedAt: Date.now()
    })
    // 播放器先请求实际起播分片，再从 hint() 向前推进预取窗口；
    // 不在这里盲目下载 0..3，避免续播/跳转时抢占当前分片的带宽。
    // key/init 等辅助资源不占媒体时间轴，登记后优先拉取。
    while (this.sessions.size > 4) {
      let oldest: Session | null = null
      for (const s of this.sessions.values()) {
        if (!oldest || s.updatedAt < oldest.updatedAt) oldest = s
      }
      if (oldest) {
        this.sessions.delete(oldest.mediaUrl)
        for (const url of oldest.aux.keys()) this.auxPending.delete(url)
      }
    }
    for (const [url, kind] of aux) {
      if (!this.cache.has(url) && !this.inflight.has(url)) this.auxPending.set(url, { ctx, kind })
    }
    this.pump()
  }

  /** URL 是否属于某个已登记的 VOD 播放列表（媒体分片或 key/init 辅助资源） */
  isKnownSegment(url: string): boolean {
    return this.findSession(url) !== undefined
  }

  /** 辅助资源类型；普通媒体分片返回 undefined */
  auxKind(url: string): PrefetchAuxiliaryKind | undefined {
    for (const session of this.sessions.values()) {
      const kind = session.aux.get(url)
      if (kind) return kind
    }
    return undefined
  }

  /** 读缓存（LRU 触达） */
  get(url: string): PrefetchResult | undefined {
    const entry = this.cache.get(url)
    if (!entry) return undefined
    this.cache.delete(url)
    this.cache.set(url, entry)
    return entry
  }

  /**
   * 若该分片正在预取中，返回其完成 Promise（调用方可等待同一次下载，避免重复拉流）；
   * 否则返回 undefined。返回的结果同时写入缓存。
   */
  waitInflight(url: string): Promise<PrefetchResult | null> | undefined {
    return this.inflightPromises.get(url)
  }

  /** 播放器将直接接收该分片：取消重复的后台预取，但等旧任务收尾后才允许新任务。 */
  cancelInflight(url: string): void {
    this.pending.delete(url)
    this.auxPending.delete(url)
    this.inflightControllers.get(url)?.abort()
  }

  /** 播放器要自己直接拉这个分片时，撤销它的后台排队，避免双份流量 */
  dropPending(url: string): void {
    this.pending.delete(url)
    this.auxPending.delete(url)
  }

  /**
   * 拖动进度条预热：按秒定位目标分片，立即清空旧窗口并优先拉取「目标片 + 其后若干片」。
   * 这样松手时播放器请求目标分片大概率已经命中缓存，不必等源站。
   * 只在已登记 VOD 会话时生效；找不到对应分片（时长信息缺失）则不处理。
   */
  warmForTime(mediaUrl: string, positionSeconds: number, ahead = 3): boolean {
    const session = this.sessions.get(mediaUrl)
    if (!session || session.durations.length === 0) return false
    const target = Math.max(0, positionSeconds)
    // 累积时长定位：找到区间 [start, end) 包含目标时间的分片
    let elapsed = 0
    let hitIndex = session.uris.length - 1
    for (let i = 0; i < session.durations.length; i++) {
      elapsed += session.durations[i]
      if (target < elapsed) {
        hitIndex = i
        break
      }
    }
    // 与当前播放位置跨度很大时说明是真正的 seek，旧窗口的下载已经没有价值
    const previous = session.lastHintIndex
    session.lastHintIndex = hitIndex
    session.updatedAt = Date.now()
    if (previous === undefined || Math.abs(hitIndex - previous) > this.opts.ahead) {
      this.pending.clear()
      // seek 只放弃媒体窗口；key/init 仍在下载时继续完成，避免起播前又回源。
      this.abortInflight(false)
    }
    // 目标分片本身也要拉：松手瞬间即可命中，不需要再等一轮源站往返
    const end = Math.min(hitIndex + ahead, session.uris.length - 1)
    for (let i = hitIndex; i <= end; i++) {
      const uri = session.uris[i]
      if (this.cache.has(uri) || this.inflight.has(uri)) continue
      this.pending.set(uri, session.ctx)
    }
    this.pump()
    return true
  }

  /** 写缓存（含逐出） */
  put(url: string, body: Buffer, contentType?: string): void {
    if (body.length === 0 || body.length > this.opts.maxSegmentBytes) return
    const existing = this.cache.get(url)
    if (existing) this.cacheBytes -= existing.body.length
    this.cache.set(url, { body, contentType })
    this.cacheBytes += body.length
    while (this.cacheBytes > this.opts.maxCacheBytes) {
      const firstKey = this.cache.keys().next().value as string | undefined
      if (firstKey === undefined) break
      const first = this.cache.get(firstKey)
      this.cache.delete(firstKey)
      if (first) this.cacheBytes -= first.body.length
    }
  }

  /**
   * 播放器直接请求某个分片时调用（可能是 seek）。
   * 大跨度跳转说明旧位置的预取已经没用了：立刻清空排队并中止在途下载，
   * 把并发槽和带宽全部让给目标分片，避免跳转后还跟旧位置的预取抢带宽。
   */
  onPlayerRequest(url: string): void {
    const session = this.findSession(url)
    if (!session) return
    const index = session.index.get(url)
    if (index === undefined) return
    const previous = session.lastHintIndex
    session.lastHintIndex = index
    if (previous !== undefined && Math.abs(index - previous) > this.opts.ahead) {
      this.pending.clear()
      this.abortInflight(false)
    }
  }

  /**
   * 播放器开始拉第 N 片 → 触发当前片与其后 AHEAD 片的预取；
   * 返回该 URL 命中的会话（供调用方读取上下文），未命中返回 undefined。
   */
  hint(url: string, includeCurrent = true): void {
    const session = this.findSession(url)
    if (!session) return
    const start = session.index.get(url)
    if (start === undefined) return
    session.updatedAt = Date.now()
    const previous = session.lastHintIndex
    session.lastHintIndex = start
    // 兜底：调用方没走 onPlayerRequest（例如直接 hint 跳转）时同样放弃旧窗口
    if (previous !== undefined && Math.abs(start - previous) > this.opts.ahead) {
      this.pending.clear()
      this.abortInflight(false)
    }
    const from = includeCurrent ? start : start + 1
    for (let i = from; i <= start + this.opts.ahead && i < session.uris.length; i++) {
      const next = session.uris[i]
      if (this.cache.has(next) || this.inflight.has(next)) continue
      this.pending.set(next, session.ctx)
    }
    this.pump()
  }

  clear(): void {
    this.generation += 1
    this.sessions.clear()
    this.cache.clear()
    this.pending.clear()
    this.auxPending.clear()
    this.cacheBytes = 0
    // 中止所有在途下载（含辅助资源），并用 generation 防止旧结果回写
    this.abortInflight(true)
  }

  stats(): { sessions: number; cachedSegments: number; cacheBytes: number; inflight: number } {
    return {
      sessions: this.sessions.size,
      cachedSegments: this.cache.size,
      cacheBytes: this.cacheBytes,
      inflight: this.inflight.size
    }
  }

  private findSession(url: string): Session | undefined {
    for (const s of this.sessions.values()) {
      if (s.index.has(url) || s.aux.has(url)) return s
    }
    return undefined
  }

  private sameAux(first: Map<string, PrefetchAuxiliaryKind>, second: Map<string, PrefetchAuxiliaryKind>): boolean {
    if (first.size !== second.size) return false
    for (const [url, kind] of first) {
      if (second.get(url) !== kind) return false
    }
    return true
  }

  private sameContext(first: PrefetchContext, second: PrefetchContext): boolean {
    return first.referer === second.referer && first.userAgent === second.userAgent
  }

  private sameMediaGroup(first: string, second: string): boolean {
    try {
      const firstUrl = new URL(first)
      const secondUrl = new URL(second)
      const directory = (url: URL): string => url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1)
      return firstUrl.origin === secondUrl.origin && directory(firstUrl) === directory(secondUrl)
    } catch {
      return false
    }
  }

  private pump(): void {
    while (this.inflight.size < this.opts.maxConcurrent) {
      // key/init 优先：它们通常只有几 KB~几 MB，却是首帧解密/初始化的前置依赖。
      let url: string
      let ctx: PrefetchContext
      let auxiliary: PrefetchAuxiliaryKind | undefined
      if (this.auxPending.size > 0) {
        const entry = this.auxPending.entries().next().value as
          | [string, { ctx: PrefetchContext; kind: PrefetchAuxiliaryKind }]
          | undefined
        if (!entry) return
        url = entry[0]
        ctx = entry[1].ctx
        auxiliary = entry[1].kind
        this.auxPending.delete(url)
      } else {
        const entry = this.pending.entries().next().value as [string, PrefetchContext] | undefined
        if (!entry) return
        url = entry[0]
        ctx = entry[1]
        this.pending.delete(url)
      }
      if (this.cache.has(url) || this.inflight.has(url)) continue
      // 会话已被替换（换集）则跳过，避免浪费带宽
      if (!this.isKnownSegment(url)) continue
      this.inflight.add(url)
      if (auxiliary) this.auxInflight.add(url)
      const requestGeneration = this.generation
      const token = ++this.requestSeq
      this.inflightToken.set(url, token)
      const controller = new AbortController()
      this.inflightControllers.set(url, controller)
      let promise: Promise<PrefetchResult | null>
      try {
        promise = this.fetchFn(url, ctx, controller.signal, auxiliary)
          .then((result) => {
            if (requestGeneration === this.generation && !controller.signal.aborted && result && result.body.length > 0) {
              this.put(url, result.body, result.contentType)
            }
            return result
          })
          .catch(() => null)
          .finally(() => {
            if (this.inflightToken.get(url) === token) {
              this.inflight.delete(url)
              this.auxInflight.delete(url)
              this.inflightPromises.delete(url)
              this.inflightToken.delete(url)
              this.inflightControllers.delete(url)
            }
            this.pump()
          })
      } catch {
        // fetcher 同步抛错（不应发生的编程错误）：清理后继续
        this.inflight.delete(url)
        this.auxInflight.delete(url)
        this.inflightToken.delete(url)
        this.inflightControllers.delete(url)
        continue
      }
      this.inflightPromises.set(url, promise)
    }
  }

  /** 中止在途预取并清理对应 bookkeeping；seek 时保留仍在下载的 key/init。 */
  private abortInflight(includeAuxiliary: boolean): void {
    for (const [url, controller] of [...this.inflightControllers]) {
      if (!includeAuxiliary && this.auxInflight.has(url)) continue
      try {
        controller.abort()
      } catch {
        /* ignore */
      }
      this.inflightControllers.delete(url)
      this.inflight.delete(url)
      this.auxInflight.delete(url)
      this.inflightPromises.delete(url)
      this.inflightToken.delete(url)
    }
  }
}

export function idleVideoCacheStatus(): VideoCacheStatus {
  return { state: 'idle', cachedUntil: 0, duration: 0, cachedSegments: 0, totalSegments: 0, cacheBytes: 0 }
}

interface ContinuousPlaylist {
  mediaUrl: string
  segments: HlsCacheSegment[]
  ctx: PrefetchContext
}
interface ContinuousPlayback {
  id: string
  playlist: ContinuousPlaylist
  position: number
  index: number
  namespace: string
}
interface ContinuousJob {
  controller: AbortController
  promise: Promise<PrefetchResult | null>
  auxiliary?: PrefetchAuxiliaryKind
}

/**
 * 预取窗口（秒）：只补到距当前播放位置 600 秒（10 分钟内容时长）内的分片，超出不补；seek 后窗口跟随新位置。
 * 来源：双端统一的刹车/窗口语义（任务约定值）；Android ContinuousSegmentPrefetcher.kt 有同名常量，保持一致。
 */
export const PREFETCH_WINDOW_SECONDS = 600

/** 正式磁盘模式。候选从当前位置延伸到 ENDLIST，完成一片即自行补位，不依赖播放器 hint。 */
export class ContinuousSegmentPrefetcher extends SegmentPrefetcher {
  private playlists = new Map<string, ContinuousPlaylist>()
  private playback: ContinuousPlayback | undefined
  private jobs = new Map<string, ContinuousJob>()
  private external = new Set<string>()
  private failures = new Map<string, { attempts: number; next: number }>()
  private limited = false
  private limitedBytes = 1
  private priorityIndex: number | undefined
  private failed = false
  private paused = false
  private cleared = false
  private retired = false
  private clearing: Promise<void> | undefined
  private resumeAfter = 0
  private wakeTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * 增量状态计数（替代 status() 每 2 秒对整片逐个 disk.get/statSync）：
   * trackReady 是已完成分片下标集合（URL/依赖全部齐全才入集）；trackSegments = 集大小；
   * trackBytes 是集内各文件（按 key 去重）字节数之和。写入完成时入集、淘汰/清理/register 时重建。
   * 外部删除文件不会被即时感知（旧实现每次 statSync 能发现），但计数仅供 UI 状态展示，
   * 实际播放仍走 disk.get/open 校验，不影响缓存正确性。
   */
  private trackReady = new Set<number>()
  private trackBytes = 0
  private readonly backgroundFetch: PrefetchFetcher
  readonly disk: VideoCacheDisk

  constructor(fetcher: PrefetchFetcher, disk: VideoCacheDisk, private concurrent = 2) {
    super(fetcher)
    this.backgroundFetch = fetcher
    this.disk = disk
  }

  private identity(ctx: PrefetchContext): string {
    return JSON.stringify([ctx.provenance, ctx.referer, ctx.userAgent, ctx.localNetworkGrant, Boolean(ctx.adFilter)])
  }

  private playlistKey(mediaUrl: string, ctx: PrefetchContext): string { return `${this.identity(ctx)}\n${mediaUrl}` }

  registerPlaylist(mediaUrl: string, analysis: HlsCachePlaylist, ctx: PrefetchContext): void {
    if (!analysis.supported || !analysis.endList || analysis.segments.length === 0) return
    const key = this.playlistKey(mediaUrl, ctx)
    const playlist: ContinuousPlaylist = { mediaUrl, segments: analysis.segments, ctx: { ...ctx } }
    const old = this.playlists.get(key)
    if (old && JSON.stringify(old.segments) === JSON.stringify(playlist.segments)) return
    this.playlists.set(key, playlist)
    while (this.playlists.size > 32) this.playlists.delete(this.playlists.keys().next().value!)
    // 同一签发身份的列表内容发生变化时退休旧字节，避免沿用可复用路径。
    if (this.playback && this.playlistKey(this.playback.playlist.mediaUrl, this.playback.playlist.ctx) === key) {
      const { id, position } = this.playback
      this.stop(id)
      this.start(id, mediaUrl, ctx, position)
    }
  }

  override register(mediaUrl: string, uris: string[], isVod: boolean, ctx: PrefetchContext,
    durations: number[] = [], auxiliary: readonly PrefetchAuxiliary[] = []): void {
    this.registerPlaylist(mediaUrl, {
      supported: isVod && durations.length === uris.length && durations.every((duration) => Number.isFinite(duration) && duration > 0),
      endList: isVod, variants: [],
      segments: uris.map((url, index) => ({ url, duration: durations[index], dependencies: [...auxiliary] }))
    }, ctx)
  }

  hasPlaylist(mediaUrl: string, ctx: PrefetchContext): boolean { return this.playlists.has(this.playlistKey(mediaUrl, ctx)) }

  start(id: string, mediaUrl: string, ctx: PrefetchContext, position: number): boolean {
    const playlist = this.playlists.get(this.playlistKey(mediaUrl, ctx))
    if (!playlist || this.retired) return false
    this.stop(this.playback?.id ?? '')
    this.playback = {
      id, playlist, position, index: this.indexAt(playlist, position),
      namespace: this.disk.key(JSON.stringify([id, this.identity(ctx), mediaUrl, playlist.segments]), '')
    }
    this.limited = false
    this.failed = false
    this.cleared = false
    this.rebuildTracking()
    this.protectUpcoming()
    this.fill()
    return true
  }

  activeMediaUrl(): string | undefined { return this.playback?.playlist.mediaUrl }

  /**
   * 刹车开关：暂停时 fill() 不再补位新分片（已在途的单片允许下载完，不 cancel），恢复播放自动续补。
   * update() 的可选 paused 只是顺带同步该开关；不传则保持当前值，不改变既有 update(id, position) 调用形状。
   */
  setPaused(paused: boolean): void {
    this.paused = paused
    if (!paused) this.fill()
  }

  update(id: string, position: number, paused?: boolean): VideoCacheStatus {
    const playback = this.playback
    if (!playback || playback.id !== id || !Number.isFinite(position) || position < 0) return idleVideoCacheStatus()
    if (paused !== undefined) this.paused = paused
    const index = this.indexAt(playback.playlist, position)
    const seek = Math.abs(index - playback.index) > 1
    if (seek) this.cancelMedia(index)
    this.priorityIndex = undefined
    playback.position = position
    playback.index = index
    this.cleared = false
    this.protectUpcoming()
    if (this.limited && this.disk.canWrite(this.limitedBytes)) this.limited = false
    // 失败终态只允许由 seek（位置大跳）清零重试；播放位置正常推进不再自动清，避免无限重试循环。
    if (this.failed && seek) {
      this.failed = false
      this.failures.clear()
    }
    // 淘汰可能在两次 update 之间发生（makeRoom 回收已播文件）：重建一次计数再对外报告。
    this.rebuildTracking()
    this.fill()
    return this.status(id)
  }

  status(id: string): VideoCacheStatus {
    const playback = this.playback
    if (!playback || playback.id !== id) return idleVideoCacheStatus()
    // 清空后不伪造“下载中”：等播放器下一次 update 再恢复缓存。
    if (this.cleared) return idleVideoCacheStatus()
    const { segments } = playback.playlist
    // 增量计数：直接读内存集合推导连续终点，不再逐片 disk.get/statSync。
    // duration 仍需遍历 segments（纯内存加法，无 IO）；cachedSegments/cacheBytes 读增量值。
    let duration = 0
    let cachedUntil = 0
    for (let index = 0; index < segments.length; index++) {
      duration += segments[index].duration
      if (index >= playback.index && this.trackReady.has(index)) cachedUntil = duration
      else if (index >= playback.index) break
    }
    const complete = cachedUntil === duration
    return {
      state: complete ? 'complete' : this.limited ? 'limited' : this.failed ? 'error' : 'downloading',
      cachedUntil, duration, cachedSegments: this.trackReady.size, totalSegments: segments.length, cacheBytes: this.trackBytes,
      ...(this.failed && !complete ? { error: '缓存下载失败，可稍后重试' } : {})
    }
  }

  stop(id: string): void {
    if (!this.playback || this.playback.id !== id) return
    this.playback = undefined
    this.priorityIndex = undefined
    this.cleared = false
    this.trackReady.clear()
    this.trackBytes = 0
    this.cancelAll()
    this.external.clear()
    this.failures.clear()
    this.disk.protect([])
  }

  /** 清理保留 opaque 会话及列表，后续 update 恢复；期间禁止迟到任务重新排队。 */
  clearFiles(): Promise<void> {
    if (this.clearing) return this.clearing
    this.cancelAll()
    this.external.clear()
    this.failures.clear()
    const operation = (async () => {
      await Promise.allSettled([...this.jobs.values()].map((job) => job.promise))
      await this.disk.clear()
      this.trackReady.clear()
      this.trackBytes = 0
      this.limited = false
      this.failed = false
      this.cleared = true
    })()
    const promise = operation.finally(() => {
      if (this.clearing === promise) this.clearing = undefined
      if (!this.retired) this.protectUpcoming()
    })
    this.clearing = promise
    return promise
  }

  override clear(): void {
    this.stop(this.playback?.id ?? '')
    this.playlists.clear()
    this.trackReady.clear()
    this.trackBytes = 0
    this.cancelAll()
  }

  async retire(): Promise<void> {
    this.retired = true
    this.clear()
    await Promise.allSettled([...this.jobs.values()].map((job) => job.promise))
    const delay = this.resumeAfter - Date.now()
    if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay))
  }

  matchesContext(url: string, ctx: PrefetchContext): boolean {
    const playback = this.playback
    if (!playback || !this.isKnownSegment(url)) return false
    const expected = playback.playlist.ctx
    // 跨 origin 的子项会永久丢弃 grant；它不能读同源 LAN 数据。
    const sameOrigin = new URL(playback.playlist.mediaUrl).origin === new URL(url).origin
    return ctx.provenance === expected.provenance && ctx.referer === expected.referer &&
      ctx.userAgent === expected.userAgent && Boolean(ctx.adFilter) === Boolean(expected.adFilter) &&
      ctx.localNetworkGrant === (sameOrigin ? expected.localNetworkGrant : undefined)
  }

  storageFor(url: string): PrefetchStorage | undefined {
    return this.playback && this.isKnownSegment(url)
      ? { disk: this.disk, key: this.cacheKey(url), epoch: this.disk.writeEpoch } : undefined
  }

  externalFinished(url: string, error?: unknown, storage?: PrefetchStorage): void {
    if (storage && (storage.epoch !== this.disk.writeEpoch || storage.key !== this.storageFor(url)?.key)) return
    this.external.delete(url)
    if (error instanceof VideoCacheLimitedError) { this.limited = true; this.limitedBytes = error.requiredBytes }
    // 前台捕获提交成功是增量计数的一次完成事件（与 fill 任务完成对称）。
    if (!error) this.trackComplete(url)
    else this.trackRebuildIfAllGone(url)
    if (this.playback) this.fill()
  }

  override isKnownSegment(url: string): boolean {
    return Boolean(this.playback?.playlist.segments.some((segment) => segment.url === url || segment.dependencies.some((dep) => dep.url === url)))
  }

  override auxKind(url: string): PrefetchAuxiliaryKind | undefined {
    for (const segment of this.playback?.playlist.segments ?? []) {
      const dependency = segment.dependencies.find((dep) => dep.url === url)
      if (dependency) return dependency.kind
    }
    return undefined
  }

  override get(url: string): PrefetchResult | undefined {
    if (!this.isKnownSegment(url)) return undefined
    const file = this.disk.get(this.cacheKey(url))
    return file ? { body: Buffer.alloc(0), contentType: file.contentType, file } : undefined
  }

  override waitInflight(url: string): Promise<PrefetchResult | null> | undefined {
    const job = this.jobs.get(url)
    return job && !job.controller.signal.aborted ? job.promise : undefined
  }
  override cancelInflight(url: string): void { this.external.add(url); this.jobs.get(url)?.controller.abort() }
  override dropPending(url: string): void { this.external.add(url) }
  override put(_url: string, _body: Buffer, _contentType?: string): void { /* 磁盘模式由流式 writer 原子提交 */ }

  override warmForTime(mediaUrl: string, position: number, _ahead = 3): boolean {
    if (!this.playback || mediaUrl !== this.playback.playlist.mediaUrl) return false
    this.update(this.playback.id, position)
    return true
  }

  override onPlayerRequest(url: string): void {
    const playback = this.playback
    if (!playback) return
    const index = playback.playlist.segments.findIndex((segment) => segment.url === url)
    if (index < 0) return
    if (Math.abs(index - playback.index) > 1) {
      this.cancelMedia(index)
      this.priorityIndex = index
    }
  }

  override hint(url: string, includeCurrent = true): void {
    if (!this.isKnownSegment(url)) return
    this.onPlayerRequest(url)
    if (!includeCurrent && !this.jobs.has(url) && !this.get(url)) this.external.add(url)
    this.fill()
  }

  override stats(): { sessions: number; cachedSegments: number; cacheBytes: number; inflight: number } {
    const status = this.playback ? this.status(this.playback.id) : idleVideoCacheStatus()
    return { sessions: this.playlists.size, cachedSegments: status.cachedSegments, cacheBytes: this.disk.stats().bytes, inflight: this.jobs.size }
  }

  private cacheKey(url: string): string { return this.disk.key(this.playback!.namespace, url) }

  /**
   * 全量重建增量计数（唯一允许全片 disk.get 的路径，调用点低频）：
   * start 注册新会话、update 对外报告前、单文件被回收后。
   */
  private rebuildTracking(): void {
    const playback = this.playback
    this.trackReady.clear()
    this.trackBytes = 0
    if (!playback) return
    const seen = new Set<string>()
    for (let index = 0; index < playback.playlist.segments.length; index++) {
      const segment = playback.playlist.segments[index]
      const urls = [segment.url, ...segment.dependencies.map((dependency) => dependency.url)]
      let ready = true
      for (const url of urls) {
        const key = this.cacheKey(url)
        const file = this.disk.get(key)
        if (!file) { ready = false; continue }
        if (!seen.has(key)) { seen.add(key); this.trackBytes += file.size }
      }
      if (ready) this.trackReady.add(index)
    }
  }

  /** 单文件刚提交完成：该分片本体齐全时才尝试入集（依赖未齐则等依赖完成时再试）。 */
  private trackComplete(url: string): void {
    const playback = this.playback
    if (!playback) return
    const { segments } = playback.playlist
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]
      const urls = [segment.url, ...segment.dependencies.map((dependency) => dependency.url)]
      if (!urls.includes(url) || this.trackReady.has(index)) continue
      let ready = true
      let bytes = 0
      const seen = new Set<string>()
      for (const item of urls) {
        const key = this.cacheKey(item)
        const file = this.disk.get(key)
        if (!file) { ready = false; break }
        if (!seen.has(key)) { seen.add(key); bytes += file.size }
      }
      if (ready) { this.trackReady.add(index); this.trackBytes += bytes }
    }
  }

  /** 单文件被淘汰/失效后：仅当它属于某已入集分片且确已消失时全量重建（低频路径）。 */
  private trackRebuildIfAllGone(url: string): void {
    const playback = this.playback
    if (!playback) return
    if (this.disk.get(this.cacheKey(url))) return
    const { segments } = playback.playlist
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]
      const urls = [segment.url, ...segment.dependencies.map((dependency) => dependency.url)]
      if (urls.includes(url) && this.trackReady.has(index)) { this.rebuildTracking(); return }
    }
  }

  private indexAt(playlist: ContinuousPlaylist, position: number): number {
    let elapsed = 0
    for (let index = 0; index < playlist.segments.length; index++) {
      elapsed += playlist.segments[index].duration
      if (position < elapsed) return index
    }
    return playlist.segments.length - 1
  }

  private protectUpcoming(): void {
    if (!this.playback) return
    const keys = new Set<string>()
    for (let index = this.playback.index; index < this.playback.playlist.segments.length; index++) {
      const segment = this.playback.playlist.segments[index]
      keys.add(this.cacheKey(segment.url))
      for (const dependency of segment.dependencies) keys.add(this.cacheKey(dependency.url))
    }
    this.disk.protect(keys)
  }

  private cancelMedia(target: number): void {
    clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
    const keep = this.playback?.playlist.segments[target]
    for (const [url, job] of this.jobs) {
      if (!job.auxiliary && url !== keep?.url) {
        this.resumeAfter = Date.now() + 25
        job.controller.abort()
      }
    }
    this.external.clear()
    this.failures.clear()
  }

  private cancelAll(): void {
    clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
    for (const job of this.jobs.values()) {
      if (!job.controller.signal.aborted) this.resumeAfter = Math.max(this.resumeAfter, Date.now() + 25)
      job.controller.abort()
    }
    // 保留物理在途任务的并发计数，直到它们真正退出 finally。
  }

  private fill(): void {
    const playback = this.playback
    if (!playback || this.retired || this.clearing || this.limited || this.failed || this.paused) return
    clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
    // Abort 的 rejection 可早于 socket close；等所有取消任务结束并让传输完成收尾。
    if ([...this.jobs.values()].some((job) => job.controller.signal.aborted)) return
    if (this.resumeAfter > Date.now()) {
      this.wakeTimer = setTimeout(() => this.fill(), this.resumeAfter - Date.now())
      this.wakeTimer.unref?.()
      return
    }
    let nextRetry = Infinity
    const candidates = new Map<string, PrefetchAuxiliaryKind | undefined>()
    const from = this.priorityIndex ?? playback.index
    // 窗口限制：只补距当前播放位置 PREFETCH_WINDOW_SECONDS 内的分片（按 durations 累计），
    // priorityIndex（seek 预热目标）是窗口跟随的锚点，越窗部分不补。
    const anchor = this.priorityIndex ?? playback.index
    let elapsed = 0
    for (let index = 0; index < anchor; index++) elapsed += playback.playlist.segments[index].duration
    for (let index = from; index < playback.playlist.segments.length; index++) {
      if (index > anchor) elapsed += playback.playlist.segments[index - 1].duration
      if (elapsed - playback.position > PREFETCH_WINDOW_SECONDS) break
      const segment = playback.playlist.segments[index]
      for (const dependency of segment.dependencies) if (!candidates.has(dependency.url)) candidates.set(dependency.url, dependency.kind)
      if (!candidates.has(segment.url)) candidates.set(segment.url, undefined)
    }
    for (const [url, auxiliary] of candidates) {
      if (this.jobs.size >= this.concurrent) break
      if (this.disk.get(this.cacheKey(url)) || this.external.has(url) || this.jobs.has(url)) continue
      const failure = this.failures.get(url)
      if (failure && failure.next > Date.now()) { nextRetry = Math.min(nextRetry, failure.next); continue }
      const controller = new AbortController()
      const storage: PrefetchStorage = { disk: this.disk, key: this.cacheKey(url), epoch: this.disk.writeEpoch }
      const job: ContinuousJob = { controller, auxiliary, promise: Promise.resolve(null) }
      this.jobs.set(url, job)
      job.promise = Promise.resolve().then(() => {
        if (controller.signal.aborted) return null
        return this.backgroundFetch(url, playback.playlist.ctx, controller.signal, auxiliary, storage)
      }).then((result) => {
        if (this.playback !== playback || controller.signal.aborted) return null
        if (!result?.file || !this.disk.get(storage.key)) throw new Error('缓存下载未完成')
        this.failures.delete(url)
        this.trackComplete(url)
        return result
      }).catch((error: unknown) => {
        if (this.playback !== playback || controller.signal.aborted) return null
        if (error instanceof VideoCacheLimitedError) { this.limited = true; this.limitedBytes = error.requiredBytes }
        else {
          const attempts = (this.failures.get(url)?.attempts ?? 0) + 1
          this.failures.set(url, { attempts, next: Date.now() + Math.min(8000, 500 * 2 ** (attempts - 1)) })
          if (attempts >= 3) this.failed = true
        }
        return null
      }).finally(() => {
        if (controller.signal.aborted) this.resumeAfter = Math.max(this.resumeAfter, Date.now() + 25)
        if (this.jobs.get(url) === job) this.jobs.delete(url)
        this.fill()
      })
    }
    if (Number.isFinite(nextRetry)) {
      this.wakeTimer = setTimeout(() => this.fill(), Math.max(1, nextRetry - Date.now()))
      this.wakeTimer.unref?.()
    }
  }
}

/** 解析 `Range: bytes=start-end`（含 `bytes=start-` / `bytes=-suffix`），不支持/越界返回 null */
export function parseRangeHeader(header: string | undefined, size: number): { start: number; end: number } | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  let start: number
  let end: number
  if (m[1] === '' && m[2] !== '') {
    const suffix = Number(m[2])
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Number(m[2])
    if (!Number.isFinite(start) || start < 0 || start >= size) return null
    if (!Number.isFinite(end) || end >= size) end = size - 1
    if (end < start) return null
  }
  return { start, end }
}
