package com.libretv.mobile.logic

import android.net.TestUri
import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

@UnstableApi
class DiskPrefetchingDataSourceTest {
    @get:Rule val temporary = TemporaryFolder()
    private var prefetcher: SegmentPrefetcher? = null
    private val context = SegmentPrefetcher.Context(null, "UA")
    private val playlist = "https://cdn.test/v/index.m3u8"
    private val segment = "https://cdn.test/v/seg0.ts"

    @After fun cleanup() { prefetcher?.shutdown() }

    private fun cache() = VideoSegmentCache(temporary.newFolder(), reserveBytes = 0,
        usableSpace = { Long.MAX_VALUE }, noProgressTimeoutMs = 1000)

    @Test fun `player takes the same HTTP body after a received prefix without opening upstream`() {
        val calls = AtomicInteger()
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { _, _, _ -> error("No RAM mode") }, diskCache = cache(),
            streamFetch = { url, _, _, download ->
                calls.incrementAndGet()
                download.response(url, emptyMap(), 4)
                download.append(byteArrayOf(1, 2), 0, 2)
                started.countDown()
                check(release.await(3, TimeUnit.SECONDS))
                download.append(byteArrayOf(3, 4), 0, 2)
            }).also { prefetcher = it }
        p.register(playlist, listOf(segment), true, context, listOf(10.0))
        p.onPlayerRequest(segment)
        p.onPlaybackPosition(0.0, started = true)
        assertTrue(started.await(1, TimeUnit.SECONDS))
        val upstream = RecordingSource(byteArrayOf(9))
        val source = PrefetchingDataSource(upstream, p, context)
        try {
            assertEquals(4L, source.open(DataSpec.Builder().setUri(TestUri(segment)).build()))
            val bytes = ByteArray(4)
            assertEquals(2, source.read(bytes, 0, bytes.size))
            assertArrayEquals(byteArrayOf(1, 2, 0, 0), bytes)
            assertEquals(1, calls.get())
            assertEquals(0, upstream.opens)
            release.countDown()
            assertEquals(2, source.read(bytes, 2, 2))
            assertArrayEquals(byteArrayOf(1, 2, 3, 4), bytes)
            assertEquals(C.RESULT_END_OF_INPUT, source.read(bytes, 0, 1))
            assertEquals(0, source.read(bytes, 0, 0))
        } finally { release.countDown(); source.close() }
        assertEquals(1, calls.get())
    }

    @Test fun `position retry consumes remaining bytes from the shared download without repeat traffic`() {
        val calls = AtomicInteger()
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val p = SegmentPrefetcher(fetch = { _, _, _ -> error("No RAM mode") }, diskCache = cache(),
            streamFetch = { url, _, _, download ->
                calls.incrementAndGet()
                download.response(url, emptyMap(), 4)
                download.append(byteArrayOf(1, 2), 0, 2)
                started.countDown()
                check(release.await(3, TimeUnit.SECONDS))
                download.append(byteArrayOf(3, 4), 0, 2)
            }).also { prefetcher = it }
        p.register(playlist, listOf(segment), true, context, listOf(10.0))
        val initial = PrefetchingDataSource(RecordingSource(byteArrayOf(9)), p, context)
        initial.open(DataSpec.Builder().setUri(TestUri(segment)).build())
        assertTrue(started.await(1, TimeUnit.SECONDS))
        assertEquals(2, initial.read(ByteArray(2), 0, 2))
        initial.close()
        val upstream = RecordingSource(byteArrayOf(9))
        val retry = PrefetchingDataSource(upstream, p, context)
        try {
            assertEquals(2L, retry.open(DataSpec.Builder().setUri(TestUri(segment)).setPosition(2).setLength(2).build()))
            release.countDown()
            val bytes = ByteArray(4)
            assertEquals(2, retry.read(bytes, 0, bytes.size))
            assertArrayEquals(byteArrayOf(3, 4, 0, 0), bytes)
            assertEquals(C.RESULT_END_OF_INPUT, retry.read(bytes, 0, bytes.size))
            assertEquals(0, upstream.opens)
            assertEquals(1, calls.get())
        } finally { release.countDown(); retry.close() }
    }

    @Test fun `unsupported playlist bytes stay identical and media requests continue through upstream`() {
        val p = SegmentPrefetcher(fetch = { _, _, _ -> error("No RAM mode") }, diskCache = cache(),
            streamFetch = { _, _, _, _ -> error("Unsupported playlists must not download") })
            .also { prefetcher = it }
        val text = "#EXTM3U\n#EXTINF:10,\n#EXT-X-BYTERANGE:100@0\nseg0.ts\n#EXT-X-ENDLIST\n"
        val upstream = RecordingSource(text.toByteArray())
        val source = PrefetchingDataSource(upstream, p, context)
        try {
            source.open(DataSpec.Builder().setUri(TestUri(playlist)).build())
            val bytes = ByteArray(1024)
            val read = source.read(bytes, 0, bytes.size)
            assertEquals(text, String(bytes, 0, read))
            assertEquals(C.RESULT_END_OF_INPUT, source.read(bytes, 0, bytes.size))
            assertFalse(p.isKnownSegment(segment))
            assertNull(p.cacheProgress())
        } finally { source.close() }
    }

    private class RecordingSource(private val bytes: ByteArray) : DataSource {
        var opens = 0
        private var position = 0
        private var uri: Uri? = null
        override fun addTransferListener(transferListener: TransferListener) = Unit
        override fun open(dataSpec: DataSpec): Long {
            opens++
            uri = dataSpec.uri
            position = 0
            return bytes.size.toLong()
        }
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (position == bytes.size) return C.RESULT_END_OF_INPUT
            val count = minOf(length, bytes.size - position)
            System.arraycopy(bytes, position, buffer, offset, count)
            position += count
            return count
        }
        override fun getUri(): Uri? = uri
        override fun getResponseHeaders(): Map<String, List<String>> = emptyMap()
        override fun close() = Unit
    }
}
