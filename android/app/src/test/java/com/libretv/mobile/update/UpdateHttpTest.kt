package com.libretv.mobile.update

import com.libretv.mobile.net.Http
import com.libretv.mobile.net.NetworkPolicyException
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress
import java.util.concurrent.atomic.AtomicInteger

/** Real update + policy factories, fake DNS and in-memory responses; never opens a socket. */
class UpdateHttpTest {
    private val original = Http.client
    private val clients = mutableListOf<OkHttpClient>()

    @After fun cleanup() {
        Http.client = original
        clients.forEach { it.dispatcher.executorService.shutdownNow(); it.connectionPool.evictAll() }
        Thread.interrupted()
    }

    @Test fun `initial non HTTPS URL fails before DNS or transport`() {
        val lookups = AtomicInteger()
        val sent = AtomicInteger()
        stub({ lookups.incrementAndGet(); listOf(ip("8.8.8.8")) }) { request ->
            sent.incrementAndGet()
            reply(request)
        }
        assertThrows(IllegalArgumentException::class.java) { UpdateHttp.newCall("http://updates.example.test/a", 1000) }
        assertEquals(0, lookups.get())
        assertEquals(0, sent.get())
    }

    @Test fun `HTTPS downgrade redirect is rejected before resolving or requesting the next hop`() {
        val lookups = AtomicInteger()
        val sent = AtomicInteger()
        stub({ lookups.incrementAndGet(); listOf(ip("8.8.8.8")) }) { request ->
            sent.incrementAndGet()
            reply(request, 302, "http://downgrade.example.test/file.apk")
        }
        assertThrows(Exception::class.java) { UpdateHttp.newCall(URL, 2000).execute() }
        assertEquals(1, lookups.get())
        assertEquals(1, sent.get())
    }

    @Test fun `mixed DNS answers and private initial hosts are always denied without a LAN grant`() {
        for (addresses in listOf(listOf(ip("10.0.0.1")), listOf(ip("8.8.8.8"), ip("192.168.1.2")))) {
            val sent = AtomicInteger()
            stub({ addresses }) { request -> sent.incrementAndGet(); reply(request) }
            assertThrows(NetworkPolicyException::class.java) { UpdateHttp.newCall(URL, 2000).execute() }
            assertEquals(0, sent.get())
        }
    }

    @Test fun `same host redirects revalidate all DNS answers and public detours never authorize LAN`() {
        for (next in listOf("/next", "https://other.example.test/next")) {
            val lookups = AtomicInteger()
            val sent = AtomicInteger()
            stub({ if (lookups.incrementAndGet() == 1) listOf(ip("8.8.8.8")) else listOf(ip("10.0.0.1")) }) { request ->
                sent.incrementAndGet()
                reply(request, 302, next)
            }
            assertThrows(NetworkPolicyException::class.java) { UpdateHttp.newCall(URL, 2000).execute() }
            assertEquals(2, lookups.get())
            assertEquals(1, sent.get())
        }
    }

    @Test fun `manifest streaming caps unknown and declared length responses at 256 KiB`() {
        val max = UpdateManifestParser.MAX_MANIFEST_BYTES
        for (known in listOf(false, true)) {
            val body = CountingBody(ByteArray(max + 100), if (known) max + 100L else -1)
            stub({ listOf(ip("8.8.8.8")) }) { reply(it, body = body) }
            val call = UpdateHttp.newCall(URL, 2000)
            val error = assertThrows(IllegalArgumentException::class.java) {
                UpdateHttp.consume(call) { UpdateHttp.manifestBytes(it) {} }
            }
            assertTrue(error.message!!.contains("256 KiB"))
            assertTrue(body.closed)
            assertTrue(call.isCanceled())
            if (known) assertEquals(0, body.readCalls) else assertTrue(body.delivered <= max + 8192)
        }
    }

    @Test fun `empty error range and encoded responses never become parsed update manifests`() {
        for (code in listOf(204, 206, 404, 500)) {
            stub({ listOf(ip("8.8.8.8")) }) { reply(it, code) }
            assertThrows(IllegalArgumentException::class.java) {
                UpdateHttp.consume(UpdateHttp.newCall(URL, 2000)) { UpdateHttp.manifestBytes(it) {} }
            }
        }
        stub({ listOf(ip("8.8.8.8")) }) { reply(it).newBuilder().header("Content-Encoding", "gzip").build() }
        assertThrows(IllegalArgumentException::class.java) {
            UpdateHttp.consume(UpdateHttp.newCall(URL, 2000)) { UpdateHttp.manifestBytes(it) {} }
        }
    }

    @Test fun `complete valid JSON response uses the shared manifest parser`() {
        val bytes = updateFixture().toString().toByteArray()
        stub({ listOf(ip("8.8.8.8")) }) { reply(it, body = bytes.toResponseBody()) }
        val result = UpdateHttp.consume(UpdateHttp.newCall(URL, 2000)) {
            UpdateManifestParser.parse(UpdateHttp.manifestBytes(it) {})
        }
        assertEquals("0.6.5", result.version)
    }

    private fun stub(dns: (String) -> List<InetAddress>, respond: (Request) -> Response) {
        Http.client = OkHttpClient.Builder().dns(object : okhttp3.Dns {
            override fun lookup(hostname: String): List<InetAddress> = dns(hostname)
        }).followRedirects(false)
            .addInterceptor { respond(it.request()) }.build().also { clients.add(it) }
    }

    private fun reply(request: Request, code: Int = 200, location: String? = null,
                      body: ResponseBody = "{}".toResponseBody()): Response = Response.Builder()
        .request(request).protocol(Protocol.HTTP_1_1).code(code).message("test")
        .apply { if (location != null) header("Location", location) }
        .body(body).build()

    private class CountingBody(private val bytes: ByteArray, private val length: Long) : ResponseBody() {
        var delivered = 0
        var readCalls = 0
        var closed = false
        private val stream = object : Source {
            override fun read(sink: Buffer, byteCount: Long): Long {
                readCalls++
                if (delivered == bytes.size) return -1
                val count = minOf(byteCount.toInt(), bytes.size - delivered)
                sink.write(bytes, delivered, count)
                delivered += count
                return count.toLong()
            }
            override fun timeout(): Timeout = Timeout.NONE
            override fun close() { closed = true }
        }.buffer()
        override fun contentType() = null
        override fun contentLength(): Long = length
        override fun source(): BufferedSource = stream
    }

    private fun ip(value: String): InetAddress = InetAddress.getByName(value)

    companion object { private const val URL = "https://updates.example.test/manifest.json" }
}
