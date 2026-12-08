package com.libretv.mobile.net

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import okhttp3.Call
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.io.InputStream
import java.io.InterruptedIOException
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Synchronous WebView bridge for public HTTP(S) resources.
 *
 * Chromium only receives a response after the policy checked DNS and every redirect hop. The
 * returned stream owns the native call, so WebView cancellation/close also cancels the OkHttp call.
 * No cookies, Authorization, proxy credentials, or other ambient WebView credentials are copied.
 */
internal class WebViewHttp : AutoCloseable {
    private val session = MediaHttp.session()

    fun intercept(
        request: WebResourceRequest,
        extraHeaders: Map<String, String> = emptyMap()
    ): WebResourceResponse {
        val method = request.method.uppercase(Locale.US)
        val target = try {
            NetworkPolicy.checkedUrl(request.url.toString())
        } catch (_: NetworkPolicyException) {
            return errorResponse(403, "Forbidden")
        }

        if (method == "OPTIONS") {
            // mpegts.js may issue a CORS preflight. The actual GET still goes through the policy.
            return WebResourceResponse(
                "text/plain",
                StandardCharsets.UTF_8.name(),
                204,
                "No Content",
                corsHeaders(),
                ByteArrayInputStream(ByteArray(0))
            )
        }
        if (method != "GET" && method != "HEAD") {
            return errorResponse(405, "Method Not Allowed")
        }

        val nativeRequest = try {
            Request.Builder()
                .url(target)
                .apply {
                    copyAllowedHeaders(request.requestHeaders)
                    copyAllowedHeaders(extraHeaders)
                }
                .method(method, null)
                .build()
        } catch (_: IllegalArgumentException) {
            return errorResponse(403, "Forbidden")
        }

        val call = try {
            session.newCall(nativeRequest)
        } catch (_: NetworkPolicyException) {
            return errorResponse(403, "Forbidden")
        } catch (_: Exception) {
            return errorResponse(502, "Bad Gateway")
        }

        var response: Response? = null
        return try {
            val opened = call.execute()
            response = opened
            if (!opened.isSuccessful) {
                val failure = upstreamError(opened)
                errorResponse(failure.status, failure.reason, failure.headers)
            } else {
                val body = opened.body
                if (body == null) {
                    opened.close()
                    errorResponse(502, "Bad Gateway")
                } else {
                    val headers = responseHeaders(opened)
                    val mime = body.contentType()?.let { "${it.type}/${it.subtype}" }
                        ?: "application/octet-stream"
                    val data = if (method == "HEAD") {
                        opened.close()
                        ByteArrayInputStream(ByteArray(0))
                    } else {
                        ClosingInputStream(call, opened, body.byteStream())
                    }
                    WebResourceResponse(
                        mime,
                        null,
                        opened.code,
                        opened.message.ifBlank { "OK" },
                        headers,
                        data
                    )
                }
            }
        } catch (_: NetworkPolicyException) {
            call.cancel()
            response?.close()
            errorResponse(403, "Forbidden")
        } catch (_: InterruptedIOException) {
            call.cancel()
            response?.close()
            errorResponse(504, "Gateway Timeout")
        } catch (_: Exception) {
            call.cancel()
            response?.close()
            errorResponse(502, "Bad Gateway")
        }
    }

    override fun close() {
        session.close()
    }

    private fun Request.Builder.copyAllowedHeaders(headers: Map<String, String>) {
        allowedRequestHeaders(headers).forEach { (name, value) -> header(name, value) }
    }

    private fun responseHeaders(response: Response): Map<String, String> = buildMap {
        putAll(corsHeaders())
        for (name in RESPONSE_HEADERS) {
            response.header(name)?.let { put(name, it) }
        }
    }

    private fun errorResponse(
        status: Int,
        reason: String,
        headers: Map<String, String> = corsHeaders()
    ): WebResourceResponse = WebResourceResponse(
        "text/plain",
        StandardCharsets.UTF_8.name(),
        status.coerceIn(100, 599),
        reason,
        headers,
        ByteArrayInputStream(ByteArray(0))
    )

    private class ClosingInputStream(
        private val call: Call,
        private val response: Response,
        input: InputStream
    ) : FilterInputStream(input) {
        private val closed = AtomicBoolean(false)

        override fun read(): Int = readSafely { super.read() }

        override fun read(buffer: ByteArray): Int = readSafely { super.read(buffer) }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
            readSafely { super.read(buffer, offset, length) }

        private fun <T : Any> readSafely(read: () -> T): T {
            return try {
                val result = read()
                if (result is Int && result == -1) close()
                result
            } catch (failure: Throwable) {
                close()
                throw failure
            }
        }

        override fun close() {
            if (!closed.compareAndSet(false, true)) return
            call.cancel()
            try {
                super.close()
            } finally {
                response.close()
            }
        }
    }

    internal data class UpstreamError(
        val status: Int,
        val reason: String,
        val headers: Map<String, String>
    )

    internal companion object {
        // The public native session has no Chromium cache entry to pair with a 304. Keep
        // range validators, but never ask upstream to validate a WebView cache entry.
        internal fun allowedRequestHeaders(headers: Map<String, String>): Map<String, String> =
            headers.filterKeys { it.lowercase(Locale.US) in ALLOWED_REQUEST_HEADERS }

        internal fun upstreamError(response: Response): UpstreamError = response.use {
            val status = if (it.code in 300..399) 502 else it.code
            val headers = corsHeaders().toMutableMap()
            // An empty synthetic error must not inherit upstream bodies, credentials or CORS.
            val retainedHeader = when (status) {
                416 -> "Content-Range"
                429, 503 -> "Retry-After"
                else -> null
            }
            retainedHeader?.let { name -> it.header(name)?.let { value -> headers[name] = value } }
            UpstreamError(
                status,
                if (it.code in 300..399) "Bad Gateway" else it.message.ifBlank { "HTTP $status" },
                headers
            )
        }

        private fun corsHeaders(): Map<String, String> = mapOf(
            "Access-Control-Allow-Origin" to "*",
            "Access-Control-Allow-Methods" to "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers" to "Accept, Accept-Language, Cache-Control, If-Modified-Since, " +
                "If-None-Match, If-Range, Range, Referer, User-Agent",
            "Access-Control-Expose-Headers" to "Accept-Ranges, Content-Length, Content-Range, " +
                "Content-Type, ETag, Last-Modified, Retry-After",
            "Cache-Control" to "no-store"
        )

        private val ALLOWED_REQUEST_HEADERS = setOf(
            "accept",
            "accept-language",
            "cache-control",
            "if-range",
            "range",
            "referer",
            "user-agent"
        )
        private val RESPONSE_HEADERS = listOf(
            "Accept-Ranges",
            "Content-Length",
            "Content-Range",
            "ETag",
            "Last-Modified",
            "Expires"
        )
    }
}
