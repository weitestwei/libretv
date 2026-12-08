package com.libretv.mobile.logic

import com.libretv.mobile.net.MediaHttp
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class ContinuousSegmentPrefetcherTest {
    @get:Rule val temporary = TemporaryFolder()
    private val prefetchers = mutableListOf<SegmentPrefetcher>()
    private val calls = Collections.synchronizedList(mutableListOf<String>())
    private fun segment(index: Int) = "https://cdn.test/v/seg$index.ts"
    private val playlist = "https://cdn.test/v/index.m3u8"
    private val context = SegmentPrefetcher.Context(null, "UA")

    @After fun cleanup() { prefetchers.forEach { it.shutdown() } }

    private fun cache(budget: Long = 8L * 1024 * 1024) = VideoSegmentCache(
        temporary.newFolder(), budget, reserveBytes = 0L, usableSpace = { Long.MAX_VALUE },
        noProgressTimeoutMs = 1000L
    )

    private fun create(
        cache: VideoSegmentCache,
        maxConcurrent: Int = 2,
        stream: (String, SegmentPrefetcher.Context, SegmentPrefetcher.Task, VideoSegmentCache.Download) -> Unit =
            { url, _, _, download -> write(url, download) }
    ) = SegmentPrefetcher(
        fetch = { _, _, _ -> throw AssertionError("Disk mode must not materialize ByteArrays") },
        maxConcurrent = maxConcurrent,
        diskCache = cache, streamFetch = stream, diskRetryBaseMs = 15L
    ).also { prefetchers.add(it) }

    private fun write(url: String, download: VideoSegmentCache.Download, size: Int = 8) {
        calls.add(url)
        download.response(url, emptyMap(), size.toLong())
        val bytes = ByteArray(minOf(size, 64 * 1024)) { 5 }
        var remaining = size
        while (remaining > 0) {
            val count = minOf(remaining, bytes.size)
            download.append(bytes, 0, count)
            remaining -= count
        }
    }

    private fun register(p: SegmentPrefetcher, count: Int, ctx: SegmentPrefetcher.Context = context) {
        p.register(playlist, (0 until count).map(::segment), true, ctx, List(count) { 10.0 })
    }

    private fun waitUntil(timeoutMs: Long = 3000, condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(5)
        }
        throw AssertionError("Timed out waiting for disk prefetch")
    }

    @Test fun `registration and initial loading do not start continuous work until real playback`() {
        val cache = cache()
        val p = create(cache)
        register(p, 15)
        p.onPlayerRequest(segment(0))
        p.hint(segment(0))
        Thread.sleep(40)
        assertTrue(calls.isEmpty())
        p.openForPlayback(segment(0))!!.use { reader ->
            reader.awaitResponse()
            val buffer = ByteArray(16)
            while (reader.read(buffer, 0, buffer.size) != -1) { /* Drain initial playback. */ }
        }
        Thread.sleep(40)
        assertEquals(listOf(segment(0)), calls.toList())
        p.onPlaybackPosition(0.0, started = true)
        // No further hints, player requests, or advancing position; paused playback still reaches ENDLIST.
        waitUntil { p.cacheProgress()?.complete == true }
        assertEquals((0..14).map(::segment).toSet(), calls.toSet())
        assertEquals(15, calls.size)
        assertEquals(150.0, p.cacheProgress()!!.endSeconds, 0.001)
    }

    @Test fun `background concurrency is two and foreground promotion keeps the same received prefix`() {
        val cache = cache()
        val blocked = CountDownLatch(2)
        val release = CountDownLatch(1)
        val active = AtomicInteger()
        val maximum = AtomicInteger()
        val cancellations = AtomicInteger()
        val p = create(cache) { url, _, task, download ->
            calls.add(url)
            val count = active.incrementAndGet()
            maximum.updateAndGet { maxOf(it, count) }
            try {
                task.cancelAction = { cancellations.incrementAndGet() }
                download.response(url, emptyMap(), 4)
                download.append(byteArrayOf(1, 2), 0, 2)
                blocked.countDown()
                check(release.await(3, TimeUnit.SECONDS))
                download.append(byteArrayOf(3, 4), 0, 2)
            } finally { active.decrementAndGet() }
        }
        register(p, 2)
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        assertTrue(blocked.await(1, TimeUnit.SECONDS))
        assertEquals(2, p.stats()["background"])
        val reader = p.openForPlayback(segment(0))!!
        try {
            reader.awaitResponse()
            val buffer = ByteArray(4)
            assertEquals(2, reader.read(buffer, 0, buffer.size))
            assertArrayEquals(byteArrayOf(1, 2, 0, 0), buffer)
            assertEquals(0, cancellations.get())
            assertEquals(2, calls.size)
            assertEquals(1, p.stats()["background"])
            release.countDown()
            assertEquals(2, reader.read(buffer, 2, 2))
            assertArrayEquals(byteArrayOf(1, 2, 3, 4), buffer)
            assertEquals(-1, reader.read(buffer, 0, 1))
        } finally { release.countDown(); reader.close() }
        waitUntil { p.cacheProgress()?.complete == true }
        assertEquals(2, maximum.get())
        assertEquals(2, calls.size)
    }

    @Test fun `closing a promoted foreground reader restores the two background task limit`() {
        val cache = cache()
        val initialStarted = CountDownLatch(2)
        val extraStarted = CountDownLatch(1)
        val release = CountDownLatch(1)
        val active = AtomicInteger()
        val cancelled = AtomicInteger()
        val p = create(cache) { url, _, task, download ->
            calls.add(url)
            active.incrementAndGet()
            task.cancelAction = { cancelled.incrementAndGet() }
            try {
                download.response(url, emptyMap(), 4)
                download.append(byteArrayOf(1, 2), 0, 2)
                if (url == segment(0) || url == segment(1)) initialStarted.countDown()
                if (url == segment(2)) extraStarted.countDown()
                while (!task.cancelled && release.count > 0) release.await(10, TimeUnit.MILLISECONDS)
                if (task.cancelled) throw IOException("cancelled")
                download.append(byteArrayOf(3, 4), 0, 2)
            } finally { active.decrementAndGet() }
        }
        register(p, 4)
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        assertTrue(initialStarted.await(1, TimeUnit.SECONDS))
        val reader = p.openForPlayback(segment(0))!!
        try {
            p.hint(segment(0))
            assertTrue(extraStarted.await(1, TimeUnit.SECONDS))
            assertEquals(2, p.stats()["background"])
            assertEquals(3, active.get())
            reader.close()
            p.hint(segment(0))
            waitUntil { p.stats()["background"] == 2 && active.get() == 2 }
            assertEquals(1, cancelled.get())
        } finally { release.countDown(); reader.close() }
        waitUntil { p.cacheProgress()?.complete == true }
        assertEquals("The current segment keeps its received prefix", 1, calls.count { it == segment(0) })
    }

    @Test fun `seek preserves complete files and promotes target ahead of obsolete background work`() {
        val cache = cache()
        val oldStarted = CountDownLatch(2)
        val oldCancelled = AtomicInteger()
        val p = create(cache) { url, _, task, download ->
            if (url == segment(1) || url == segment(2)) {
                calls.add(url)
                task.cancelAction = { oldCancelled.incrementAndGet() }
                oldStarted.countDown()
                while (!task.cancelled) Thread.sleep(5)
                throw IOException("cancelled")
            }
            write(url, download)
        }
        register(p, 12)
        p.onPlayerRequest(segment(0))
        p.openForPlayback(segment(0))!!.use { reader ->
            reader.awaitResponse()
            val bytes = ByteArray(8)
            while (reader.read(bytes, 0, bytes.size) != -1) { }
        }
        p.onPlaybackPosition(0.0, started = true)
        assertTrue(oldStarted.await(1, TimeUnit.SECONDS))
        assertTrue(p.warmForTime(playlist, 80.0))
        p.onPlaybackPosition(80.0)
        waitUntil { calls.contains(segment(8)) && p.cacheProgress()?.complete == true }
        assertEquals(2, oldCancelled.get())
        assertEquals(setOf(segment(8), segment(9)), calls.toList().drop(3).take(2).toSet())
        assertEquals(1, calls.count { it == segment(0) })
        p.openForPlayback(segment(0))!!.use { reader ->
            val bytes = ByteArray(8)
            assertEquals(8, reader.read(bytes, 0, bytes.size))
        }
        assertEquals("Seeking must reuse complete files", 1, calls.count { it == segment(0) })
    }

    @Test fun `continuous endpoint waits for each segments actual rotated key and init dependencies`() {
        val cache = cache()
        val firstKey = "https://cdn.test/v/key1"
        val secondKey = "https://cdn.test/v/key2"
        val init = "https://cdn.test/v/init"
        val releaseFirst = CountDownLatch(1)
        val releaseSecond = CountDownLatch(1)
        val keyStarted = CountDownLatch(2)
        val p = create(cache) { url, _, _, download ->
            if (url == firstKey || url == secondKey) {
                keyStarted.countDown()
                check((if (url == firstKey) releaseFirst else releaseSecond).await(3, TimeUnit.SECONDS))
            }
            write(url, download)
        }
        p.register(playlist, listOf(segment(0), segment(1)), true, context, listOf(10.0, 10.0),
            auxiliary = listOf(SegmentPrefetcher.Auxiliary(firstKey, true),
                SegmentPrefetcher.Auxiliary(secondKey, true), SegmentPrefetcher.Auxiliary(init, false)),
            dependencies = listOf(listOf(firstKey, init), listOf(secondKey, init)))
        for (url in listOf(segment(0), segment(1), init)) {
            p.openForPlayback(url)!!.use { reader ->
                reader.awaitResponse()
                val bytes = ByteArray(16)
                while (reader.read(bytes, 0, bytes.size) != -1) { }
            }
        }
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        try {
            assertTrue(keyStarted.await(1, TimeUnit.SECONDS))
            assertEquals(0.0, p.cacheProgress()!!.endSeconds, 0.001)
            assertFalse(p.cacheProgress()!!.complete)
            releaseFirst.countDown()
            waitUntil { p.cacheProgress()!!.endSeconds == 10.0 }
            assertFalse(p.cacheProgress()!!.complete)
            releaseSecond.countDown()
            waitUntil { p.cacheProgress()!!.complete }
        } finally { releaseFirst.countDown(); releaseSecond.countDown() }
    }

    @Test fun `space limited background resumes when position makes played files reclaimable`() {
        val cache = cache(budget = 220_000)
        // Isolate reclamation from races between two partial resources sharing the last disk bytes.
        val p = create(cache, maxConcurrent = 1) { url, _, _, download -> write(url, download, 80_000) }
        register(p, 4)
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        waitUntil { p.cacheProgress()?.spaceLimited == true && p.stats()["inflight"] == 0 }
        assertEquals(2, cache.stats()["files"])
        assertEquals(20.0, p.cacheProgress()!!.endSeconds, 0.001)
        p.onPlaybackPosition(10.0)
        waitUntil { p.cacheProgress()!!.endSeconds >= 30.0 }
        p.onPlaybackPosition(20.0)
        waitUntil { p.cacheProgress()!!.complete }
        assertTrue((cache.stats()["bytes"] as Long) <= 220_000L)
        assertTrue(calls.count { it == segment(0) } == 1)
    }

    @Test fun `late space failure cannot block a newer position that reclaimed storage`() {
        val cache = cache(budget = 220_000)
        val failed = CountDownLatch(1)
        val release = CountDownLatch(1)
        val failures = AtomicInteger()
        val p = create(cache, maxConcurrent = 1) { url, _, _, download ->
            try {
                write(url, download, 80_000)
            } catch (error: VideoCacheSpaceException) {
                if (url == segment(3) && failures.getAndIncrement() == 0) {
                    failed.countDown()
                    check(release.await(3, TimeUnit.SECONDS))
                }
                throw error
            }
        }
        register(p, 4)
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        try {
            waitUntil { p.cacheProgress()?.spaceLimited == true && p.stats()["inflight"] == 0 }
            p.onPlaybackPosition(10.0)
            assertTrue(failed.await(2, TimeUnit.SECONDS))
            p.onPlaybackPosition(20.0)
            release.countDown()
            waitUntil { p.cacheProgress()?.complete == true }
            assertEquals(2, calls.count { it == segment(3) })
            assertEquals(1, calls.count { it == segment(0) })
            assertTrue((cache.stats()["bytes"] as Long) <= 220_000L)
        } finally { release.countDown() }
    }

    @Test fun `oversized resource cannot spin on the temporary bytes freed by its own failure`() {
        val cache = cache(budget = 100_000L)
        val attempts = AtomicInteger()
        val p = create(cache) { url, _, _, download ->
            attempts.incrementAndGet()
            write(url, download, 200_000)
        }
        register(p, 1)
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        waitUntil { p.cacheProgress()?.spaceLimited == true && p.stats()["inflight"] == 0 }
        repeat(10) { p.onPlaybackPosition(0.0) }
        Thread.sleep(60)
        assertEquals(1, attempts.get())
        assertEquals(0L, cache.stats()["inflightBytes"])
        assertFalse(p.cacheProgress()!!.complete)
    }

    @Test fun `failed resources use finite backoff retries without discarding complete files`() {
        val cache = cache()
        val attempts = AtomicInteger()
        val p = create(cache) { url, _, _, download ->
            if (url == segment(2)) {
                attempts.incrementAndGet()
                throw IOException("offline fixture")
            }
            write(url, download)
        }
        register(p, 5)
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        waitUntil { attempts.get() == 3 && p.stats()["inflight"] == 0 }
        repeat(5) { p.onPlaybackPosition(0.0); p.hint(segment(0)) }
        Thread.sleep(100)
        assertEquals(3, attempts.get())
        assertEquals(4, cache.stats()["files"])
        assertEquals(20.0, p.cacheProgress()!!.endSeconds, 0.001)
        assertThrows(IOException::class.java) { p.openForPlayback(segment(2)) }
        assertFalse(p.cacheProgress()!!.complete)
    }

    @Test fun `authorization downgrade invalidates complete hits and blocks an old inflight commit`() {
        val cache = cache()
        val waiting = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        MediaHttp.session("https://cdn.test").use { network ->
            val p = create(cache) { url, _, _, download ->
                if (url == segment(1)) {
                    download.response(url, emptyMap(), 2)
                    download.append(byteArrayOf(1), 0, 1)
                    waiting.countDown()
                    try {
                        check(release.await(3, TimeUnit.SECONDS))
                        download.append(byteArrayOf(2), 0, 1)
                    } finally { finished.countDown() }
                } else write(url, download)
            }
            register(p, 2, context.copy(networkSession = network))
            p.onPlayerRequest(segment(0))
            p.onPlaybackPosition(0.0, started = true)
            try {
                assertTrue(waiting.await(1, TimeUnit.SECONDS))
                waitUntil { cache.stats()["files"] == 1 }
                network.restrictTo("https://public.test/index.m3u8")
                assertNull(p.openForPlayback(segment(0)))
                assertFalse(p.isKnownSegment(segment(1)))
            } finally { release.countDown() }
            assertTrue(finished.await(1, TimeUnit.SECONDS))
            waitUntil { p.stats()["inflight"] == 0 }
            assertEquals("Only the earlier complete file remains, inaccessible under old grant", 1, cache.stats()["files"])
        }
    }

    @Test fun `clear stops scheduling and cancelled late workers cannot refill cache`() {
        val cache = cache()
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val done = CountDownLatch(1)
        val p = create(cache) { url, _, _, download ->
            started.countDown()
            try {
                while (release.count > 0) {
                    try { release.await(20, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { }
                }
                write(url, download)
            } finally { done.countDown() }
        }
        register(p, 3)
        p.onPlayerRequest(segment(0))
        p.onPlaybackPosition(0.0, started = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        cache.clearAll()
        release.countDown()
        assertTrue(done.await(1, TimeUnit.SECONDS))
        waitUntil { p.stats()["inflight"] == 0 }
        p.onPlaybackPosition(10.0, started = true)
        assertFalse(p.isKnownSegment(segment(0)))
        assertEquals(0L, cache.stats()["bytes"])
        assertEquals(0L, cache.stats()["inflightBytes"])
    }

    @Test fun `no ENDLIST or unsupported alternate renditions remain passthrough without completeness`() {
        val p = create(cache())
        p.register(playlist, listOf(segment(0)), true, context, listOf(10.0), hasEndList = false)
        assertFalse(p.isKnownSegment(segment(0)))
        p.observePlaylist("#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI=\"audio.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nvideo.m3u8")
        register(p, 1)
        assertFalse(p.isKnownSegment(segment(0)))
        assertNull(p.cacheProgress())
        assertTrue(calls.isEmpty())
    }
}
