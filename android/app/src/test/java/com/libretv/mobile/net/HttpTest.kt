package com.libretv.mobile.net

import okhttp3.Call
import okhttp3.EventListener
import okhttp3.FormBody
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.nio.charset.Charset
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Mock DNS and in-memory application interceptors; no sockets, servers or extra test dependencies. */
class HttpTest {
    private val originalClient = Http.client

    @After
    fun restoreClient() {
        Http.client = originalClient
        // Never let the interruption tests leak a flag into the next JUnit method.
        Thread.interrupted()
    }

    @Test
    fun `known oversized body is rejected before a read and cancelled before close`() {
        val body = TestBody(size = 9, declaredLength = 9)
        val stub = install(body)

        val failure = assertThrows(BodyLimitException::class.java) {
            Http.getBytes(URL, maxBytes = 8)
        }

        assertEquals(8, failure.maxBytes)
        assertEquals(0, body.readCalls)
        assertTrue(body.closed)
        assertTrue(body.cancelledAtClose)
        assertTrue(stub.call!!.isCanceled())
    }

    @Test
    fun `Content-Length header is checked even when body length is unknown`() {
        val body = TestBody(size = 9)
        install(body, contentLengthHeader = "9")

        assertThrows(BodyLimitException::class.java) { Http.getBytes(URL, maxBytes = 8) }

        assertEquals(0, body.readCalls)
        assertTrue(body.cancelledAtClose)
    }

    @Test
    fun `unknown and understated lengths never silently truncate`() {
        for (declared in listOf(-1L, 1L)) {
            val body = TestBody(size = 100_000, declaredLength = declared)
            install(body, contentLengthHeader = if (declared >= 0) "$declared" else null)

            assertThrows(BodyLimitException::class.java) { Http.getBytes(URL, maxBytes = 8) }

            assertTrue("Stop after a bounded read, not the whole response", body.delivered <= 8192)
            assertTrue(body.closed)
            assertTrue(body.cancelledAtClose)
        }
    }

    @Test
    fun `empty and exact limit bodies succeed but zero limit rejects nonempty data`() {
        for (declared in listOf(-1L, 8L)) {
            val body = TestBody(size = 8, declaredLength = declared)
            install(body)
            assertArrayEquals(ByteArray(8) { 'x'.code.toByte() }, Http.getBytes(URL, maxBytes = 8))
            assertTrue(body.closed)
            assertFalse(body.cancelledAtClose)
        }
        val empty = TestBody(size = 0)
        install(empty)
        assertArrayEquals(ByteArray(0), Http.getBytes(URL, maxBytes = 0))
        assertTrue(empty.closed)

        val nonempty = TestBody(size = 1)
        install(nonempty)
        assertThrows(BodyLimitException::class.java) { Http.getBytes(URL, maxBytes = 0) }
        assertTrue(nonempty.cancelledAtClose)
    }

    @Test
    fun `streamed text uses a byte limit across read boundaries`() {
        val bytes = "测".repeat(4000).toByteArray()
        val body = TestBody(payload = bytes)
        install(body)
        assertEquals("测".repeat(4000), Http.getTextLimited(URL, maxBytes = bytes.size))
        assertTrue(body.readCalls > 1)

        val oversized = TestBody(payload = bytes)
        install(oversized)
        assertThrows(BodyLimitException::class.java) {
            Http.getTextLimited(URL, maxBytes = bytes.size - 1)
        }
        assertTrue(oversized.cancelledAtClose)
    }

    @Test
    fun `CMS decoding preserves declared charset and BOM precedence`() {
        val text = "Café 测试"
        install(TestBody(payload = text.toByteArray(Charset.forName("UTF-16LE")),
            mediaType = "application/json; charset=utf-16le".toMediaType()))
        assertEquals(text, Http.getText(URL))

        val bom = byteArrayOf(0xff.toByte(), 0xfe.toByte()) + text.toByteArray(Charsets.UTF_16LE)
        install(TestBody(payload = bom, mediaType = "text/plain; charset=iso-8859-1".toMediaType()))
        assertEquals(text, Http.getText(URL))
    }

