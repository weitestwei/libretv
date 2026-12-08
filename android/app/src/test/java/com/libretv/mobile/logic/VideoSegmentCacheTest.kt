package com.libretv.mobile.logic

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class VideoSegmentCacheTest {
    @get:Rule val temporary = TemporaryFolder()

    private fun cache(budget: Long = 4L * 1024 * 1024, timeoutMs: Long = 2000L) = VideoSegmentCache(
        temporary.newFolder(), budget, reserveBytes = 0L, usableSpace = { Long.MAX_VALUE },
        noProgressTimeoutMs = timeoutMs
    )

    private fun commit(cache: VideoSegmentCache, key: String, size: Int) {
        val download = cache.begin(key, { true }, {})
        download.response("https://cdn.test/$key", emptyMap(), size.toLong())
        download.append(ByteArray(size) { 3 }, 0, size)
        assertTrue(download.complete())
    }

    @Test fun `partial spool is readable but only complete bytes become atomic cache hits`() {
        val directory = temporary.newFolder()
        val cache = VideoSegmentCache(directory, reserveBytes = 0, usableSpace = { Long.MAX_VALUE })
        val download = cache.begin("owner/resource", { true }, {})
        download.response("https://cdn.test/segment", mapOf("Content-Type" to listOf("video/mp2t")), 4)
        val playback = download.open()
        playback.awaitResponse()
        try {
            download.append(byteArrayOf(1, 2), 0, 2)
            assertFalse(cache.contains("owner/resource"))
            assertTrue(directory.listFiles()!!.none { it.name.endsWith(".seg") })
            assertEquals(2L, cache.stats()["inflightBytes"])
            val buffer = ByteArray(4)
            assertEquals(2, playback.read(buffer, 0, 4))
            assertArrayEquals(byteArrayOf(1, 2, 0, 0), buffer)
            download.append(byteArrayOf(3, 4), 0, 2)
            assertTrue(download.complete())
            assertEquals(2, playback.read(buffer, 2, 2))
            assertArrayEquals(byteArrayOf(1, 2, 3, 4), buffer)
            assertEquals(-1, playback.read(buffer, 0, 1))
            assertTrue(cache.contains("owner/resource"))
            assertEquals(4L, cache.stats()["bytes"])
            assertEquals(0L, cache.stats()["inflightBytes"])
            assertEquals(1, directory.listFiles()!!.count { it.name.endsWith(".seg") })
        } finally { playback.close() }
    }

    @Test fun `truncated or failed downloads never replace complete entries`() {
        val cache = cache()
        commit(cache, "good", 4)
        val partial = cache.begin("broken", { true }, {})
        partial.response("https://cdn.test/broken", emptyMap(), 4)
        partial.append(byteArrayOf(1, 2), 0, 2)
        val failure = assertThrows(IOException::class.java) { partial.complete() }
        partial.fail(failure)
        assertTrue(cache.contains("good"))
        assertFalse(cache.contains("broken"))
        assertEquals(4L, cache.stats()["bytes"])
        assertEquals(0L, cache.stats()["inflightBytes"])
    }

    @Test fun `budget reclaims played files then pauses instead of deleting unread files`() {
        val cache = cache(budget = 200_000L)
        commit(cache, "played", 90_000)
        commit(cache, "unplayed", 90_000)
        cache.markReclaimable("played")
        commit(cache, "next", 90_000)
        assertFalse(cache.contains("played"))
        assertTrue(cache.contains("unplayed"))
        val full = cache.begin("full", { true }, {})
        assertThrows(VideoCacheSpaceException::class.java) { full.append(ByteArray(90_000), 0, 90_000) }
        full.fail(VideoCacheSpaceException())
        assertTrue(cache.spaceLimited)
        assertTrue(cache.contains("unplayed"))
        assertTrue(cache.contains("next"))
        assertEquals(180_000L, cache.stats()["bytes"])
    }

    @Test fun `free space reserve is independent from the configured budget`() {
        val cache = VideoSegmentCache(temporary.newFolder(), maxBytes = 1_000_000L,
            reserveBytes = 512L, usableSpace = { 600L })
        val download = cache.begin("resource", { true }, {})
        assertThrows(VideoCacheSpaceException::class.java) { download.append(ByteArray(100), 0, 100) }
        download.fail(VideoCacheSpaceException())
        assertFalse(cache.contains("resource"))
        assertTrue(cache.spaceLimited)
    }

    @Test fun `foreground streams a large resource through a bounded live tail on full disk`() {
        val cache = cache(budget = 100_000L)
        val download = cache.begin("foreground", { true }, {})
        val size = 2 * 1024 * 1024
        download.response("https://cdn.test/large", emptyMap(), size.toLong())
        val playback = download.open()
        val worker = FutureTask {
            val chunk = ByteArray(64 * 1024) { 7 }
            repeat(size / chunk.size) { download.append(chunk, 0, chunk.size) }
            download.complete()
        }
        val thread = Thread(worker).apply { isDaemon = true; start() }
        try {
            val buffer = ByteArray(8192)
            var total = 0L
            var sum = 0L
            while (true) {
                val read = playback.read(buffer, 0, buffer.size)
                if (read == -1) break
                total += read
                for (index in 0 until read) sum += buffer[index]
            }
            assertEquals(size.toLong(), total)
            assertEquals(size * 7L, sum)
            assertFalse(worker.get(2, TimeUnit.SECONDS))
            assertTrue(cache.spaceLimited)
            assertFalse(cache.contains("foreground"))
            assertTrue((cache.stats()["inflightBytes"] as Long) <= 100_000L)
        } finally { playback.close(); thread.join(2000) }
        assertEquals(0L, cache.stats()["inflightBytes"])
    }

    @Test fun `position retry can rejoin an available live tail after its earlier bytes were consumed`() {
        val cache = cache(budget = 100_000L)
        val download = cache.begin("foreground-retry", { true }, {})
        val chunkSize = 64 * 1024
        download.response("https://cdn.test/large", emptyMap(), 3L * chunkSize)
        val initial = download.open()
        val buffer = ByteArray(chunkSize)
        try {
            download.append(ByteArray(chunkSize) { 1 }, 0, chunkSize)
            assertEquals(chunkSize, initial.read(buffer, 0, buffer.size))
            download.append(ByteArray(chunkSize) { 2 }, 0, chunkSize)
            assertEquals(chunkSize, initial.read(buffer, 0, buffer.size))
            download.append(ByteArray(chunkSize) { 3 }, 0, chunkSize)
            initial.close()

            download.open().use { retry ->
                retry.awaitResponse()
                // The first live chunk is gone, but this retry only needs the unconsumed suffix.
                assertThrows(IOException::class.java) { retry.seekTo(chunkSize.toLong()) }
                retry.seekTo(2L * chunkSize)
                assertEquals(chunkSize, retry.read(buffer, 0, buffer.size))
                assertArrayEquals(ByteArray(chunkSize) { 3 }, buffer)
                assertFalse(download.complete())
                assertEquals(-1, retry.read(buffer, 0, 1))
            }
            assertFalse(cache.contains("foreground-retry"))
            assertEquals(0L, cache.stats()["inflightBytes"])
        } finally {
            initial.close()
            download.fail(IOException("Test finished"))
        }
    }

    @Test fun `no-progress reads are bounded and a later chunk does not require a second download`() {
        val cache = cache(timeoutMs = 100L)
        val download = cache.begin("slow", { true }, {})
        download.response("https://cdn.test/slow", emptyMap(), 2)
        val playback = download.open()
        try {
            val start = System.nanoTime()
            assertThrows(InterruptedIOException::class.java) { playback.read(ByteArray(1), 0, 1) }
            assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 1500)
            download.append(byteArrayOf(8, 9), 0, 2)
            download.complete()
            val bytes = ByteArray(2)
            assertEquals(2, playback.read(bytes, 0, 2))
            assertArrayEquals(byteArrayOf(8, 9), bytes)
        } finally { playback.close() }
    }

    @Test fun `old authorization cannot read or atomically commit received bytes`() {
        val cache = cache()
        val allowed = AtomicBoolean(true)
        val download = cache.begin("private", allowed::get, {})
        download.response("https://source.test/private", emptyMap(), 2)
        val playback = download.open()
        download.append(byteArrayOf(1, 2), 0, 2)
        allowed.set(false)
        try {
            assertThrows(IOException::class.java) { playback.read(ByteArray(2), 0, 2) }
            assertThrows(IOException::class.java) { download.complete() }
            download.fail(IOException("revoked"))
            assertFalse(cache.contains("private"))
        } finally { playback.close() }
        assertEquals(0L, cache.stats()["inflightBytes"])
    }

    @Test fun `clear cancels active writers and late completion cannot refill the new epoch`() {
        val cache = cache()
        commit(cache, "complete", 2)
        val cancelled = CountDownLatch(1)
        val download = cache.begin("late", { true }, { cancelled.countDown() })
        download.response("https://cdn.test/late", emptyMap(), 2)
        download.append(byteArrayOf(1), 0, 1)
        cache.clearAll()
        assertTrue(cancelled.await(1, TimeUnit.SECONDS))
        assertThrows(IOException::class.java) { download.append(byteArrayOf(2), 0, 1) }
        assertThrows(IOException::class.java) { download.complete() }
        assertFalse(cache.contains("late"))
        assertEquals(0, cache.stats()["files"])
        assertEquals(0L, cache.stats()["inflightBytes"])
    }

    @Test fun `active readers pin both complete and just committed spool files during eviction`() {
        val cache = cache(budget = 200_000L)
        val download = cache.begin("pinned", { true }, {})
        download.response("https://cdn.test/pinned", emptyMap(), 150_000)
        val playback = download.open()
        download.append(ByteArray(150_000), 0, 150_000)
        download.complete()
        cache.markReclaimable("pinned")
        val next = cache.begin("next", { true }, {})
        try {
            assertThrows(VideoCacheSpaceException::class.java) { next.append(ByteArray(100_000), 0, 100_000) }
            assertTrue(cache.contains("pinned"))
            assertEquals(1, playback.read(ByteArray(1), 0, 1))
        } finally { playback.close(); next.fail(VideoCacheSpaceException()) }
        commit(cache, "next-after-close", 100_000)
        assertFalse(cache.contains("pinned"))
    }

    @Test fun `registry management uses the same cache without resetting its configured limit`() {
        val root = temporary.newFolder()
        val cache = VideoCacheRegistry.get(root, 123_456L)
        assertEquals(123_456L, VideoCacheRegistry.stats(root)["maxBytes"])
        assertSame(cache, VideoCacheRegistry.get(root, 123_456L))
        assertEquals(0L, VideoCacheRegistry.clearAll(root)["bytes"])
    }
}
