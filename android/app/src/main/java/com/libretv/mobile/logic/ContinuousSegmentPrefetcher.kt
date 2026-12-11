package com.libretv.mobile.logic

import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 预取窗口（秒）：只补到距当前播放位置 600 秒（10 分钟内容时长）内的分片，超出不补；seek 后窗口跟随新位置。
 * 来源：双端统一的刹车/窗口语义（任务约定值）；与桌面 prefetch.ts 的 PREFETCH_WINDOW_SECONDS 一致。
 */
private const val PREFETCH_WINDOW_SECONDS = 600.0

/** Disk-mode scheduler. Background work is bounded; an existing HTTP body is promoted, never restarted. */
internal class ContinuousSegmentPrefetcher(
    private val cache: VideoSegmentCache,
    private val fetch: (String, SegmentPrefetcher.Context, SegmentPrefetcher.Task, VideoSegmentCache.Download) -> Unit,
    private val maxConcurrent: Int = 2,
    private val maxAttempts: Int = 3,
    private val retryBaseMs: Long = 750L
) {
    data class Progress(val endSeconds: Double, val complete: Boolean, val spaceLimited: Boolean)

    private class Session(
        val playlist: String,
        val urls: List<String>,
        val durations: List<Double>,
        val auxiliary: Map<String, Boolean>,
        val dependencies: List<List<String>>,
        val ctx: SegmentPrefetcher.Context,
        val version: Long?,
        val scope: String
    ) {
        val index = urls.withIndex().associate { it.value to it.index }
        val starts = durations.runningFold(0.0) { sum, duration -> sum + duration }
        var positionIndex = 0
        var requestedIndex: Int? = null
        fun indexAt(seconds: Double): Int {
            var low = 0
            var high = durations.lastIndex
            while (low < high) {
                val middle = (low + high) / 2
                if (seconds < starts[middle + 1]) high = middle else low = middle + 1
            }
            return low
        }
        fun key(url: String) = scope + url
    }

    private class Work(
        val url: String,
        val session: Session,
        val task: SegmentPrefetcher.Task,
        val download: VideoSegmentCache.Download,
        var foreground: Boolean
    ) {
        val positionIndex = session.positionIndex
    }
    private data class Failure(val attempts: Int, val retryAt: Long, val error: IOException)

    private val owner = "${UUID.randomUUID()}/"
    private val lock = Any()
    private val sessions = LinkedHashMap<String, Session>()
    private val works = LinkedHashMap<String, Work>()
    private val running = LinkedHashSet<Work>()
    private val priority = LinkedHashSet<String>()
    private val failures = HashMap<String, Failure>()
    private var active: Session? = null
    private var playbackStarted = false
    private var positionSeconds = 0.0
    @Volatile private var generation = 0L
    @Volatile private var closed = false
    /** 刹车标记：true 时 pumpLocked 不再补位（在途单片允许完成，不强行 cancel），恢复播放自动续补。 */
    @Volatile private var paused = false
    private var unsupported = false
    private var spaceBlockedIndex: Int? = null
    private val executor = Executors.newFixedThreadPool(maxConcurrent + 2) { runnable ->
        Thread(runnable, "hls-disk-download").apply { isDaemon = true }
    }
    private val retryExecutor = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "hls-disk-retry").apply { isDaemon = true }
    }
    private val clearSubscription = cache.addClearListener { shutdown() }

    private inline fun <T> withLock(block: (MutableList<() -> Unit>) -> T): T {
        val cancellations = mutableListOf<() -> Unit>()
        try { return synchronized(lock) { block(cancellations) } }
        finally { cancellations.forEach { try { it() } catch (_: Exception) { /* Best effort. */ } } }
    }

    fun register(
        playlist: String, urls: List<String>, ctx: SegmentPrefetcher.Context, durations: List<Double>,
        version: Long?, auxiliary: List<SegmentPrefetcher.Auxiliary>, dependencies: List<List<String>>,
        hasEndList: Boolean
    ) = withLock { cancellations ->
        invalidateLocked(cancellations)
        if (closed || unsupported || !hasEndList || urls.isEmpty() ||
            durations.size != urls.size || durations.any { !it.isFinite() || it <= 0.0 } ||
            urls.distinct().size != urls.size || ctx.networkSession?.isClosed == true ||
            ctx.networkSession?.authorizationVersion != version) return@withLock
        val aux = auxiliary.associate { it.url to it.isKey }
        val deps = if (dependencies.size == urls.size) dependencies else List(urls.size) { aux.keys.toList() }
        val previous = sessions[playlist]
        if (previous != null && previous.urls == urls && previous.ctx == ctx &&
            previous.version == version && previous.dependencies == deps) return@withLock
        if (sessions.values.any { it.ctx != ctx }) resetLocked(cancellations)
        // A changed immutable VOD snapshot cannot share in-flight data with the old snapshot.
        if (previous != null) resetLocked(cancellations)
        val session = Session(playlist, urls, durations, aux, deps, ctx, version, "$owner$generation/$version/")
        session.positionIndex = session.indexAt(positionSeconds)
        sessions[playlist] = session
        // Real media requests choose the active rendition; registration alone does not download.
    }

    fun observePlaylist(text: String) {
        if (HlsPlaylist.isMaster(text) && !HlsPlaylist.supportsMaster(text)) withLock { cancellations ->
            unsupported = true
            resetLocked(cancellations)
        }
    }

    fun known(url: String): Boolean = withLock { cancellations ->
        invalidateLocked(cancellations)
        !closed && !unsupported && findLocked(url) != null
    }

    fun currentPlaylist(): String? = synchronized(lock) { active?.playlist }

    fun onRequest(url: String) = withLock { cancellations ->
        invalidateLocked(cancellations)
        val session = findLocked(url) ?: return@withLock
        session.index[url]?.let { index ->
            if (active !== session) {
                val required = session.urls.toHashSet().apply { addAll(session.auxiliary.keys) }
                active?.let { old ->
                    (old.urls + old.auxiliary.keys).filter { it !in required }
                        .forEach { cache.markReclaimable(old.key(it)) }
                }
                active = session
                spaceBlockedIndex = null
                priority.clear()
            }
            val previous = session.requestedIndex
            session.requestedIndex = index
            if (previous != null && kotlin.math.abs(index - previous) > 3) {
                prioritizeLocked(session, index, cancellations)
            }
        }
    }

    fun open(url: String): VideoSegmentCache.Playback? = withLock { cancellations ->
        invalidateLocked(cancellations)
        if (closed || unsupported) return@withLock null
        val session = findLocked(url) ?: return@withLock null
        val key = session.key(url)
        val requestGeneration = generation
        val allowed = { valid(session, requestGeneration) }
        cache.open(key, allowed)?.let { return@withLock it }
        works[key]?.let { work ->
            work.foreground = true
            return@withLock work.download.open()
        }
        failures[key]?.takeIf { it.attempts >= maxAttempts }?.let { throw it.error }
        val work = createLocked(session, url, foreground = true)
        // Attach the reader before submitting: low-space playback may need its bounded live tail.
        val reader = work.download.open()
        submitLocked(work)
        reader
    }

    fun hint(url: String) = withLock { cancellations ->
        invalidateLocked(cancellations)
        if (findLocked(url) == null) return@withLock
        pumpLocked(cancellations)
    }

    fun warm(playlist: String, seconds: Double): Boolean = withLock { cancellations ->
        invalidateLocked(cancellations)
        val session = sessions[playlist] ?: active ?: return@withLock false
        val index = session.indexAt(seconds.coerceAtLeast(0.0))
        active = session
        prioritizeLocked(session, index, cancellations)
        pumpLocked(cancellations)
        true
    }

    /**
     * 暂停刹车开关：true 时 pumpLocked 不再补位新分片（在途单片允许完成，不强行 cancel）；
     * false 后若已启动过连续预取则立即由 pumpLocked 续补。
     */
    fun setPaused(paused: Boolean) = withLock { cancellations ->
        invalidateLocked(cancellations)
        if (closed || unsupported) return@withLock
        this.paused = paused
        if (!paused) pumpLocked(cancellations)
    }

    /**
     * 进度上报：暂停信号已改走显式 setPaused(paused)（门面 SegmentPrefetcher.setPaused），
     * 本方法不再用 NaN 哨兵承载暂停；started=true 表示正在播放，顺带解除刹车。
     * 正常推进不再像旧语义那样“暂停也不暂停下载器”。
     */
    fun position(seconds: Double, started: Boolean = false) = withLock { cancellations ->
        invalidateLocked(cancellations)
        if (closed || unsupported) return@withLock
        if (!seconds.isFinite()) return@withLock
        positionSeconds = seconds.coerceAtLeast(0.0)
        if (started) {
            playbackStarted = true
            paused = false
        }
        active?.let { session ->
            session.positionIndex = session.indexAt(positionSeconds)
            reclaimPlayedLocked(session)
        }
        pumpLocked(cancellations)
    }

    fun progress(): Progress? = withLock { cancellations ->
        invalidateLocked(cancellations)
        if (closed || unsupported) return@withLock null
        val session = active ?: return@withLock null
        var index = session.positionIndex
        while (index < session.urls.size) {
            if (!cache.contains(session.key(session.urls[index])) ||
                session.dependencies[index].any { !cache.contains(session.key(it)) }) break
            index++
        }
        Progress(session.starts[index], index == session.urls.size,
            cache.spaceLimited || spaceBlockedIndex == session.positionIndex)
    }

    fun stats(): Map<String, Any> = withLock { cancellations ->
        invalidateLocked(cancellations)
        cache.stats() + mapOf("sessions" to sessions.size, "inflight" to running.size,
            "background" to running.count { !it.foreground }, "continuous" to playbackStarted)
    }

    fun shutdown() {
        withLock { cancellations ->
            if (closed) return@withLock
            closed = true
            resetLocked(cancellations)
        }
        clearSubscription.close()
        executor.shutdownNow()
        retryExecutor.shutdownNow()
    }

    private fun valid(session: Session, requestGeneration: Long): Boolean =
        !closed && generation == requestGeneration && session.ctx.networkSession?.isClosed != true &&
            session.ctx.networkSession?.authorizationVersion == session.version

    private fun findLocked(url: String): Session? =
        active?.takeIf { it.index.containsKey(url) || it.auxiliary.containsKey(url) }
            ?: sessions.values.firstOrNull { it.index.containsKey(url) || it.auxiliary.containsKey(url) }

    private fun resetLocked(cancellations: MutableList<() -> Unit>) {
        generation++
        running.forEach { cancelLocked(it, cancellations) }
        works.clear()
        sessions.clear()
        active = null
        priority.clear()
        failures.clear()
        playbackStarted = false
        spaceBlockedIndex = null
        cache.releaseOwner(owner)
    }

    private fun invalidateLocked(cancellations: MutableList<() -> Unit>) {
        if (sessions.values.any { session -> !valid(session, generation) }) resetLocked(cancellations)
    }

    private fun cancelLocked(work: Work, cancellations: MutableList<() -> Unit>) {
        // Marking first also covers cancellation racing with attachment to the actual HTTP Call.
        work.task.markCancelled()?.let { cancellations.add(it) }
        work.download.fail(IOException("分片下载已取消"))
        if (works[work.session.key(work.url)] === work) works.remove(work.session.key(work.url))
    }

    private fun prioritizeLocked(session: Session, index: Int, cancellations: MutableList<() -> Unit>) {
        priority.clear()
        val targets = (index..minOf(index + 2, session.urls.lastIndex)).flatMap {
            session.dependencies[it] + session.urls[it]
        }
        priority.addAll(targets)
        // Completed files survive seek. Only obsolete background HTTP calls relinquish bandwidth.
        running.filter { (!it.foreground || it.download.readerCount == 0) &&
            (it.session !== session || it.url !in targets) }
            .toList().forEach { cancelLocked(it, cancellations) }
    }

    private fun reclaimPlayedLocked(session: Session) {
        session.urls.forEachIndexed { index, url ->
            cache.markReclaimable(session.key(url), index < session.positionIndex)
        }
        val needed = session.dependencies.drop(session.positionIndex).flatten().toHashSet()
        session.auxiliary.keys.forEach { cache.markReclaimable(session.key(it), it !in needed) }
    }

    private fun pumpLocked(cancellations: MutableList<() -> Unit>) {
        invalidateLocked(cancellations)
        val session = active ?: return
        if (closed || unsupported) return
        running.filter { it.foreground && it.download.readerCount == 0 }.forEach { it.foreground = false }
        // Promotion can fill a second background slot while the player uses the first HTTP body.
        // Once that reader closes, keep the nearest required resources within the same two slots.
        running.filter { !it.foreground && !it.task.cancelled }.sortedBy { work ->
            when {
                work.session !== session -> Int.MAX_VALUE
                work.url in priority -> -1
                else -> session.index[work.url]?.takeIf { it >= session.positionIndex }
                    ?: session.dependencies.withIndex().firstOrNull {
                        it.index >= session.positionIndex && work.url in it.value
                    }?.index ?: Int.MAX_VALUE - 1
            }
        }.drop(maxConcurrent).forEach { cancelLocked(it, cancellations) }
        if (!playbackStarted || paused) return
        // Aborting a partial frees its own bytes. That alone is not new capacity for retrying the
        // same oversized resource: wait until playback advances and played files can be reclaimed.
        if (spaceBlockedIndex == session.positionIndex) return
        if (!cache.resumeIfPossible()) return
        spaceBlockedIndex = null
        while (running.count { !it.foreground } < maxConcurrent) {
            val now = System.nanoTime()
            fun eligible(url: String): Boolean {
                val key = session.key(url)
                val failure = failures[key]
                return !cache.contains(key) && !works.containsKey(key) &&
                    (failure == null || (failure.attempts < maxAttempts && now >= failure.retryAt))
            }
            var next = priority.firstOrNull { eligible(it) }
            if (next == null) {
                // 窗口限制：只补距当前播放位置 PREFETCH_WINDOW_SECONDS 内的分片（按 durations 累计，starts 表）。
                for (index in session.positionIndex..session.urls.lastIndex) {
                    if (session.starts[index] - positionSeconds > PREFETCH_WINDOW_SECONDS) break
                    next = (session.dependencies[index] + session.urls[index]).firstOrNull { eligible(it) }
                    if (next != null) break
                }
            }
            val url = next ?: return
            priority.remove(url)
            val work = createLocked(session, url, foreground = false)
            submitLocked(work)
        }
    }

    private fun createLocked(session: Session, url: String, foreground: Boolean): Work {
        val task = SegmentPrefetcher.Task(auxiliary = session.auxiliary.containsKey(url))
        val requestGeneration = generation
        val download = cache.begin(session.key(url), { !task.cancelled && valid(session, requestGeneration) }, task::cancel)
        return Work(url, session, task, download, foreground).also {
            works[session.key(url)] = it
            running.add(it)
        }
    }

    private fun submitLocked(work: Work) {
        executor.execute {
            var error: IOException? = null
            try {
                if (work.task.cancelled) throw IOException("分片下载已取消")
                fetch(work.url, work.session.ctx, work.task, work.download)
                work.download.complete()
            } catch (failure: Exception) {
                error = if (failure is IOException) failure else IOException(failure)
                work.download.fail(error)
            } finally {
                withLock { cancellations ->
                    val key = work.session.key(work.url)
                    val owns = works[key] === work
                    if (owns) works.remove(key)
                    running.remove(work)
                    invalidateLocked(cancellations)
                    if (owns && !closed && !work.task.cancelled && sessions[work.session.playlist] === work.session) {
                        if ((error is VideoCacheSpaceException || (error == null && !work.download.isComplete)) && active === work.session) {
                            // A late failure must not block the newer position that reclaimed space.
                            spaceBlockedIndex = work.positionIndex
                        }
                        if (error != null && error !is VideoCacheSpaceException) {
                            val attempts = (failures[key]?.attempts ?: 0) + 1
                            val delay = retryBaseMs * (1L shl (attempts - 1).coerceAtMost(3))
                            failures[key] = Failure(attempts, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(delay), error!!)
                            // paused 时不排重试；失败上限仍走 maxAttempts，恢复播放后由下一次 position/pump 续补。
                            if (attempts < maxAttempts && !paused) retryExecutor.schedule({
                                withLock { retryCancellations -> pumpLocked(retryCancellations) }
                            }, delay, TimeUnit.MILLISECONDS)
                        } else if (error == null) failures.remove(key)
                        reclaimPlayedLocked(work.session)
                    }
                    pumpLocked(cancellations)
                }
            }
        }
    }
}