    @Test
    fun `CMS and playlist default is bounded for declared and streamed bodies`() {
        val declared = TestBody(size = Http.MAX_TEXT_BYTES.toLong() + 1,
            declaredLength = Http.MAX_TEXT_BYTES.toLong() + 1)
        install(declared)
        assertThrows(BodyLimitException::class.java) { Http.getText(URL) }
        assertEquals(0, declared.readCalls)

        val streamed = TestBody(size = Http.MAX_TEXT_BYTES.toLong() + 1)
        install(streamed)
        assertThrows(BodyLimitException::class.java) { Http.getText(URL) }
        assertTrue(streamed.cancelledAtClose)
    }

    @Test
    fun `large local IPTV playlists and headers remain supported`() {
        val playlist = "#EXTM3U\n#EXTINF:-1,Local\nhttp://192.168.1.2/live.ts\n" + "#".repeat(2 * 1024 * 1024)
        val body = TestBody(payload = playlist.toByteArray(), mediaType = "application/x-mpegURL".toMediaType())
        val stub = install(body)
        val headers = mapOf("Referer" to "http://192.168.1.2/", "User-Agent" to "IPTV-UA")

        assertEquals(playlist, Http.getText("http://192.168.1.2/channels.m3u", headers, 20000,
            localNetworkOrigin = "http://192.168.1.2"))
        assertEquals("192.168.1.2", stub.request!!.url.host)
        assertEquals("http://192.168.1.2/", stub.request!!.header("Referer"))
        assertEquals("IPTV-UA", stub.request!!.header("User-Agent"))
        assertFalse(Http.client.followRedirects)
    }

    @Test
    fun `HTML byte and music list defaults reject oversized bodies`() {
        for (text in listOf(false, true)) {
            val limit = (if (text) 5 else 2) * 1024 * 1024
            val body = TestBody(size = limit.toLong() + 1, declaredLength = limit.toLong() + 1)
            install(body)
            val failure = assertThrows(BodyLimitException::class.java) {
                if (text) Http.getTextLimited(URL) else Http.getBytes(URL)
            }
            assertEquals(limit, failure.maxBytes)
            assertEquals(0, body.readCalls)
        }
    }

    @Test
    fun `form POST text keeps request method headers fields and charset`() {
        val text = "曲目 Café"
        val body = TestBody(payload = text.toByteArray(Charsets.UTF_16LE),
            mediaType = "application/json; charset=utf-16le".toMediaType())
        val stub = install(body)
        val form = FormBody.Builder().add("q", "曲目 & x").build()
        val request = Request.Builder()
            .url(URL)
            .header("User-Agent", "Music-UA")
            .post(form)
            .build()

        assertEquals(text, Http.requestText(request))
        assertEquals("POST", stub.request!!.method)
        assertEquals("Music-UA", stub.request!!.header("User-Agent"))
        val sent = stub.request!!.body as FormBody
        assertEquals("q", sent.name(0))
        assertEquals("曲目 & x", sent.value(0))
        assertTrue(body.closed)
        assertFalse(body.cancelledAtClose)
    }

    @Test
    fun `POST text caps declared and streamed bodies and skips error bodies`() {
        val request = Request.Builder().url(URL).post(FormBody.Builder().build()).build()
        val declared = TestBody(size = 2 * 1024 * 1024 + 1L, declaredLength = 2 * 1024 * 1024 + 1L)
        install(declared)
        assertThrows(BodyLimitException::class.java) { Http.requestText(request) }
        assertEquals(0, declared.readCalls)
        assertTrue(declared.cancelledAtClose)

        val streamed = TestBody(size = 9)
        install(streamed)
        assertThrows(BodyLimitException::class.java) { Http.requestText(request, maxBytes = 8) }
        assertTrue(streamed.cancelledAtClose)

        val error = TestBody(size = Long.MAX_VALUE)
        install(error, code = 429)
        val failure = assertThrows(Http.HttpError::class.java) { Http.requestText(request) }
        assertEquals("HTTP 429", failure.message)
        assertEquals(0, error.readCalls)
        assertTrue(error.cancelledAtClose)
    }

    @Test
    fun `HTTP errors never read or expose an unbounded error body`() {
        val body = TestBody(size = Long.MAX_VALUE)
        val stub = install(body, code = 503)

        val failure = assertThrows(Http.HttpError::class.java) { Http.getText(URL) }

        assertEquals("HTTP 503", failure.message)
        assertEquals(0, body.readCalls)
        assertTrue(body.cancelledAtClose)
        assertTrue(stub.call!!.isCanceled())
    }

