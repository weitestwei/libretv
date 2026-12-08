package com.libretv.mobile.net

import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Shared by buffered metadata/image requests; media streams keep their own budgets. */
internal object BoundedHttp {
    private const val BUFFER_BYTES = 8 * 1024
    private const val WATCH_INTERVAL_MS = 50L

    // A single daemon also notices interruption while execute()/read() is blocked in socket I/O.
    private val watchdog = ScheduledThreadPoolExecutor(1) { task ->
        Thread(task, "libretv-http-watchdog").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }

    fun <T> execute(
        client: OkHttpClient,
        request: Request,
        timeoutMs: Int,
        localNetworkOrigin: String? = null,
        consume: (Response, Operation) -> T
    ): T = execute(client, request, timeoutMs,
        localNetworkOrigin?.let { NetworkPolicy.LocalNetworkGrant(it) }, consume = consume)

    fun <T> execute(
        client: OkHttpClient,
        request: Request,
        timeoutMs: Int,
        grant: NetworkPolicy.LocalNetworkGrant?,
        onOriginChange: ((from: String, to: String) -> Unit)? = null,
        consume: (Response, Operation) -> T
    ): T {
        require(timeoutMs > 0) { "timeoutMs 必须为正数" }
        fun boundedTimeout(configured: Int) =
            if (configured == 0) timeoutMs else minOf(configured, timeoutMs)

        // newBuilder keeps the pool, cache, dispatcher and interceptors shared.
        val boundedClient = client.newBuilder()
            .connectTimeout(boundedTimeout(client.connectTimeoutMillis).toLong(), TimeUnit.MILLISECONDS)
            .readTimeout(boundedTimeout(client.readTimeoutMillis).toLong(), TimeUnit.MILLISECONDS)
            .writeTimeout(boundedTimeout(client.writeTimeoutMillis).toLong(), TimeUnit.MILLISECONDS)
            .callTimeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
            .build()
        val call = PolicyCallFactory(boundedClient, grant, onOriginChange).newCall(request)
        return executeCall(call, timeoutMs, consume)
    }

    fun <T> execute(
        factory: Call.Factory,
        request: Request,
        timeoutMs: Int,
        consume: (Response, Operation) -> T
    ): T {
        require(timeoutMs > 0) { "timeoutMs 必须为正数" }
        if (factory is PolicyCallFactory) {
            return execute(factory.client, request, timeoutMs, factory.grant, factory.onOriginChange, consume)
        }
        val call = factory.newCall(request)
        call.timeout().timeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
        return executeCall(call, timeoutMs, consume)
    }

    private fun <T> executeCall(
        call: Call,
        timeoutMs: Int,
        consume: (Response, Operation) -> T
    ): T {
        val operation = Operation(call, timeoutMs)
        operation.checkActive()
        val watch = watchdog.scheduleAtFixedRate(
            { operation.cancelIfInactive() }, WATCH_INTERVAL_MS, WATCH_INTERVAL_MS, TimeUnit.MILLISECONDS
        )
        try {
            return call.execute().use { response ->
                try {
                    operation.checkActive()
                    val result = consume(response, operation)
                    operation.checkActive()
                    result
                } catch (failure: Throwable) {
                    // Cancel BEFORE close: OkHttp may otherwise try draining an unwanted body for reuse.
                    call.cancel()
                    throw failure
                }
            }
        } catch (failure: Exception) {
            call.cancel()
            operation.checkActive(failure)
            throw failure
        } finally {
            watch.cancel(false)
        }
    }

    class Operation internal constructor(private val call: Call, timeoutMs: Int) {
        private val owner = Thread.currentThread()
        private val started = System.nanoTime()
        private val budgetNanos = TimeUnit.MILLISECONDS.toNanos(timeoutMs.toLong())
        @Volatile private var interrupted = false
        @Volatile private var expired = false

        fun cancelIfInactive() {
            if (owner.isInterrupted) interrupted = true
            if (System.nanoTime() - started >= budgetNanos) expired = true
            if (interrupted || expired) call.cancel()
        }

        fun checkActive(cause: Exception? = null) {
            cancelIfInactive()
            if (interrupted) {
                owner.interrupt()
                throw InterruptedIOException("请求已取消").apply { if (cause != null) initCause(cause) }
            }
            if (expired) {
                throw SocketTimeoutException("请求超时").apply { if (cause != null) initCause(cause) }
            }
        }

        /** Count delivered (including transparently decompressed) bytes, never return a truncated body. */
        fun readBytes(response: Response, maxBytes: Int): ByteArray {
            require(maxBytes >= 0) { "maxBytes 必须为非负数" }
            checkActive()
            val body = response.body ?: throw Http.HttpError("空响应")
            val declared = response.header("Content-Length")?.toLongOrNull() ?: -1L
            if (declared > maxBytes.toLong() || body.contentLength() > maxBytes.toLong()) {
                throw BodyLimitException(maxBytes)
            }

            val output = ByteArrayOutputStream(minOf(maxBytes, BUFFER_BYTES))
            val buffer = ByteArray(BUFFER_BYTES)
            val input = body.byteStream()
            var total = 0
            while (true) {
                checkActive()
                // Probe one extra byte to distinguish an exact fit from a truncated response.
                val wanted = minOf(buffer.size.toLong(), maxBytes.toLong() - total + 1L).toInt()
                val read = input.read(buffer, 0, wanted)
                checkActive()
                if (read == -1) break
                if (read == 0) continue
                if (read > maxBytes - total) throw BodyLimitException(maxBytes)
                output.write(buffer, 0, read)
                total += read
            }
            return output.toByteArray()
        }
    }
}

internal class BodyLimitException(val maxBytes: Int) : IOException("响应体超过 $maxBytes 字节限制")
