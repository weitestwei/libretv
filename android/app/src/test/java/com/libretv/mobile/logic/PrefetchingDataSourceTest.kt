package com.libretv.mobile.logic

import android.net.TestUri
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import com.libretv.mobile.net.MediaHttp
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

@UnstableApi
class PrefetchingDataSourceTest {
    private var prefetcher: SegmentPrefetcher? = null

    @After
    fun tearDown() {
        prefetcher?.shutdown()
        prefetcher = null
    }

    @Test
    fun `cache miss opens original DataSpec before the cancelled fetch finishes and fills cache`() {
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
        p.register(PLAYLIST, listOf(SEGMENT), true, CONTEXT)
        p.hint(SEGMENT, includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        val expected = byteArrayOf(4, 5, 6)
        val upstream = RecordingDataSource(expected)
        val source = PrefetchingDataSource(upstream, p, CONTEXT)
        val spec = request(SEGMENT)
            .setHttpRequestHeaders(mapOf("X-Media-Token" to "test"))
            .setKey("segment-key")
            .setFlags(DataSpec.FLAG_ALLOW_GZIP)
            .setCustomData(Any())
            .build()
        val opened = FutureTask { source.open(spec) }
        val player = Thread(opened, "test-player-open").apply { isDaemon = true }
        player.start()
        try {
            assertTrue(cancellationReceived.await(1, TimeUnit.SECONDS))
            assertEquals(3L, opened.get(1, TimeUnit.SECONDS))
            assertEquals("The prefetch worker must still be blocked", 1L, release.count)
            assertSame(spec, upstream.openedSpecs.single())
            assertEquals(1, p.stats()["inflight"])
            val buffer = ByteArray(8)
            assertEquals(3, source.read(buffer, 2, 6))
            assertArrayEquals(expected, buffer.copyOfRange(2, 5))
            assertEquals(C.RESULT_END_OF_INPUT, source.read(buffer, 0, buffer.size))
            assertArrayEquals(expected, p.get(SEGMENT))
        } finally {
            release.countDown()
            player.join(2000)
            source.close()
        }
        waitUntil { p.stats()["inflight"] == 0 }
        assertArrayEquals(expected, p.get(SEGMENT))
    }

    @Test
    fun `cache hits avoid upstream and zero length reads return zero even after EOF`() {
        val p = idlePrefetcher()
        p.register(PLAYLIST, listOf(SEGMENT), true, CONTEXT)
        p.put(SEGMENT, byteArrayOf(7, 8))
        val upstream = RecordingDataSource(byteArrayOf(1))
        val source = PrefetchingDataSource(upstream, p, CONTEXT)
        val spec = request(SEGMENT).build()
        try {
            assertEquals(2L, source.open(spec))
            assertTrue(upstream.openedSpecs.isEmpty())
            assertSame(spec.uri, source.uri)
            val buffer = ByteArray(4) { 9 }
            assertEquals(0, source.read(buffer, 1, 0))
            assertArrayEquals(byteArrayOf(9, 9, 9, 9), buffer)
            assertEquals(2, source.read(buffer, 1, 2))
            assertArrayEquals(byteArrayOf(9, 7, 8, 9), buffer)
            assertEquals(0, source.read(buffer, 0, 0))
            assertEquals(C.RESULT_END_OF_INPUT, source.read(buffer, 0, 1))
            assertEquals(0, source.read(buffer, 0, 0))
            assertEquals(0, upstream.readCalls)
            assertArrayEquals(byteArrayOf(7, 8), p.get(SEGMENT))
        } finally {
            source.close()
        }
    }

    @Test
    fun `prefetched key is served without opening upstream`() {
        val key = "https://cdn.example.com/v/a/key.bin"
        val p = SegmentPrefetcher(fetch = { _, _, _ -> byteArrayOf(9, 9) }).also { prefetcher = it }
        p.register(
            PLAYLIST, listOf(SEGMENT), true, CONTEXT, listOf(4.0),
            auxiliary = listOf(SegmentPrefetcher.Auxiliary(key, true))
        )
        waitUntil { p.get(key) != null }
        val upstream = RecordingDataSource(byteArrayOf(1))
        val source = PrefetchingDataSource(upstream, p, CONTEXT)
        try {
            assertEquals(2L, source.open(request(key).build()))
            assertTrue(upstream.openedSpecs.isEmpty())
            val buffer = ByteArray(4)
            assertEquals(2, source.read(buffer, 0, buffer.size))
            assertArrayEquals(byteArrayOf(9, 9, 0, 0), buffer)
            assertEquals(C.RESULT_END_OF_INPUT, source.read(buffer, 0, buffer.size))
        } finally {
            source.close()
        }
    }

    @Test
    fun `key fetched by playback is captured into the prefetch cache`() {
        val key = "https://cdn.example.com/v/a/key.bin"
        val p = SegmentPrefetcher(fetch = { _, _, _ -> null }).also { prefetcher = it }
        p.register(
            PLAYLIST, listOf(SEGMENT), true, CONTEXT, listOf(4.0),
            auxiliary = listOf(SegmentPrefetcher.Auxiliary(key, true))
        )
        waitUntil { p.stats()["inflight"] == 0 }
        val expected = byteArrayOf(4, 5)
        val upstream = RecordingDataSource(expected)
        val source = PrefetchingDataSource(upstream, p, CONTEXT)
        try {
            assertEquals(2L, source.open(request(key).build()))
            assertEquals(1, upstream.openedSpecs.size)
            val buffer = ByteArray(2)
            assertEquals(2, source.read(buffer, 0, buffer.size))
            assertEquals(C.RESULT_END_OF_INPUT, source.read(buffer, 0, 1))
            assertArrayEquals(expected, buffer)
            assertArrayEquals(expected, p.get(key))
        } finally {
            source.close()
        }
    }

    @Test
    fun `partial range and non GET requests pass original DataSpec through without cache fill`() {
        val p = idlePrefetcher()
        p.register(PLAYLIST, listOf(SEGMENT), true, CONTEXT)
        val cached = byteArrayOf(7, 8, 9)
        p.put(SEGMENT, cached)
        val specs = listOf(
            request(SEGMENT).setPosition(1).build(),
            request(SEGMENT).setLength(2).build(),
            request(SEGMENT).setHttpMethod(DataSpec.HTTP_METHOD_HEAD).build(),
            request(SEGMENT).setHttpMethod(DataSpec.HTTP_METHOD_POST)
                .setHttpBody(byteArrayOf(1, 2)).build(),
            request(SEGMENT).setHttpRequestHeaders(mapOf("rAnGe" to "bytes=1-2")).build()
        )
        for (spec in specs) {
            val upstream = RecordingDataSource(byteArrayOf(1, 2))
            val source = PrefetchingDataSource(upstream, p, CONTEXT)
            try {
                assertEquals(2L, source.open(spec))
                assertSame(spec, upstream.openedSpecs.single())
                val buffer = ByteArray(4)
                assertEquals(2, source.read(buffer, 0, buffer.size))
                assertEquals(C.RESULT_END_OF_INPUT, source.read(buffer, 0, buffer.size))
                assertSame(cached, p.get(SEGMENT))
            } finally {
                source.close()
            }
        }
    }

    @Test
    fun `range request leaves active prefetch running`() {
        val started = CountDownLatch(1)
        val cancelledCall = CountDownLatch(1)
        val release = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { _, _, task ->
            task.cancelAction = { cancelledCall.countDown() }
            started.countDown()
            check(release.await(5, TimeUnit.SECONDS))
            byteArrayOf(9)
        }, maxConcurrent = 1)
        prefetcher = p
        p.register(PLAYLIST, listOf(SEGMENT), true, CONTEXT)
        p.hint(SEGMENT, includeCurrent = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        val upstream = RecordingDataSource(byteArrayOf(1))
        val source = PrefetchingDataSource(upstream, p, CONTEXT)
        val spec = request(SEGMENT).setPosition(1).build()
        try {
            assertEquals(1L, source.open(spec))
            assertSame(spec, upstream.openedSpecs.single())
            assertEquals(1L, cancelledCall.count)
            assertEquals(1, p.stats()["inflight"])
        } finally {
            release.countDown()
            source.close()
        }
        waitUntil { p.stats()["inflight"] == 0 }
        assertArrayEquals(byteArrayOf(9), p.get(SEGMENT))
    }

    @Test
    fun `unknown URL passes original request through and is not cached`() {
        val p = idlePrefetcher()
        val upstream = RecordingDataSource(byteArrayOf(2, 3))
        val source = PrefetchingDataSource(upstream, p, CONTEXT)
        val spec = request("https://cdn.example.com/unknown.bin")
            .setHttpRequestHeaders(mapOf("X-Media-Token" to "test"))
            .build()
        try {
            assertEquals(2L, source.open(spec))
            assertSame(spec, upstream.openedSpecs.single())
            val buffer = ByteArray(4)
            assertEquals(0, source.read(buffer, 0, 0))
            assertEquals(0, upstream.readCalls)
            assertEquals(2, source.read(buffer, 0, buffer.size))
            assertEquals(C.RESULT_END_OF_INPUT, source.read(buffer, 0, buffer.size))
            assertNull(p.get(spec.uri.toString()))
        } finally {
            source.close()
        }
    }

    @Test
    fun `cached read rejects a closed or downgraded playback session`() {
        for (closeSession in listOf(false, true)) {
            MediaHttp.session("https://cdn.example.com").use { network ->
                val p = idlePrefetcher()
                val context = CONTEXT.copy(networkSession = network)
                p.register(PLAYLIST, listOf(SEGMENT), true, context)
                p.put(SEGMENT, byteArrayOf(2, 3), network)
                val upstream = RecordingDataSource(byteArrayOf(1))
                val source = PrefetchingDataSource(upstream, p, context)
                try {
                    assertEquals(2L, source.open(request(SEGMENT).build()))
                    assertTrue(upstream.openedSpecs.isEmpty())
                    if (closeSession) network.close()
                    else network.restrictTo("https://public.example.com/master.m3u8")
                    assertThrows(IOException::class.java) { source.read(ByteArray(1), 0, 1) }
                    assertNull(p.takeForPlayback(SEGMENT))
                } finally {
                    source.close()
                    p.shutdown()
                }
            }
        }
    }

    @Test
    fun `capture completed under an old authorization version is not cached`() {
        MediaHttp.session("https://cdn.example.com").use { network ->
            val p = idlePrefetcher()
            val context = CONTEXT.copy(networkSession = network)
            p.register(PLAYLIST, listOf(SEGMENT), true, context)
            val upstream = RecordingDataSource(byteArrayOf(2, 3)).apply {
                redirectUri = TestUri("https://public.example.com/seg.ts")
            }
            val source = PrefetchingDataSource(upstream, p, context)
            try {
                assertEquals(2L, source.open(request(SEGMENT).build()))
                val buffer = ByteArray(4)
                assertEquals(2, source.read(buffer, 0, buffer.size))
                network.restrictTo("https://public.example.com/master.m3u8")
                assertEquals(C.RESULT_END_OF_INPUT, source.read(buffer, 0, buffer.size))
                assertNull(p.get(SEGMENT))
            } finally {
                source.close()
            }
        }
    }

    private fun idlePrefetcher(): SegmentPrefetcher = SegmentPrefetcher(fetch = { _, _, _ ->
        throw AssertionError("No background fetch expected")
    }).also { prefetcher = it }

    private fun request(url: String) = DataSpec.Builder().setUri(TestUri(url))

    private fun waitUntil(condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2)
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(10)
        }
        throw AssertionError("Timed out waiting for prefetch cleanup")
    }

    private class RecordingDataSource(private val bytes: ByteArray) : DataSource {
        val openedSpecs = mutableListOf<DataSpec>()
        var readCalls = 0
        var redirectUri: Uri? = null
        private var currentUri: Uri? = null
        private var position = 0

        override fun addTransferListener(transferListener: TransferListener) = Unit

        override fun open(dataSpec: DataSpec): Long {
            openedSpecs.add(dataSpec)
            currentUri = redirectUri ?: dataSpec.uri
            position = 0
            return bytes.size.toLong()
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            readCalls++
            if (length == 0) return 0
            if (position == bytes.size) return C.RESULT_END_OF_INPUT
            val count = minOf(length, bytes.size - position)
            System.arraycopy(bytes, position, buffer, offset, count)
            position += count
            return count
        }

        override fun getUri(): Uri? = currentUri
        override fun getResponseHeaders(): Map<String, List<String>> = emptyMap()
        override fun close() = Unit
    }

    companion object {
        private const val PLAYLIST = "https://cdn.example.com/v/a/index.m3u8"
        private const val SEGMENT = "https://cdn.example.com/v/a/seg0.ts"
        private val CONTEXT = SegmentPrefetcher.Context(null, "UA")
    }
}