    @Test
    fun `read failures cancel before closing and retain the original exception`() {
        val failure = IOException("broken stream")
        val body = TestBody(size = 32, beforeRead = { throw failure })
        install(body)

        assertEquals(failure, assertThrows(IOException::class.java) { Http.getBytes(URL) })
        assertTrue(body.closed)
        assertTrue(body.cancelledAtClose)
    }

    @Test
    fun `per request total read connect and write budgets do not mutate shared client`() {
        val body = TestBody(size = 4)
        val stub = install(body)
        val shared = Http.client
        val requestBudget = maxOf(shared.connectTimeoutMillis, shared.readTimeoutMillis, shared.writeTimeoutMillis) + 1000

        Http.getBytes(URL, timeoutMs = 1000)

        assertEquals(1000L, stub.call!!.timeout().timeoutNanos().let(TimeUnit.NANOSECONDS::toMillis))
        assertEquals(1000, stub.connectTimeoutMs)
        assertEquals(1000, stub.readTimeoutMs)
        assertEquals(1000, stub.writeTimeoutMs)
        assertEquals(30_000, shared.callTimeoutMillis)
        assertTrue(shared === Http.client)

        val second = install(TestBody(size = 0))
        Http.getBytes(URL, timeoutMs = requestBudget)
        assertEquals(shared.readTimeoutMillis, second.readTimeoutMs)
        assertEquals(requestBudget.toLong(), second.call!!.timeout().timeoutNanos().let(TimeUnit.NANOSECONDS::toMillis))

        // The direct music download path can still override the shared 30-second default.
        val musicCall = shared.newCall(Request.Builder().url(URL).build())
        musicCall.timeout().timeout(180_000L, TimeUnit.MILLISECONDS)
        assertEquals(180_000L, TimeUnit.NANOSECONDS.toMillis(musicCall.timeout().timeoutNanos()))
    }

    @Test
    fun `a slow stream with small continuing reads still hits the total budget`() {
        val body = TestBody(size = Long.MAX_VALUE, chunkBytes = 1, beforeRead = { Thread.sleep(15) })
        val stub = install(body)

        assertThrows(InterruptedIOException::class.java) { Http.getBytes(URL, timeoutMs = 150) }

        assertTrue(body.readCalls > 1)
        assertTrue(body.closed)
        assertTrue(body.cancelledAtClose)
        assertTrue(stub.call!!.isCanceled())
    }

    @Test
    fun `watchdog cancels a blocked read on the total deadline`() {
        val entered = CountDownLatch(1)
        val cancelled = CountDownLatch(1)
        val body = TestBody(size = 1, beforeRead = {
            entered.countDown()
            assertTrue("Call must be cancelled while read is blocked", cancelled.await(2, TimeUnit.SECONDS))
            throw IOException("cancelled read")
        })
        install(body, onCancel = { cancelled.countDown() })

        assertThrows(SocketTimeoutException::class.java) { Http.getBytes(URL, timeoutMs = 150) }

        assertEquals(0L, entered.count)
        assertTrue(body.cancelledAtClose)
    }

    @Test
    fun `interrupting a blocked read cancels promptly closes and preserves interruption`() {
        val entered = CountDownLatch(1)
        val cancelled = CountDownLatch(1)
        val release = CountDownLatch(1)
        val body = TestBody(size = 1, beforeRead = {
            entered.countDown()
            var released = false
            while (!released) {
                try {
                    released = release.await(2, TimeUnit.SECONDS)
                    if (!released) throw IOException("test read timed out")
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    // A real socket read may ignore thread interruption; let call.cancel unblock it.
                    while (cancelled.count > 0 && release.count > 0) Thread.yield()
                    throw IOException("cancelled read")
                }
            }
            throw IOException("cancelled read")
        })
        install(body, onCancel = { cancelled.countDown(); release.countDown() })
        val failure = AtomicReference<Throwable?>()
        val preserved = AtomicReference(false)
        val worker = Thread {
            try {
                Http.getBytes(URL, timeoutMs = 5000)
            } catch (error: Throwable) {
                failure.set(error)
                preserved.set(Thread.currentThread().isInterrupted)
            }
        }
        try {
            worker.start()
            assertTrue(entered.await(2, TimeUnit.SECONDS))
            worker.interrupt()
            worker.join(2000)
            assertFalse("Interruption must not wait for the five-second call timeout", worker.isAlive)
            assertTrue(failure.get() is InterruptedIOException)
            assertTrue(preserved.get())
            assertTrue(body.closed)
            assertTrue(body.cancelledAtClose)
            assertEquals(0L, cancelled.count)
        } finally {
            release.countDown()
            worker.interrupt()
            worker.join(2000)
        }
    }

