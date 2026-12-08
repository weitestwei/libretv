package com.libretv.mobile.logic

import com.libretv.mobile.net.MediaHttp
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class SegmentPrefetcherTest {

    private val calls = Collections.synchronizedList(mutableListOf<String>())
    private val cancelled = Collections.synchronizedList(mutableListOf<String>())
    private var prefetcher: SegmentPrefetcher? = null

    @After
    fun tearDown() {
        prefetcher?.shutdown()
        prefetcher = null
    }

    private fun segment(i: Int) = "https://cdn.example.com/v/a/seg$i.ts"

    private fun waitUntil(timeoutMs: Long = 2000, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            if (cond()) return
            Thread.sleep(10)
        }
        throw AssertionError("等待条件超时")
    }

    @Test
    fun `登记后不盲目预取，hint 才启动窗口`() {
        val p = SegmentPrefetcher(
            fetch = { url, _, _ ->
                calls.add(url)
                ByteArray(8)
            },
            ahead = 2,
            maxConcurrent = 2
        )
        prefetcher = p
        p.register("https://cdn.example.com/v/a/index.m3u8", (0..9).map { segment(it) }, true, SegmentPrefetcher.Context(null, "UA"))
        Thread.sleep(80)
        assertTrue(calls.isEmpty())

        p.hint(segment(0))
        waitUntil { calls.contains(segment(1)) }
        assertFalse(calls.contains(segment(0)))
        assertFalse(calls.contains(segment(3)))
    }

    @Test
    fun `seek 大跨度跳转丢弃旧窗口并取消在途下载`() {
        val gate = CountDownLatch(1)
        val p = SegmentPrefetcher(
            fetch = { url, _, task ->
                calls.add(url)
                // 模拟慢网络：要么 gate 打开，要么被 cancel 立即返回
                while (!task.cancelled && gate.count > 0) {
                    Thread.sleep(10)
                }
                if (task.cancelled) {
                    cancelled.add(url)
                    null
                } else {
                    ByteArray(8)
                }
            },
            ahead = 2,
            maxConcurrent = 2
        )
        prefetcher = p
        p.register("https://cdn.example.com/v/a/index.m3u8", (0..11).map { segment(it) }, true, SegmentPrefetcher.Context(null, "UA"))

        p.hint(segment(0), includeCurrent = true)
        waitUntil { calls.contains(segment(0)) && calls.contains(segment(1)) }

        // 跳到第 8 片：旧窗口的 seg2/seg3 不应再排队，新窗口 seg9/seg10 立即开拉
        p.onPlayerRequest(segment(8))
        p.hint(segment(8), includeCurrent = false)
        waitUntil { calls.contains(segment(9)) && calls.contains(segment(10)) }
        assertFalse(calls.contains(segment(2)))
        assertFalse(calls.contains(segment(3)))

        gate.countDown()
        waitUntil { cancelled.contains(segment(0)) && cancelled.contains(segment(1)) }
        waitUntil { p.get(segment(9)) != null }
        assertEquals(ByteArray(8).toList(), p.get(segment(9))?.toList())
    }

    @Test
    fun `相同列表和请求头重复登记保留缓存及在途任务`() {
        val gate = CountDownLatch(1)
        val context = SegmentPrefetcher.Context("https://api.example.com/", "UA")
        val playlist = "https://cdn.example.com/v/a/index.m3u8"
        val p = SegmentPrefetcher(
            fetch = { url, _, _ ->
                calls.add(url)
                gate.await(5, TimeUnit.SECONDS)
                ByteArray(8)
            },
            ahead = 2,
            maxConcurrent = 2
        )
        prefetcher = p
        p.register(playlist, (0..2).map { segment(it) }, true, context)
        p.put(segment(0), ByteArray(8))
        p.hint(segment(0), includeCurrent = false)
        waitUntil { calls.contains(segment(1)) }

        p.register(playlist, (0..2).map { segment(it) }, true, context.copy())
        assertEquals(8, p.get(segment(0))?.size)
        assertEquals(2, p.stats()["inflight"])
        gate.countDown()
    }

    @Test
    fun `attaching cancellation after a task was cancelled immediately cancels the call`() {
        val task = SegmentPrefetcher.Task()
        task.cancel()
        var cancelledCall = false
        task.cancelAction = { cancelledCall = true }
        assertTrue(cancelledCall)
        assertTrue(task.cancelled)
    }

    @Test
    fun `authorization downgrade evicts cache and cannot store old capture metadata`() {
        MediaHttp.session("https://cdn.example.com").use { network ->
            val context = SegmentPrefetcher.Context(null, "UA", network)
            val p = SegmentPrefetcher(fetch = { _, _, _ -> ByteArray(8) })
            prefetcher = p
            val playlist = "https://cdn.example.com/v/a/index.m3u8"
            val version = network.authorizationVersion
            p.register(playlist, listOf(segment(0)), true, context, authorizationVersion = version)
            p.put(segment(0), ByteArray(8), network, version)
            assertEquals(8, p.get(segment(0))?.size)

            network.restrictTo("https://public.example.com/master.m3u8")
            assertNull(p.get(segment(0)))
            assertFalse(p.isKnownSegment(segment(0)))
            p.put(segment(0), ByteArray(8), network, version)
            p.register(playlist, listOf(segment(0)), true, context, authorizationVersion = version)
            assertNull(p.get(segment(0)))
            assertFalse(p.isKnownSegment(segment(0)))
        }
    }

    @Test
    fun `completed old prefetch cannot repopulate cache after source revocation`() {
        MediaHttp.session("https://cdn.example.com").use { network ->
            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            val finished = CountDownLatch(1)
            val p = SegmentPrefetcher(fetch = { _, _, _ ->
                started.countDown()
                release.await(2, TimeUnit.SECONDS)
                finished.countDown()
                ByteArray(8)
            }, ahead = 1, maxConcurrent = 1)
            prefetcher = p
            val context = SegmentPrefetcher.Context(null, "UA", network)
            p.register("https://cdn.example.com/v/a/index.m3u8", listOf(segment(0)), true, context)
            p.hint(segment(0), includeCurrent = true)
            assertTrue(started.await(1, TimeUnit.SECONDS))
            MediaHttp.revokeOrigin("https://CDN.example.com:443")
            assertNull(p.get(segment(0)))
            release.countDown()
            assertTrue(finished.await(1, TimeUnit.SECONDS))
            p.shutdown()
            assertNull(p.get(segment(0)))
            assertEquals(0, p.stats()["sessions"])
        }
    }

    @Test
    fun `closing media session invalidates cached bytes before another player read`() {
        val network = MediaHttp.session("https://cdn.example.com")
        val p = SegmentPrefetcher(fetch = { _, _, _ -> ByteArray(8) })
        prefetcher = p
        p.register("https://cdn.example.com/v/a/index.m3u8", listOf(segment(0)), true,
            SegmentPrefetcher.Context(null, "UA", network))
        p.put(segment(0), ByteArray(8), network)
        network.close()
        assertNull(p.get(segment(0)))
        assertFalse(p.isKnownSegment(segment(0)))
    }

    @Test
    fun `playback takeover returns while the cancelled fetch still holds its slot`() {
        val started = CountDownLatch(1)
        val cancellationReceived = CountDownLatch(1)
        val release = CountDownLatch(1)
        val nextStarted = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { url, _, task ->
            calls.add(url)
            if (url == segment(0)) {
                task.cancelAction = { cancellationReceived.countDown() }
                started.countDown()
                check(release.await(5, TimeUnit.SECONDS))
                byteArrayOf(1)
            } else {
                nextStarted.countDown()
                byteArrayOf(2)
            }
        }, ahead = 1, maxConcurrent = 1)
        prefetcher = p
        p.register(PLAYLIST, (0..1).map { segment(it) }, true, CONTEXT)
        p.hint(segment(0), includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))

        val takeover = FutureTask { p.takeForPlayback(segment(0)) }
        val player = Thread(takeover, "test-playback-takeover").apply { isDaemon = true }
        player.start()
        try {
            assertTrue(cancellationReceived.await(1, TimeUnit.SECONDS))
            assertNull(takeover.get(1, TimeUnit.SECONDS))
            assertEquals("The old fetch must still be blocked", 1L, release.count)
            assertEquals(1, p.stats()["inflight"])
            assertEquals(1, p.stats()["pending"])
            assertEquals(1L, nextStarted.count)
            assertEquals(listOf(segment(0)), calls.toList())
        } finally {
            release.countDown()
            player.join(2000)
        }
        assertTrue(nextStarted.await(1, TimeUnit.SECONDS))
        waitUntil { p.stats()["inflight"] == 0 }
        assertNull(p.get(segment(0)))
        assertArrayEquals(byteArrayOf(2), p.get(segment(1)))
    }

    @Test
    fun `takeover removes a pending URL without poisoning a later hint`() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { url, _, _ ->
            calls.add(url)
            if (url == segment(0)) {
                started.countDown()
                check(release.await(5, TimeUnit.SECONDS))
            }
            byteArrayOf(3)
        }, ahead = 1, maxConcurrent = 1)
        prefetcher = p
        p.register(PLAYLIST, (0..1).map { segment(it) }, true, CONTEXT)
        p.hint(segment(0), includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        try {
            assertEquals(1, p.stats()["pending"])
            assertNull(p.takeForPlayback(segment(1)))
            assertEquals(0, p.stats()["pending"])
        } finally {
            release.countDown()
        }
        waitUntil { p.stats()["inflight"] == 0 }
        assertEquals(listOf(segment(0)), calls.toList())
        assertNull(p.takeForPlayback(segment(1)))
        p.hint(segment(1), includeCurrent = true)
        waitUntil { p.get(segment(1)) != null }
        assertEquals(listOf(segment(0), segment(1)), calls.toList())
    }

    @Test
    fun `takeover rechecks and preserves a completed cache entry`() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val bytes = byteArrayOf(4, 5)
        val p = SegmentPrefetcher(fetch = { _, _, _ ->
            started.countDown()
            check(release.await(5, TimeUnit.SECONDS))
            bytes
        }, maxConcurrent = 1)
        prefetcher = p
        p.register(PLAYLIST, listOf(segment(0)), true, CONTEXT)
        p.hint(segment(0), includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        try {
            assertNull(p.get(segment(0)))
            release.countDown()
            waitUntil { p.stats()["inflight"] == 0 }
            assertSame(bytes, p.takeForPlayback(segment(0)))
            assertSame(bytes, p.takeForPlayback(segment(0)))
            assertEquals(1, p.stats()["cachedSegments"])
            assertEquals(2L, p.stats()["cacheBytes"])
        } finally {
            release.countDown()
        }
    }

    @Test
    fun `late cancelled completion cannot overwrite playback cache fill`() {
        val started = CountDownLatch(1)
        val cancellationReceived = CountDownLatch(1)
        val release = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { _, _, task ->
            task.cancelAction = { cancellationReceived.countDown() }
            started.countDown()
            check(release.await(5, TimeUnit.SECONDS))
            byteArrayOf(1)
        }, maxConcurrent = 1)
        prefetcher = p
        p.register(PLAYLIST, listOf(segment(0)), true, CONTEXT)
        p.hint(segment(0), includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        val playbackBytes = byteArrayOf(7, 8, 9)
        try {
            assertNull(p.takeForPlayback(segment(0)))
            assertTrue(cancellationReceived.await(1, TimeUnit.SECONDS))
            p.put(segment(0), playbackBytes)
            assertSame(playbackBytes, p.takeForPlayback(segment(0)))
        } finally {
            release.countDown()
        }
        waitUntil { p.stats()["inflight"] == 0 }
        assertSame(playbackBytes, p.get(segment(0)))
        assertEquals(3L, p.stats()["cacheBytes"])
    }

    @Test
    fun `old same URL task cannot publish bytes or remove its replacement`() {
        val oldStarted = CountDownLatch(1)
        val newStarted = CountDownLatch(1)
        val oldCancelled = CountDownLatch(1)
        val newCancelled = CountDownLatch(1)
        val releaseOld = CountDownLatch(1)
        val releaseNew = CountDownLatch(1)
        val attempts = AtomicInteger()
        val p = SegmentPrefetcher(fetch = { _, _, task ->
            when (attempts.incrementAndGet()) {
                1 -> {
                    task.cancelAction = { oldCancelled.countDown() }
                    oldStarted.countDown()
                    check(releaseOld.await(5, TimeUnit.SECONDS))
                    byteArrayOf(1)
                }
                2 -> {
                    task.cancelAction = { newCancelled.countDown() }
                    newStarted.countDown()
                    check(releaseNew.await(5, TimeUnit.SECONDS))
                    byteArrayOf(2)
                }
                else -> byteArrayOf(3)
            }
        }, maxConcurrent = 2)
        prefetcher = p
        p.register(PLAYLIST, listOf(segment(0)), true, CONTEXT)
        p.hint(segment(0), includeCurrent = true)
        assertTrue(oldStarted.await(1, TimeUnit.SECONDS))
        try {
            assertNull(p.takeForPlayback(segment(0)))
            assertTrue(oldCancelled.await(1, TimeUnit.SECONDS))
            p.hint(segment(0), includeCurrent = true)
            assertTrue(newStarted.await(1, TimeUnit.SECONDS))
            assertEquals(2, p.stats()["inflight"])
            releaseOld.countDown()
            waitUntil { p.stats()["inflight"] == 1 }
            assertNull(p.get(segment(0)))
            p.hint(segment(0), includeCurrent = true)
            assertEquals(2, attempts.get())
            assertEquals(0, p.stats()["pending"])
            assertNull(p.takeForPlayback(segment(0)))
            assertTrue("Replacement must still be addressable for cancellation",
                newCancelled.await(1, TimeUnit.SECONDS))
        } finally {
            releaseOld.countDown()
            releaseNew.countDown()
        }
        waitUntil { p.stats()["inflight"] == 0 }
        assertNull(p.get(segment(0)))
        p.hint(segment(0), includeCurrent = true)
        waitUntil { p.get(segment(0)) != null }
        assertArrayEquals(byteArrayOf(3), p.get(segment(0)))
        assertEquals(3, attempts.get())
    }

    @Test
    fun `cancellation callback can wait for another caller without holding prefetcher lock`() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val callbackEntered = CountDownLatch(1)
        val releaseCallback = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { _, _, task ->
            task.cancelAction = {
                callbackEntered.countDown()
                check(releaseCallback.await(5, TimeUnit.SECONDS))
            }
            started.countDown()
            check(release.await(5, TimeUnit.SECONDS))
            null
        }, maxConcurrent = 1)
        prefetcher = p
        p.register(PLAYLIST, listOf(segment(0)), true, CONTEXT)
        p.hint(segment(0), includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        val takeover = FutureTask { p.takeForPlayback(segment(0)) }
        val player = Thread(takeover, "test-cancel-callback").apply { isDaemon = true }
        val readState = FutureTask { p.stats() }
        val reader = Thread(readState, "test-prefetch-state").apply { isDaemon = true }
        player.start()
        try {
            assertTrue(callbackEntered.await(1, TimeUnit.SECONDS))
            reader.start()
            assertEquals(1, readState.get(1, TimeUnit.SECONDS)["inflight"])
        } finally {
            releaseCallback.countDown()
            release.countDown()
            player.join(2000)
            reader.join(2000)
        }
        assertNull(takeover.get(1, TimeUnit.SECONDS))
    }

    @Test
    fun `seek retains occupied slots and only starts the latest window after cleanup`() {
        val started = CountDownLatch(1)
        val cancelledCall = CountDownLatch(1)
        val release = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { url, _, task ->
            calls.add(url)
            if (url == segment(0)) {
                task.cancelAction = { cancelledCall.countDown() }
                started.countDown()
                check(release.await(5, TimeUnit.SECONDS))
            }
            byteArrayOf(6)
        }, ahead = 1, maxConcurrent = 1)
        prefetcher = p
        p.register(PLAYLIST, (0..15).map { segment(it) }, true, CONTEXT,
            durations = List(16) { 10.0 })
        p.hint(segment(0), includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        try {
            p.onPlayerRequest(segment(8))
            assertTrue(cancelledCall.await(1, TimeUnit.SECONDS))
            p.hint(segment(8))
            assertEquals(1, p.stats()["inflight"])
            assertEquals(1, p.stats()["pending"])
            assertTrue(p.warmForTime(PLAYLIST, 120.0, ahead = 1))
            assertEquals(1, p.stats()["inflight"])
            assertEquals(2, p.stats()["pending"])
            assertEquals(listOf(segment(0)), calls.toList())
        } finally {
            release.countDown()
        }
        waitUntil { p.stats()["inflight"] == 0 && p.stats()["pending"] == 0 }
        assertEquals(listOf(segment(0), segment(12), segment(13)), calls.toList())
        assertNull(p.takeForPlayback(segment(0)))
        assertArrayEquals(byteArrayOf(6), p.takeForPlayback(segment(12)))
    }

    @Test
    fun `playback takeover invalidates authorization before using cached bytes or tasks`() {
        MediaHttp.session("https://cdn.example.com").use { network ->
            val started = CountDownLatch(1)
            val cancelledCall = CountDownLatch(1)
            val release = CountDownLatch(1)
            val p = SegmentPrefetcher(fetch = { _, _, task ->
                task.cancelAction = { cancelledCall.countDown() }
                started.countDown()
                check(release.await(5, TimeUnit.SECONDS))
                byteArrayOf(1)
            }, ahead = 1, maxConcurrent = 1)
            prefetcher = p
            val context = CONTEXT.copy(networkSession = network)
            val version = network.authorizationVersion
            p.register(PLAYLIST, (0..1).map { segment(it) }, true, context)
            p.put(segment(0), byteArrayOf(2), network, version)
            p.hint(segment(0))
            assertTrue(started.await(1, TimeUnit.SECONDS))
            try {
                network.restrictTo("https://public.example.com/master.m3u8")
                assertNull(p.takeForPlayback(segment(0)))
                assertTrue(cancelledCall.await(1, TimeUnit.SECONDS))
                assertEquals(0, p.stats()["sessions"])
                assertEquals(0, p.stats()["cachedSegments"])
                assertEquals(1, p.stats()["inflight"])
                p.put(segment(0), byteArrayOf(3), network, version)
                assertNull(p.takeForPlayback(segment(0)))
            } finally {
                release.countDown()
            }
            waitUntil { p.stats()["inflight"] == 0 }
            assertNull(p.takeForPlayback(segment(1)))
        }
    }

    @Test
    fun `登记 key 和 init 后优先预取并可被播放器接管`() {
        val key = "https://cdn.example.com/v/a/key.bin"
        val init = "https://cdn.example.com/v/a/init.mp4"
        val p = SegmentPrefetcher(
            fetch = { url, _, _ ->
                calls.add(url)
                byteArrayOf(url.length.toByte())
            },
            ahead = 2,
            maxConcurrent = 1
        )
        prefetcher = p
        p.register(
            PLAYLIST,
            (0..2).map { segment(it) },
            true,
            CONTEXT,
            List(3) { 4.0 },
            auxiliary = listOf(
                SegmentPrefetcher.Auxiliary(key, true),
                SegmentPrefetcher.Auxiliary(init, false)
            )
        )
        waitUntil { p.get(key) != null }
        waitUntil { p.get(init) != null }
        assertEquals(listOf(key, init), calls.toList())
        // key/init 不进入媒体时间轴：hint 它们不会启动分片窗口
        p.hint(key)
        Thread.sleep(60)
        assertEquals(listOf(key, init), calls.toList())
        assertNull(p.takeForPlayback(segment(0)))
    }

    @Test
    fun `seek 大跨度保留在途 key 预取`() {
        val key = "https://cdn.example.com/v/a/key.bin"
        val keyStarted = CountDownLatch(1)
        val releaseKey = CountDownLatch(1)
        val keyCancelled = CountDownLatch(1)
        val mediaStarted = CountDownLatch(1)
        val mediaCancelled = CountDownLatch(1)
        val p = SegmentPrefetcher(
            fetch = { url, _, task ->
                if (url == key) {
                    task.cancelAction = { keyCancelled.countDown() }
                    keyStarted.countDown()
                    releaseKey.await(5, TimeUnit.SECONDS)
                    byteArrayOf(7)
                } else {
                    task.cancelAction = { mediaCancelled.countDown() }
                    mediaStarted.countDown()
                    while (!task.cancelled) Thread.sleep(10)
                    null
                }
            },
            ahead = 2,
            maxConcurrent = 2
        )
        prefetcher = p
        p.register(
            PLAYLIST,
            (0..9).map { segment(it) },
            true,
            CONTEXT,
            List(10) { 10.0 },
            auxiliary = listOf(SegmentPrefetcher.Auxiliary(key, true))
        )
        assertTrue(keyStarted.await(1, TimeUnit.SECONDS))
        p.hint(segment(0))
        assertTrue(mediaStarted.await(1, TimeUnit.SECONDS))
        p.warmForTime(PLAYLIST, 80.0, 2)
        assertTrue(mediaCancelled.await(1, TimeUnit.SECONDS))
        assertEquals(1L, keyCancelled.count)
        releaseKey.countDown()
        waitUntil { p.get(key) != null }
    }

    @Test
    fun `辅助资源变化会重新登记但保留媒体缓存`() {
        val firstKey = "https://cdn.example.com/v/a/key.bin"
        val secondKey = "https://cdn.example.com/v/a/key2.bin"
        val p = SegmentPrefetcher(fetch = { _, _, _ -> byteArrayOf(1) }, ahead = 1, maxConcurrent = 1)
        prefetcher = p
        p.register(
            PLAYLIST, (0..1).map { segment(it) }, true, CONTEXT, listOf(4.0, 4.0),
            auxiliary = listOf(SegmentPrefetcher.Auxiliary(firstKey, true))
        )
        waitUntil { p.get(firstKey) != null }
        p.put(segment(0), byteArrayOf(2))
        p.register(
            PLAYLIST, (0..1).map { segment(it) }, true, CONTEXT, listOf(4.0, 4.0),
            auxiliary = listOf(SegmentPrefetcher.Auxiliary(secondKey, true))
        )
        assertArrayEquals(byteArrayOf(2), p.takeForPlayback(segment(0)))
        waitUntil { p.get(secondKey) != null }
    }

    companion object {
        private const val PLAYLIST = "https://cdn.example.com/v/a/index.m3u8"
        private val CONTEXT = SegmentPrefetcher.Context(null, "UA")
    }
}
