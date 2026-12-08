package com.libretv.mobile.net

import okhttp3.MediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer
import org.junit.Assert.*
import org.junit.Test

/** Header/status regressions without WebView, DNS or sockets. */
class WebViewHttpTest {
    @Test fun `GET and HEAD strip cache validators from both header sources but keep ranges`() {
        for (method in listOf("GET", "HEAD")) {
            val request = Request.Builder().url("https://public.test/media.mp4").apply {
                for (headers in listOf(
                    mapOf(
                        "If-None-Match" to "webview-etag",
                        "iF-mOdIfIeD-sInCe" to "Wed, 21 Oct 2015 07:28:00 GMT",
                        "Range" to "bytes=1024-",
                        "If-Range" to "range-etag",
                        "Accept" to "video/*",
                        "Cookie" to "private-cookie",
                        "Authorization" to "private-token"
                    ),
                    mapOf(
                        "IF-NONE-MATCH" to "extra-etag",
                        "If-Modified-Since" to "Thu, 22 Oct 2015 07:28:00 GMT",
                        "Referer" to "https://public.test/",
                        "User-Agent" to "LibreTV-test",
                        "Proxy-Authorization" to "private-proxy-token"
                    )
                )) {
                    WebViewHttp.allowedRequestHeaders(headers).forEach { (name, value) -> header(name, value) }
                }
            }.method(method, null).build()

            assertEquals(method, request.method)
            for (name in listOf("If-None-Match", "If-Modified-Since", "Cookie", "Authorization", "Proxy-Authorization")) {
                assertNull(name, request.header(name))
            }
            assertEquals("bytes=1024-", request.header("Range"))
            assertEquals("range-etag", request.header("If-Range"))
            assertEquals("video/*", request.header("Accept"))
            assertEquals("https://public.test/", request.header("Referer"))
            assertEquals("LibreTV-test", request.header("User-Agent"))
        }
    }

    @Test fun `unusable 304 and all remaining redirects become 502 and close without reading`() {
        for (status in 300..399) {
            val body = UnreadBody()
            val failure = WebViewHttp.upstreamError(response(status, body))
            assertEquals(502, failure.status)
            assertEquals("Bad Gateway", failure.reason)
            assertControlledHeaders(failure.headers)
            assertFalse(failure.headers.containsKey("Content-Range"))
            assertFalse(failure.headers.containsKey("Retry-After"))
            assertTrue("HTTP $status body must close", body.closed)
        }
    }

    @Test fun `416 preserves only Content-Range with controlled CORS and closes its body`() {
        val body = UnreadBody()
        val failure = WebViewHttp.upstreamError(response(416, body))
        assertEquals(416, failure.status)
        assertEquals("bytes */1024", failure.headers["Content-Range"])
        assertFalse(failure.headers.containsKey("Retry-After"))
        assertControlledHeaders(failure.headers, "Content-Range")
        assertTrue(body.closed)
    }

    @Test fun `429 and 503 preserve Retry-After seconds or date with controlled CORS`() {
        for (status in listOf(429, 503)) {
            for (retryAfter in listOf("120", "Fri, 20 Nov 2026 12:00:00 GMT")) {
                val body = UnreadBody()
                val response = response(status, body).newBuilder().header("Retry-After", retryAfter).build()
                val failure = WebViewHttp.upstreamError(response)
                assertEquals(status, failure.status)
                assertEquals(retryAfter, failure.headers["Retry-After"])
                assertFalse(failure.headers.containsKey("Content-Range"))
                assertControlledHeaders(failure.headers, "Retry-After")
                assertTrue(body.closed)
            }
        }
    }

    @Test fun `other errors never inherit upstream body metadata cookies CORS or retry headers`() {
        for (status in listOf(400, 401, 403, 404, 500, 502, 504)) {
            val body = UnreadBody()
            val failure = WebViewHttp.upstreamError(response(status, body))
            assertEquals(status, failure.status)
            assertControlledHeaders(failure.headers)
            assertTrue(body.closed)
        }
    }

    @Test fun `semantic error headers are optional and blank reason gets safe fallback`() {
        for (status in listOf(416, 429, 503)) {
            val body = UnreadBody()
            val response = response(status, body).newBuilder()
                .removeHeader("Content-Range")
                .removeHeader("Retry-After")
                .message("")
                .build()
            val failure = WebViewHttp.upstreamError(response)
            assertEquals(status, failure.status)
            assertEquals("HTTP $status", failure.reason)
            assertControlledHeaders(failure.headers)
            assertTrue(body.closed)
        }
    }

    private fun assertControlledHeaders(headers: Map<String, String>, retained: String? = null) {
        val expected = setOf(
            "Access-Control-Allow-Origin", "Access-Control-Allow-Methods",
            "Access-Control-Allow-Headers", "Access-Control-Expose-Headers", "Cache-Control"
        ) + listOfNotNull(retained)
        assertEquals(expected, headers.keys)
        assertEquals("*", headers["Access-Control-Allow-Origin"])
        assertEquals("GET, HEAD, OPTIONS", headers["Access-Control-Allow-Methods"])
        assertEquals("no-store", headers["Cache-Control"])
        assertTrue(headers.getValue("Access-Control-Expose-Headers").split(", ").contains("Content-Range"))
        assertTrue(headers.getValue("Access-Control-Expose-Headers").split(", ").contains("Retry-After"))
    }

    private fun response(status: Int, body: ResponseBody): Response = Response.Builder()
        .request(Request.Builder().url("https://public.test/media.mp4").build())
        .protocol(Protocol.HTTP_1_1)
        .code(status)
        .message("Upstream failure")
        .header("Content-Range", "bytes */1024")
        .header("Retry-After", "120")
        .header("Content-Type", "text/html")
        .header("Content-Length", "999")
        .header("Content-Encoding", "gzip")
        .header("Cache-Control", "public, max-age=9999")
        .header("Access-Control-Allow-Origin", "https://untrusted.test")
        .header("Access-Control-Allow-Credentials", "true")
        .header("Set-Cookie", "private-cookie")
        .header("Location", "http://127.0.0.1/private")
        .header("X-Private", "private-header")
        .body(body)
        .build()

    private class UnreadBody : ResponseBody() {
        var closed = false
        private val stream = object : ForwardingSource(Buffer().writeUtf8("private upstream error")) {
            override fun read(sink: Buffer, byteCount: Long): Long =
                throw AssertionError("Upstream error bodies must never be read")

            override fun close() {
                closed = true
                super.close()
            }
        }.buffer()

        override fun contentType(): MediaType? = null
        override fun contentLength(): Long = -1
        override fun source(): BufferedSource = stream
    }
}