    @Test
    fun `pre-interrupted calls never enter the interceptor`() {
        val stub = install(TestBody(size = 1))
        Thread.currentThread().interrupt()
        try {
            assertThrows(InterruptedIOException::class.java) { Http.getBytes(URL) }
            assertNull(stub.call)
            assertTrue(Thread.currentThread().isInterrupted)
        } finally {
            Thread.interrupted()
        }
    }

    @Test
    fun `invalid budgets fail before a request and never disable timeout`() {
        val stub = install(TestBody(size = 1))
        for (timeout in listOf(0, -1)) {
            assertThrows(IllegalArgumentException::class.java) { Http.getBytes(URL, timeoutMs = timeout) }
            assertThrows(IllegalArgumentException::class.java) { Http.getText(URL, timeoutMs = timeout) }
            assertThrows(IllegalArgumentException::class.java) { Http.getTextLimited(URL, timeoutMs = timeout) }
        }
        assertThrows(IllegalArgumentException::class.java) { Http.getBytes(URL, maxBytes = -1) }
        assertThrows(IllegalArgumentException::class.java) { Http.getTextLimited(URL, maxBytes = -1) }
        assertNull(stub.call)
    }

    @Test
    fun `HEAD ping treats HTTP errors as reachable without reading the body`() {
        val body = TestBody(size = 0)
        val stub = install(body, code = 404)

        assertTrue(Http.ping("http://media.example.test/status") >= 0)
        assertEquals("HEAD", stub.request!!.method)
        assertEquals(0, body.readCalls)
        assertTrue(body.closed)
    }

    @Test
    fun `oversized image returns a handled response to prevent unbounded WebView retry`() {
        for (knownLength in listOf(false, true)) {
            val size = ImageFetcher.MAX_IMAGE_BYTES.toLong() + 1
            val body = TestBody(size = size, declaredLength = if (knownLength) size else -1)
            install(body)
            assertNotNull(ImageFetcher.fetch("http://media.example.test/poster.png", "http://192.168.1.2/"))
            if (knownLength) assertEquals(0, body.readCalls)
            assertTrue(body.cancelledAtClose)
        }
    }

    @Test
    fun `image interruption and HTTP errors stay handled without WebView fallback`() {
        val interrupted = install(TestBody(size = 1))
        Thread.currentThread().interrupt()
        try {
            assertNotNull(ImageFetcher.fetch("http://media.example.test/poster.png", null))
            assertTrue(Thread.currentThread().isInterrupted)
            assertNull(interrupted.call)
        } finally {
            Thread.interrupted()
        }

        val error = TestBody(size = Long.MAX_VALUE)
        install(error, code = 500)
        assertNotNull(ImageFetcher.fetch("http://media.example.test/poster.png", null))
        assertEquals(0, error.readCalls)
        assertTrue(error.cancelledAtClose)
    }

    @Test
    fun `private image and redirect destinations never fall back or reach private transport`() {
        val stub = install(TestBody(size = 0))
        for (url in listOf("http://192.168.1.2/logo.png", "http://127.0.0.1/logo.png",
            "http://[fd00::1]/logo.png", "file:///poster.png", "http://user:pass@media.example.test/poster.png")) {
            assertNotNull(url, ImageFetcher.fetch(url, "http://192.168.1.2/"))
        }
        assertNull(stub.call)

        val redirected = TestBody(size = 0)
        val hop = install(redirected, code = 302,
            responseHeaders = mapOf("Location" to "http://192.168.1.2/logo.png"))
        assertNotNull(ImageFetcher.fetch("http://media.example.test/poster.png", null))
        assertEquals("media.example.test", hop.request!!.url.host)
        assertTrue(redirected.closed)
        assertTrue(redirected.cancelledAtClose)
    }

