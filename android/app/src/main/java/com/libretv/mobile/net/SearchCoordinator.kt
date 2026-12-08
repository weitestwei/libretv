package com.libretv.mobile.net

import com.libretv.mobile.logic.SourceHealth
import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.SourceConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.InterruptedIOException
import java.security.MessageDigest
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** 只管理关键词搜索；固定线程/队列、单个整体时限及可独立取消的共享订阅。 */
internal class SearchCoordinator(
    private val fetch: (SourceConfig, String, Int, AppSettings, Long) -> CmsClient.CmsPage,
    private val budget: (SourceConfig, AppSettings) -> Long = { source, settings ->
        SourceHealth.budget(source.id, settings.requestTimeoutMs)
    },
    private val health: (SourceConfig, Boolean) -> Unit = { source, ok ->
        if (ok) SourceHealth.markUp(source.id) else SourceHealth.markDown(source.id)
    },
    private val cacheTime: () -> Long = { System.nanoTime() }
) {
    private class Subscriber(val progress: ((JSONArray, Boolean) -> Unit)?)
    private class Job(
        val key: String, val baseKey: String, val keyword: String, val page: Int,
        val sources: List<SourceConfig>, val settings: AppSettings, val deadlineNanos: Long
    ) {
        val results = LinkedHashMap<String, JSONObject>()
        val subscribers = mutableSetOf<Subscriber>()
        val workers = mutableListOf<Future<*>>()
        var timer: Future<*>? = null
        var cursor = 0
        var done = false
        var abandoned = false
    }
    private data class Entry(
        val baseKey: String, val page: Int, val expires: Long, val raw: String, val bytes: Int
    )

    private val lock = Object()
    private val inflight = mutableMapOf<String, Job>()
    private val cache = LinkedHashMap<String, Entry>(16, 0.75f, true)
    private val pool = ThreadPoolExecutor(
        16, 16, 30L, TimeUnit.SECONDS, ArrayBlockingQueue(64),
        { task -> Thread(task, "libretv-search").apply { isDaemon = true } }
    )
    private val clock = ScheduledThreadPoolExecutor(1) { task ->
        Thread(task, "libretv-search-deadline").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }

    fun search(
        keyword: String, sources: List<SourceConfig>, settings: AppSettings, page: Int,
        onProgress: ((JSONArray, Boolean) -> Unit)?, cancellation: SearchCancellation
    ): JSONArray {
        val kw = keyword.trim()
        val pg = page.coerceAtLeast(1)
        if (cancellation.isCancelled()) throw InterruptedIOException("搜索已取消")
        if (kw.isEmpty() || sources.isEmpty()) {
            return JSONArray().also { notify(onProgress, it, true) }
        }
        val baseKey = fingerprint(kw, sources, settings)
        val key = "$baseKey:$pg"
        val subscriber = Subscriber(onProgress)
        val job: Job
        synchronized(lock) {
            prune()
            if (cancellation.isCancelled()) throw InterruptedIOException("搜索已取消")
            cache[key]?.let { entry ->
                val raw = JSONArray(entry.raw)
                for (i in 0 until raw.length()) raw.getJSONObject(i).put("cached", true)
                notify(onProgress, copy(raw), true)
                return raw
            }
            val deadlineNanos = cancellation.deadlineNanos(minOf(6_000L, settings.requestTimeoutMs.toLong()))
            if (deadlineNanos <= System.nanoTime()) {
                val raw = JSONArray().apply { sources.forEach { put(failure(it, pg, "搜索总时限超时")) } }
                notify(onProgress, copy(raw), true)
                return raw
            }
            val existing = inflight[key]
            job = existing ?: Job(key, baseKey, kw, pg, sources.toList(), settings, deadlineNanos)
            job.subscribers.add(subscriber)
            if (existing == null) {
                inflight[key] = job
                start(job)
            } else if (job.results.isNotEmpty()) {
                notify(onProgress, snapshot(job), false)
            }
        }
        val removeCancel = cancellation.onCancel {
            synchronized(lock) { detach(job, subscriber); lock.notifyAll() }
        }
        try {
            synchronized(lock) {
                while (!job.done && !job.abandoned && !cancellation.isCancelled()) {
                    val now = System.nanoTime()
                    val nanos = minOf(job.deadlineNanos, cancellation.deadlineNanos()) - now
                    if (nanos <= 0L) {
                        // 一个较晚加入的订阅者不能延长已有搜索的总截止时间。
                        if (now >= job.deadlineNanos) finish(job, true)
                        else {
                            val raw = snapshot(job, complete = true)
                            notify(onProgress, copy(raw), true)
                            return raw
                        }
                    } else {
                        lock.wait((nanos / 1_000_000L).coerceAtLeast(1L))
                    }
                }
                if (cancellation.isCancelled() || job.abandoned) throw InterruptedIOException("搜索已取消")
                return snapshot(job)
            }
        } catch (error: InterruptedException) {
            Thread.currentThread().interrupt()
            throw InterruptedIOException("搜索已取消").apply { initCause(error) }
        } finally {
            removeCancel()
            synchronized(lock) { detach(job, subscriber) }
        }
    }

    private fun start(job: Job) {
        val remaining = (job.deadlineNanos - System.nanoTime()).coerceAtLeast(0L)
        job.timer = clock.schedule({ synchronized(lock) { finish(job, true) } }, remaining, TimeUnit.NANOSECONDS)
        val count = job.settings.searchConcurrency.coerceIn(1, 16).coerceAtMost(job.sources.size)
        try {
            repeat(count) { job.workers.add(pool.submit { work(job) }) }
        } catch (_: RejectedExecutionException) {
            finish(job, true)
        }
    }

    private fun work(job: Job) {
        while (!Thread.currentThread().isInterrupted) {
            val source: SourceConfig
            val previous: List<JSONObject>
            var skipped = false
            synchronized(lock) {
                if (job.done || job.abandoned || System.nanoTime() >= job.deadlineNanos || job.cursor >= job.sources.size) return
                source = job.sources[job.cursor++]
                previous = cache.values.filter { it.baseKey == job.baseKey && it.page < job.page }
                    .flatMap { entry ->
                        val raw = JSONArray(entry.raw)
                        (0 until raw.length()).map { raw.getJSONObject(it) }
                            .filter { it.optString("sourceId") == source.id && !it.has("error") }
                    }
                if (previous.any { !it.optBoolean("hasMore") }) {
                    val last = previous.last()
                    job.results[source.id] = failure(source, job.page, null)
                        .put("pageCount", last.optInt("pageCount")).put("total", last.optInt("total"))
                    completed(job)
                    skipped = true
                }
            }
            if (skipped) continue
            val started = System.nanoTime()
            val remaining = ((job.deadlineNanos - started) / 1_000_000L).coerceAtLeast(0L)
            if (remaining <= 0L) return
            val sourceBudget = minOf(remaining, budget(source, job.settings)).coerceAtLeast(1L)
            var ok = false
            val result = try {
                val data = fetch(source, job.keyword, job.page, job.settings, System.currentTimeMillis() + sourceBudget)
                val seen = previous.flatMap { old ->
                    val items = old.optJSONArray("items") ?: JSONArray()
                    (0 until items.length()).map { items.getJSONObject(it).opt("vod_id")?.toString().orEmpty() }
                        .filter { it.isNotEmpty() }
                }.toSet()
                val items = if (data.page < job.page) emptyList() else data.items.filter { it.vodId !in seen }
                ok = true
                failure(source, job.page, null)
                    .put("items", JSONArray().apply { items.forEach { put(it.toJson()) } })
                    .put("page", data.page).put("pageCount", data.pageCount)
                    .put("total", if (data.total > 0) data.total else items.size)
                    .put("hasMore", items.isNotEmpty() && (data.pageCount == 0 || job.page < data.pageCount))
            } catch (error: Exception) {
                ok = false
                failure(source, job.page, error.message ?: "未知错误")
            }
            result.put("tookMs", (System.nanoTime() - started) / 1_000_000L)
            synchronized(lock) {
                // 取消/截止之后的尾部既不污染缓存，也不把主动中断记成坏源。
                if (job.done || job.abandoned || Thread.currentThread().isInterrupted) return
                health(source, ok)
                job.results[source.id] = result
                completed(job)
            }
        }
    }

    private fun completed(job: Job) {
        if (job.results.size == job.sources.size) finish(job, false)
        else publish(job, false)
    }

    private fun finish(job: Job, expired: Boolean) {
        if (job.done || job.abandoned) return
        job.done = true
        job.timer?.cancel(false)
        if (expired) {
            for (source in job.sources) {
                if (!job.results.containsKey(source.id)) job.results[source.id] = failure(source, job.page, "搜索总时限超时")
            }
            job.workers.forEach { it.cancel(true) }
            pool.purge()
        }
        if (inflight[job.key] === job) inflight.remove(job.key)
        if (!expired && job.results.values.any { !it.has("error") }) {
            val raw = snapshot(job).toString()
            val bytes = raw.length.toLong() * 2L
            if (bytes <= MAX_CACHE_BYTES) {
                cache[job.key] = Entry(job.baseKey, job.page, cacheTime() + TTL_NANOS, raw, bytes.toInt())
                prune()
            }
        }
        publish(job, true)
        lock.notifyAll()
    }

    private fun detach(job: Job, subscriber: Subscriber) {
        job.subscribers.remove(subscriber)
        if (job.subscribers.isNotEmpty() || job.done || job.abandoned) return
        job.abandoned = true
        if (inflight[job.key] === job) inflight.remove(job.key)
        job.timer?.cancel(false)
        job.workers.forEach { it.cancel(true) }
        pool.purge()
        lock.notifyAll()
    }

    private fun publish(job: Job, done: Boolean) {
        // 所有发布在同一个锁内排序；不同 worker 不能把较旧快照送到新快照之后。
        for (subscriber in job.subscribers.toList()) notify(subscriber.progress, snapshot(job), done)
    }

    private fun snapshot(job: Job, complete: Boolean = false): JSONArray = JSONArray().apply {
        for (source in job.sources) {
            val result = job.results[source.id]
            if (result != null) put(JSONObject(result.toString()))
            else if (complete) put(failure(source, job.page, "搜索总时限超时"))
        }
    }

    private fun prune() {
        val now = cacheTime()
        val expired = cache.entries.iterator()
        while (expired.hasNext()) if (expired.next().value.expires <= now) expired.remove()
        var bytes = cache.values.sumOf { it.bytes.toLong() }
        val oldest = cache.entries.iterator()
        while ((cache.size > MAX_CACHE_ENTRIES || bytes > MAX_CACHE_BYTES) && oldest.hasNext()) {
            bytes -= oldest.next().value.bytes
            oldest.remove()
        }
    }

    internal fun clear() {
        synchronized(lock) {
            for (job in inflight.values.toList()) {
                job.subscribers.clear()
                detach(job, Subscriber(null))
            }
            inflight.clear()
            cache.clear()
        }
    }

    internal fun close() {
        clear()
        pool.shutdownNow()
        clock.shutdownNow()
    }

    private fun fingerprint(keyword: String, sources: List<SourceConfig>, settings: AppSettings): String {
        val identity = JSONArray().put(keyword).put(settings.defaultUserAgent)
            .put(settings.requestTimeoutMs).put(settings.searchConcurrency)
            .put(JSONArray(sources.map { it.toJson().toString() }.sorted())).toString()
        return MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun failure(source: SourceConfig, page: Int, error: String?): JSONObject = JSONObject().apply {
        put("sourceId", source.id); put("sourceName", source.name)
        put("api", if (source.isDyxiaSource()) source.routeLogic ?: "" else source.api)
        put("items", JSONArray()); put("page", page); put("pageCount", 0); put("total", 0)
        put("hasMore", false); put("tookMs", 0)
        error?.let { put("error", it) }
    }

    private fun notify(listener: ((JSONArray, Boolean) -> Unit)?, raw: JSONArray, done: Boolean) {
        try { listener?.invoke(raw, done) } catch (_: Exception) { /* 消费方异常不能中断共享搜索。 */ }
    }

    private fun copy(raw: JSONArray): JSONArray = JSONArray(raw.toString())

    companion object {
        private const val TTL_NANOS = 30_000_000_000L
        private const val MAX_CACHE_ENTRIES = 40
        private const val MAX_CACHE_BYTES = 8L * 1024L * 1024L
    }
}
