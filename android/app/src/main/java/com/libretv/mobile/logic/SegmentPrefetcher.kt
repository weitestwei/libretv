package com.libretv.mobile.logic

import com.libretv.mobile.net.MediaHttp
import java.util.concurrent.Executors
import kotlin.math.abs

/** 单个播放列表最多预取多少个辅助资源；key 轮换/重复 init 去重后通常远小于此值。 */
private const val MAX_AUXILIARY_URLS = 16

/**
 * HLS prefetch facade. Supplying diskCache enables bounded-stream, continuous VOD downloading;
 * Android production uses that mode. The default preserves the earlier finite RAM window for
 * existing callers/tests, including its non-streaming cancellation-based takeForPlayback API.
 */
class SegmentPrefetcher(
    private val fetch: (String, Context, Task) -> ByteArray?,
    private val ahead: Int = 5,
    private val maxConcurrent: Int = 3,
    private val maxCacheBytes: Long = 32L * 1024 * 1024,
    private val maxSegmentBytes: Int = 16 * 1024 * 1024,
    diskCache: VideoSegmentCache? = null,
    streamFetch: (String, Context, Task, VideoSegmentCache.Download) -> Unit = HttpSegmentFetcher()::stream,
    diskRetryBaseMs: Long = 750L
) {
    private val disk = diskCache?.let {
        ContinuousSegmentPrefetcher(it, streamFetch, minOf(2, maxConcurrent), retryBaseMs = diskRetryBaseMs)
    }
    val usesDisk: Boolean get() = disk != null

    data class CacheProgress(val endSeconds: Double, val complete: Boolean, val spaceLimited: Boolean)

    fun openForPlayback(url: String): VideoSegmentCache.Playback? = disk?.open(url)
    fun onPlaybackPosition(positionSeconds: Double, started: Boolean = false) {
        disk?.position(positionSeconds, started)
    }

    /**
     * 暂停刹车显式入口（取代 Double.NaN 哨兵）：双实现语义一致——暂停时停补新分片，
     * 在途单片不强行 cancel；恢复后由背压清除触发续补。
     * - 磁盘版转发 ContinuousSegmentPrefetcher.setPaused。
     * - 内存版置 [paused]：pumpLocked 停起新任务、hint/warmForTime 不再入队补片；aux key/init
     *   同样停补（与磁盘 pumpLocked 的 paused 早退一致，均为“停补”而非丢弃待办）。
     */
    @Volatile private var paused = false

    fun setPaused(paused: Boolean) {
        this.paused = paused
        disk?.setPaused(paused)
        if (!paused) {
            withLock { cancelActions -> pumpLocked(cancelActions) }
        }
    }
    fun cacheProgress(): CacheProgress? = disk?.progress()?.let {
        CacheProgress(it.endSeconds, it.complete, it.spaceLimited)
    }
    fun currentPlaylistUrl(): String? = disk?.currentPlaylist()
    fun observePlaylist(text: String) { disk?.observePlaylist(text) }
    data class Context(
        val referer: String?,
        val userAgent: String,
        val networkSession: MediaHttp.Session? = null
    )

    /** 解密 key / fMP4 init：参与缓存与预取，但不进入媒体时间轴索引。 */
    data class Auxiliary(val url: String, val isKey: Boolean)

    /** Cancellation also works when it races with attaching the actual HTTP call. */
    class Task(val auxiliary: Boolean = false) {
        @Volatile var cancelled = false
            private set
        private var action: (() -> Unit)? = null
        var cancelAction: (() -> Unit)?
            get() = synchronized(this) { action }
            set(value) {
                val cancelNow = synchronized(this) {
                    action = value
                    cancelled && value != null
                }
                if (cancelNow) try { value?.invoke() } catch (_: Exception) { /* Best effort. */ }
            }

        fun cancel() {
            try {
                markCancelled()?.invoke()
            } catch (_: Exception) {
                /* 取消失败不影响播放 */
            }
        }

        /** Mark under the prefetcher lock, then invoke the returned HTTP cancellation outside it. */
        internal fun markCancelled(): (() -> Unit)? = synchronized(this) {
            if (cancelled) return@synchronized null
            cancelled = true
            action
        }
    }

    private data class Session(
        val urls: List<String>,
        val durations: List<Double>,
        val index: Map<String, Int>,
        val auxiliary: Map<String, Boolean>,
        val ctx: Context,
        val authorizationVersion: Long?,
        var lastHintIndex: Int? = null,
        var updatedAt: Long = System.currentTimeMillis()
    )

    private data class AuxRequest(val ctx: Context, val isKey: Boolean)

    private val lock = Any()
    private val sessions = LinkedHashMap<String, Session>()
    /** accessOrder=true：最久未访问的分片先淘汰 */
    private val cache = LinkedHashMap<String, ByteArray>(16, 0.75f, true)
    private var cacheBytes = 0L
    private val pending = LinkedHashMap<String, Context>()
    /** key/init 优先队列：seek 清空媒体窗口时不受影响 */
    private val auxPending = LinkedHashMap<String, AuxRequest>()
    private val inflight = HashMap<String, Task>()
    // A cancelled task may lose URL ownership, but occupies a slot until its worker finishes.
    private val running = mutableSetOf<Task>()
    private var generation = 0
    private var shutdown = false
    private val executor = Executors.newFixedThreadPool(maxConcurrent) { runnable ->
        Thread(runnable, "hls-prefetch").apply { isDaemon = true }
    }

    /** State changes are atomic; HTTP cancellation must never run under the prefetcher lock. */
    private inline fun <T> withLock(block: (MutableList<() -> Unit>) -> T): T {
        val cancelActions = mutableListOf<() -> Unit>()
        try {
            return synchronized(lock) { block(cancelActions) }
        } finally {
            for (cancel in cancelActions) {
                try { cancel() } catch (_: Exception) { /* Best effort. */ }
            }
        }
    }

    fun register(
        playlistUrl: String,
        urls: List<String>,
        isVod: Boolean,
        ctx: Context,
        durations: List<Double> = emptyList(),
        authorizationVersion: Long? = ctx.networkSession?.authorizationVersion,
        auxiliary: List<Auxiliary> = emptyList(),
        dependencies: List<List<String>> = emptyList(),
        hasEndList: Boolean = true
    ) {
        if (!isVod || urls.isEmpty()) return
        disk?.let {
            it.register(playlistUrl, urls, ctx, durations, authorizationVersion, auxiliary, dependencies, hasEndList)
            return
        }
        val aux = LinkedHashMap<String, Boolean>()
        for (item in auxiliary) {
            if (aux.size >= MAX_AUXILIARY_URLS) break
            if (!aux.containsKey(item.url)) aux[item.url] = item.isKey
        }
        withLock { cancelActions ->
            if (shutdown || ctx.networkSession?.isClosed == true) return
            invalidateAuthorizationLocked(cancelActions)
            if (ctx.networkSession?.authorizationVersion != authorizationVersion) return
            // 同一个点播列表重复登记（播放器刷新）时保留缓存和在途任务
            val existing = sessions[playlistUrl]
            if (existing != null && existing.urls == urls && existing.ctx == ctx &&
                existing.authorizationVersion == authorizationVersion && existing.auxiliary == aux) return
            generation += 1
            val sameMediaGroup = sessions.keys.any { existingUrl -> sameMediaGroup(existingUrl, playlistUrl) }
            if (!sameMediaGroup || sessions.values.any { session -> session.ctx != ctx }) {
                cache.clear()
                cacheBytes = 0
                pending.clear()
                auxPending.clear()
                cancelInflightLocked(cancelActions)
                sessions.clear()
            }
            val index = HashMap<String, Int>(urls.size)
            urls.forEachIndexed { i, url -> index[url] = i }
            sessions[playlistUrl] = Session(
                urls, if (durations.size == urls.size) durations else emptyList(), index, aux, ctx,
                authorizationVersion
            )
            while (sessions.size > 4) {
                val oldest = sessions.entries.minByOrNull { it.value.updatedAt } ?: break
                sessions.remove(oldest.key)
                for (url in oldest.value.auxiliary.keys) auxPending.remove(url)
            }
            // key/init 不占媒体时间轴，登记后优先拉取。
            for ((url, isKey) in aux) {
                if (!cache.containsKey(url) && !inflight.containsKey(url)) {
                    auxPending[url] = AuxRequest(ctx, isKey)
                }
            }
            pumpLocked(cancelActions)
        }
    }

    fun isKnownSegment(url: String): Boolean {
        disk?.let { return it.known(url) }
        return withLock { cancelActions -> findSessionLocked(url, cancelActions) != null }
    }

    fun get(url: String): ByteArray? = withLock { cancelActions ->
        invalidateAuthorizationLocked(cancelActions)
        cache[url]
    }

    /** Legacy RAM-only handoff; production uses openForPlayback to retain the same HTTP body. */
    fun takeForPlayback(url: String): ByteArray? = withLock { cancelActions ->
        invalidateAuthorizationLocked(cancelActions)
        pending.remove(url)
        auxPending.remove(url)
        cache[url]?.let { return@withLock it }
        inflight.remove(url)?.markCancelled()?.let { cancelActions.add(it) }
        null
    }

    fun put(
        url: String,
        bytes: ByteArray,
        networkSession: MediaHttp.Session? = null,
        authorizationVersion: Long? = networkSession?.authorizationVersion
    ) {
        if (disk != null) return // Production disk writes only come from a guarded shared download.
        withLock { cancelActions ->
            invalidateAuthorizationLocked(cancelActions)
            if (!shutdown && networkSession?.isClosed != true &&
                networkSession?.authorizationVersion == authorizationVersion) putLocked(url, bytes)
        }
    }

    /** 播放器请求某个分片（可能是 seek）：大跨度跳转时放弃旧窗口 */
    fun onPlayerRequest(url: String) {
        disk?.let { it.onRequest(url); return }
        withLock { cancelActions ->
            val session = findSessionLocked(url, cancelActions) ?: return
            val index = session.index[url] ?: return
            val previous = session.lastHintIndex
            session.lastHintIndex = index
            session.updatedAt = System.currentTimeMillis()
            if (previous != null && abs(index - previous) > ahead) {
                pending.clear()
                cancelInflightLocked(cancelActions, includeAuxiliary = false)
            }
        }
    }

    /** 播放器开始拉第 N 片 → 预取 N+1..N+AHEAD */
    fun hint(url: String, includeCurrent: Boolean = false) {
        disk?.let { it.hint(url); return }
        if (paused) return
        withLock { cancelActions ->
            val session = findSessionLocked(url, cancelActions) ?: return
            val start = session.index[url] ?: return
            session.updatedAt = System.currentTimeMillis()
            val previous = session.lastHintIndex
            session.lastHintIndex = start
            // 兜底：调用方没走 onPlayerRequest 时同样放弃旧窗口
            if (previous != null && abs(start - previous) > ahead) {
                pending.clear()
                cancelInflightLocked(cancelActions, includeAuxiliary = false)
            }
            val from = if (includeCurrent) start else start + 1
            val until = minOf(start + ahead, session.urls.lastIndex)
            for (i in from..until) {
                val next = session.urls[i]
                if (cache.containsKey(next) || inflight.containsKey(next)) continue
                pending[next] = session.ctx
            }
            pumpLocked(cancelActions)
        }
    }

    /**
     * 拖动进度条预热：按秒定位目标分片，立刻放弃旧窗口并优先拉「目标片 + 其后片」，
     * 让松手后的 ExoPlayer seek 尽量命中内存缓存。
     */
    fun warmForTime(playlistUrl: String, positionSeconds: Double, ahead: Int = 3): Boolean {
        disk?.let { return it.warm(playlistUrl, positionSeconds) }
        if (paused) return false
        withLock { cancelActions ->
            invalidateAuthorizationLocked(cancelActions)
            val session = sessions[playlistUrl] ?: return false
            if (session.durations.isEmpty()) return false
            var elapsed = 0.0
            var hitIndex = session.urls.lastIndex
            for (i in session.durations.indices) {
                elapsed += session.durations[i]
                if (positionSeconds < elapsed) {
                    hitIndex = i
                    break
                }
            }
            val previous = session.lastHintIndex
            session.lastHintIndex = hitIndex
            session.updatedAt = System.currentTimeMillis()
            if (previous == null || abs(hitIndex - previous) > this.ahead) {
                pending.clear()
                cancelInflightLocked(cancelActions, includeAuxiliary = false)
            }
            val until = minOf(hitIndex + ahead, session.urls.lastIndex)
            for (i in hitIndex..until) {
                val uri = session.urls[i]
                if (cache.containsKey(uri) || inflight.containsKey(uri)) continue
                pending[uri] = session.ctx
            }
            pumpLocked(cancelActions)
            return true
        }
    }

    fun stats(): Map<String, Any> {
        disk?.let { return it.stats() }
        return synchronized(lock) {
            mapOf(
                "sessions" to sessions.size,
                "cachedSegments" to cache.size,
                "cacheBytes" to cacheBytes,
                "inflight" to running.size,
                "pending" to pending.size
            )
        }
    }

    fun shutdown() {
        disk?.shutdown()
        withLock { cancelActions ->
            if (shutdown) return
            shutdown = true
            generation += 1
            sessions.clear()
            cache.clear()
            cacheBytes = 0
            pending.clear()
            cancelInflightLocked(cancelActions)
        }
        executor.shutdownNow()
    }

    private fun invalidateAuthorizationLocked(cancelActions: MutableList<() -> Unit>) {
        if (sessions.values.none { session ->
                session.ctx.networkSession?.let {
                    it.isClosed || it.authorizationVersion != session.authorizationVersion
                } == true
            }) return
        generation++
        sessions.clear()
        cache.clear()
        cacheBytes = 0
        pending.clear()
        cancelInflightLocked(cancelActions)
    }

    private fun findSessionLocked(url: String, cancelActions: MutableList<() -> Unit>): Session? {
        invalidateAuthorizationLocked(cancelActions)
        for (session in sessions.values) {
            if (session.index.containsKey(url) || session.auxiliary.containsKey(url)) return session
        }
        return null
    }

    private fun sameMediaGroup(first: String, second: String): Boolean = try {
        val firstUri = java.net.URI(first)
        val secondUri = java.net.URI(second)
        firstUri.scheme == secondUri.scheme && firstUri.authority == secondUri.authority &&
            firstUri.path.substringBeforeLast('/') == secondUri.path.substringBeforeLast('/')
    } catch (_: Exception) {
        false
    }

    private fun pumpLocked(cancelActions: MutableList<() -> Unit>) {
        invalidateAuthorizationLocked(cancelActions)
        if (shutdown || paused) return
        while (running.size < maxConcurrent && (auxPending.isNotEmpty() || pending.isNotEmpty())) {
            // key/init 优先：它们是首帧解密/初始化的前置依赖。
            val url: String
            val ctx: Context
            val auxiliary: Boolean
            if (auxPending.isNotEmpty()) {
                val iterator = auxPending.entries.iterator()
                val entry = iterator.next()
                iterator.remove()
                url = entry.key
                ctx = entry.value.ctx
                auxiliary = true
            } else {
                val iterator = pending.entries.iterator()
                val entry = iterator.next()
                iterator.remove()
                url = entry.key
                ctx = entry.value
                auxiliary = false
            }
            if (cache.containsKey(url) || inflight.containsKey(url)) continue
            if (findSessionLocked(url, cancelActions) == null) continue
            val task = Task(auxiliary = auxiliary)
            val requestGeneration = generation
            inflight[url] = task
            running.add(task)
            executor.execute {
                var result: ByteArray? = null
                try {
                    if (!task.cancelled) result = fetch(url, ctx, task)
                } catch (_: Exception) {
                    // Failed or cancelled downloads are retried by playback.
                } finally {
                    withLock { completedCancelActions ->
                        invalidateAuthorizationLocked(completedCancelActions)
                        val ownsUrl = inflight[url] === task
                        if (ownsUrl) inflight.remove(url)
                        running.remove(task)
                        if (ownsUrl && !shutdown && requestGeneration == generation &&
                            result != null && !task.cancelled) {
                            putLocked(url, result!!)
                        }
                        pumpLocked(completedCancelActions)
                    }
                }
            }
        }
    }

    private fun putLocked(url: String, bytes: ByteArray) {
        if (bytes.isEmpty() || bytes.size > maxSegmentBytes) return
        cache.remove(url)?.let { cacheBytes -= it.size }
        cache[url] = bytes
        cacheBytes += bytes.size
        while (cacheBytes > maxCacheBytes) {
            val eldest = cache.entries.firstOrNull() ?: break
            cache.remove(eldest.key)
            cacheBytes -= eldest.value.size
        }
    }

    private fun cancelInflightLocked(cancelActions: MutableList<() -> Unit>, includeAuxiliary: Boolean = true) {
        for (task in running) {
            if (!includeAuxiliary && task.auxiliary) continue
            task.markCancelled()?.let { cancelActions.add(it) }
        }
        val iterator = inflight.entries.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (!includeAuxiliary && entry.value.auxiliary) continue
            iterator.remove()
        }
    }
}