    @Test
    fun `image detection covers extensionless Accept and exact asset host only`() {
        assertTrue(ImageFetcher.isCacheableImage("http://media.example.test/poster?id=1", "image/avif,image/webp,*/*"))
        assertTrue(ImageFetcher.isCacheableImage("HTTP://media.example.test/poster.PNG#preview"))
        assertTrue(ImageFetcher.isCacheableImage("http://media.example.test/appassets.androidplatform.net/logo.png"))
        assertTrue(ImageFetcher.isCacheableImage("http://media.example.test/logo.png?x=appassets.androidplatform.net"))
        assertTrue(ImageFetcher.isCacheableImage("http://appassets.androidplatform.net.evil.test/logo.png"))
        assertFalse(ImageFetcher.isCacheableImage("https://appassets.androidplatform.net/assets/logo.png", "image/*"))
        assertFalse(ImageFetcher.isCacheableImage("http://media.example.test/api", "application/json"))
    }

    @Test
    fun `normal image and request headers still succeed`() {
        val body = TestBody(payload = byteArrayOf(1, 2, 3), mediaType = "image/png".toMediaType())
        val stub = install(body)

        assertNotNull(ImageFetcher.fetch("http://media.example.test/poster.png", "http://192.168.1.2/"))
        assertEquals("http://192.168.1.2/", stub.request!!.header("Referer"))
        assertTrue(stub.request!!.header("Accept")!!.contains("image/"))
        assertEquals(15_000L, TimeUnit.NANOSECONDS.toMillis(stub.call!!.timeout().timeoutNanos()))
        assertTrue(body.closed)
        assertFalse(body.cancelledAtClose)
        assertTrue(ImageFetcher.isCacheableImage("http://192.168.1.2/logo.PNG?token=public"))
        assertFalse(ImageFetcher.isCacheableImage("https://appassets.androidplatform.net/assets/logo.png"))
    }

    private class Stub {
        var call: Call? = null
        var request: Request? = null
        var connectTimeoutMs = 0
        var readTimeoutMs = 0
        var writeTimeoutMs = 0
    }

    private fun install(
        body: TestBody,
        code: Int = 200,
        contentLengthHeader: String? = null,
        responseHeaders: Map<String, String> = emptyMap(),
        onCancel: () -> Unit = {}
    ): Stub {
        val stub = Stub()
        Http.client = originalClient.newBuilder()
            .dns(object : okhttp3.Dns {
                override fun lookup(hostname: String): List<InetAddress> =
                    listOf(InetAddress.getByAddress(byteArrayOf(93, 184.toByte(), 216.toByte(), 34)))
            })
            .cache(null)
            .eventListener(object : EventListener() {
                override fun canceled(call: Call) = onCancel()
            })
            .addInterceptor { chain ->
                stub.call = chain.call()
                stub.request = chain.request()
                stub.connectTimeoutMs = chain.connectTimeoutMillis()
                stub.readTimeoutMs = chain.readTimeoutMillis()
                stub.writeTimeoutMs = chain.writeTimeoutMillis()
                body.isCancelled = { chain.call().isCanceled() }
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(code)
                    .message("Offline stub")
                    .apply {
                        contentLengthHeader?.let { header("Content-Length", it) }
                        responseHeaders.forEach { (name, value) -> header(name, value) }
                    }
                    .body(body)
                    .build()
            }
            .build()
        return stub
    }

    private class TestBody(
        private val payload: ByteArray? = null,
        private val size: Long = payload?.size?.toLong() ?: 0,
        private val declaredLength: Long = -1,
        private val mediaType: MediaType = "application/octet-stream".toMediaType(),
        private val chunkBytes: Int = 8192,
        private val beforeRead: () -> Unit = {}
    ) : ResponseBody() {
        var readCalls = 0
            private set
        var delivered = 0L
            private set
        var closed = false
            private set
        var cancelledAtClose = false
            private set
        var isCancelled: () -> Boolean = { false }

        private val stream: BufferedSource = object : Source {
            override fun read(sink: Buffer, byteCount: Long): Long {
                readCalls++
                beforeRead()
                if (delivered >= size) return -1
                val count = minOf(byteCount, size - delivered, chunkBytes.toLong()).toInt()
                if (payload == null) {
                    sink.write(ByteArray(count) { 'x'.code.toByte() })
                } else {
                    sink.write(payload, delivered.toInt(), count)
                }
                delivered += count
                return count.toLong()
            }

            override fun timeout(): Timeout = Timeout.NONE

            override fun close() {
                cancelledAtClose = isCancelled()
                closed = true
            }
        }.buffer()

        override fun contentType(): MediaType = mediaType
        override fun contentLength(): Long = declaredLength
        override fun source(): BufferedSource = stream
    }

    companion object {
        private const val URL = "http://media.example.test/metadata"
    }
}
