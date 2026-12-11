package com.libretv.mobile.net

import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.BufferedSource
import okio.ForwardingSource
import okio.Timeout
import okio.buffer
import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetAddress
import java.net.Proxy
import java.net.SocketTimeoutException
import java.util.LinkedHashMap
import java.util.WeakHashMap
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * DNS and redirects belong to the outer Call, so newCall() never blocks the UI on DNS.
 * A new pinned client handles exactly one hop; its URL still supplies Host, SNI and TLS checks.
 */
internal class PolicyCallFactory(
    internal val client: OkHttpClient,
    internal val grant: NetworkPolicy.LocalNetworkGrant?,
    internal val onOriginChange: ((from: String, to: String) -> Unit)? = null,
    private val nanoTime: () -> Long = System::nanoTime
) : Call.Factory {
    // Positive-only short-TTL cache shared by this factory's calls. It stores raw addresses
    // only: every hit is re-checked by validateAddresses under the current request's
    // allowLocal/origin scope before use, and a failed re-check evicts instead of connecting.
    private data class CachedDns(val addresses: List<InetAddress>, val expiresAtNanos: Long)

    private val dnsCache = object : LinkedHashMap<String, CachedDns>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedDns>?): Boolean =
            size > DNS_CACHE_MAX_ENTRIES
    }

    private fun cachedAddresses(host: String): List<InetAddress>? {
        val now = System.nanoTime()
        synchronized(dnsCache) {
            val entry = dnsCache[host]
            if (entry == null) return null
            if (now - entry.expiresAtNanos >= 0) {
                dnsCache.remove(host)
                return null
            }
            return entry.addresses
        }
    }

    private fun cacheAddresses(host: String, addresses: List<InetAddress>) {
        if (addresses.isEmpty()) return
        val expiresAt = System.nanoTime() + DNS_CACHE_TTL_NANOS
        synchronized(dnsCache) { dnsCache[host] = CachedDns(addresses, expiresAt) }
    }

    private fun evictCachedAddresses(host: String) {
        synchronized(dnsCache) { dnsCache.remove(host) }
    }

    private val publicPool = synchronized(publicPools) {
        publicPools.getOrPut(client.connectionPool) { ConnectionPool(16, 5, TimeUnit.MINUTES) }
    }

    override fun newCall(request: Request): Call = PolicyCall(this, request)

    internal fun hopClient(request: Request, addresses: List<InetAddress>, scoped: Boolean): OkHttpClient {
        val attempted = AtomicBoolean()
        val dispatched = AtomicBoolean()
        return client.newBuilder()
            .dns(NetworkPolicy.PinnedDns(request.url.host, addresses))
            .proxy(Proxy.NO_PROXY)
            .proxyAuthenticator(Authenticator.NONE)
            .authenticator(Authenticator.NONE)
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            // Do not share LAN sockets or cache entries, even between calls holding the same grant.
            .connectionPool(if (scoped) ConnectionPool(0, 1, TimeUnit.SECONDS) else publicPool)
            .apply {
                if (scoped) cache(null)
                // Guard application interceptor rewrites before ConnectInterceptor can open a socket.
                interceptors().add { chain ->
                    if (!dispatched.compareAndSet(false, true) || chain.request().url != request.url) {
                        throw NetworkPolicyException("拦截器重复请求或改变了已验证的目标地址")
                    }
                    NetworkPolicy.checkRequest(chain.request())
                    chain.proceed(chain.request().newBuilder()
                        .header("Host", NetworkPolicy.hostHeader(request.url)).build())
                }
            }
            .addNetworkInterceptor { chain ->
                if (!attempted.compareAndSet(false, true)) {
                    throw NetworkPolicyException("禁止未经策略验证的内部重试")
                }
                if (chain.request().url != request.url) {
                    throw NetworkPolicyException("拦截器改变了已验证的目标地址")
                }
                NetworkPolicy.checkRequest(chain.request())
                chain.proceed(chain.request().newBuilder()
                    .header("Host", NetworkPolicy.hostHeader(request.url))
                    .build())
            }
            .build()
    }

    private class PolicyCall(
        private val factory: PolicyCallFactory,
        private val originalRequest: Request
    ) : Call {
        private val executed = AtomicBoolean()
        private val cancelled = AtomicBoolean()
        private val finished = AtomicBoolean()
        private val lock = Any()
        private val timeout = Timeout().timeout(factory.client.callTimeoutMillis.toLong(), TimeUnit.MILLISECONDS)
        @Volatile private var started = 0L
        private var headersStarted = 0L
        private var awaitingHeaders = true
        @Volatile private var expired = false
        @Volatile private var interrupted = false
        @Volatile private var owner: Thread? = null
        @Volatile private var activeCall: Call? = null
        @Volatile private var lookup: Future<List<InetAddress>>? = null
        @Volatile private var watch: ScheduledFuture<*>? = null
        @Volatile private var heldGrant: NetworkPolicy.LocalNetworkGrant? = null
        // Hosts this call already resolved once. Cross-host redirect hops resolve fresh so
        // origin-change scope changes are never answered from another hop's cache entry.
        private val resolvedHosts = mutableSetOf<String>()

        override fun request(): Request = originalRequest
        override fun timeout(): Timeout = timeout
        override fun isExecuted(): Boolean = executed.get()
        override fun isCanceled(): Boolean = cancelled.get()

        override fun clone(): Call = PolicyCall(factory, originalRequest).also {
            it.timeout().timeout(timeout.timeoutNanos(), TimeUnit.NANOSECONDS)
            if (timeout.hasDeadline()) it.timeout().deadlineNanoTime(timeout.deadlineNanoTime())
        }

        override fun cancel() {
            cancelled.set(true)
            synchronized(lock) {
                activeCall?.cancel()
                lookup?.cancel(true)
            }
            finish()
        }

        private fun begin() {
            check(executed.compareAndSet(false, true)) { "Already Executed" }
            started = System.nanoTime()
            // One setup budget covers DNS, TCP/TLS and final response headers across all redirects.
            // It is separate from call/read timeouts so live response bodies can remain unbounded.
            headersStarted = factory.nanoTime()
            watch = watchdog.scheduleAtFixedRate({ cancelIfInactive() }, 25, 25, TimeUnit.MILLISECONDS)
            if (finished.get()) watch?.cancel(false)
        }

        override fun execute(): Response {
            begin()
            return runRequest()
        }

        override fun enqueue(responseCallback: Callback) {
            begin()
            try {
                factory.client.dispatcher.executorService.execute {
                    val response = try {
                        runRequest()
                    } catch (error: IOException) {
                        responseCallback.onFailure(this, error)
                        return@execute
                    }
                    // Exceptions thrown by onResponse belong to the callback, not onFailure.
                    try {
                        responseCallback.onResponse(this, response)
                    } catch (error: Throwable) {
                        cancel()
                        response.close()
                        throw error
                    }
                }
            } catch (error: RejectedExecutionException) {
                cancel()
                responseCallback.onFailure(this, InterruptedIOException("executor rejected").apply { initCause(error) })
            }
        }

        private fun runRequest(): Response {
            owner = Thread.currentThread()
            try {
                checkActive()
                if (factory.grant?.isRevoked == true) throw NetworkPolicyException("局域网授权已撤销")
                NetworkPolicy.checkRequest(originalRequest)
                var request = originalRequest
                heldGrant = factory.grant?.takeIf { it.origin == NetworkPolicy.origin(request.url) }
                heldGrant?.let { grant ->
                    grant.register(this)
                    if (finished.get()) grant.unregister(this)
                }
                checkActive()
                var prior: Response? = null
                var redirects = 0
                while (true) {
                    checkActive()
                    val scoped = heldGrant != null
                    val addresses = resolve(request.url.host)
                    checkActive()
                    try {
                        NetworkPolicy.validateAddresses(addresses, allowLocal = scoped)
                    } catch (error: NetworkPolicyException) {
                        // A cached answer is never trusted under a changed scope: evict it and
                        // fail closed instead of silently re-resolving or connecting to it.
                        evictIfCached(request.url.host, addresses)
                        throw error
                    }
                    request = request.newBuilder()
                        .header("Host", NetworkPolicy.hostHeader(request.url))
                        .tag(NetworkAccess::class.java, NetworkAccess(heldGrant?.origin, heldGrant))
                        .apply { if (scoped) header("Connection", "close") }
                        .build()
                    val retryAfter = AtomicReference<List<String>?>()
                    val hopClient = factory.hopClient(request, addresses, scoped).newBuilder()
                        .addNetworkInterceptor { chain ->
                            val response = chain.proceed(chain.request())
                            // OkHttp retries 503 + Retry-After: 0 even when retryOnConnectionFailure=false.
                            // Shield that header inside RetryAndFollowUpInterceptor, then restore it.
                            if (response.code == 503 && response.header("Retry-After")?.let {
                                    it.isNotEmpty() && it.all { c -> c in '0'..'9' } && it.toLongOrNull() == 0L
                                } == true) {
                                retryAfter.set(response.headers.values("Retry-After"))
                                response.newBuilder().header("Retry-After", Int.MAX_VALUE.toString()).build()
                            } else response
                        }
                        .build()
                    val call = hopClient.newCall(request)
                    call.timeout().timeout(timeout.timeoutNanos(), TimeUnit.NANOSECONDS)
                    if (timeout.hasDeadline()) call.timeout().deadlineNanoTime(timeout.deadlineNanoTime())
                    synchronized(lock) {
                        activeCall = call
                        if (cancelled.get()) call.cancel()
                    }
                    var response = call.execute()
                    try {
                        checkActive()
                        if (response.request.url != request.url) {
                            throw NetworkPolicyException("响应来自未经验证的目标地址")
                        }
                        retryAfter.get()?.let { values ->
                            response = response.newBuilder().removeHeader("Retry-After")
                                .apply { values.forEach { addHeader("Retry-After", it) } }.build()
                        }
                        response = response.newBuilder()
                            .request(response.request.newBuilder()
                                .tag(NetworkAccess::class.java, NetworkAccess(heldGrant?.origin, heldGrant)).build())
                            .priorResponse(prior)
                            .build()
                        val location = response.header("Location")
                        if (response.code !in REDIRECT_CODES || location == null) {
                            synchronized(lock) {
                                // Serialize the final expiry check with the watchdog: once headers
                                // win this race, the setup deadline must never cancel a live body.
                                if (factory.nanoTime() - headersStarted >= HEADERS_TIMEOUT_NANOS) expired = true
                                awaitingHeaders = false
                            }
                            checkActive()
                            return trackBody(response, if (scoped) hopClient.connectionPool else null)
                        }
                        // Never drain an untrusted redirect body to get a reusable connection.
                        call.cancel()
                        response.close()
                        val currentOrigin = NetworkPolicy.origin(request.url)
                        val next = NetworkPolicy.redirectUrl(request.url, location) { resolved ->
                            val nextOrigin = NetworkPolicy.origin(resolved)
                            if (nextOrigin != currentOrigin) {
                                heldGrant?.unregister(this)
                                heldGrant = null // Permanent: a return redirect must not regain the grant.
                                // The caller may downgrade its wider media session before a rejected hop.
                                // Unregister first so downgrading a session grant preserves this public call.
                                factory.onOriginChange?.invoke(currentOrigin, nextOrigin)
                            }
                        }
                        if (redirects++ >= NetworkPolicy.MAX_REDIRECTS) {
                            throw NetworkPolicyException("重定向次数超过 5 次限制")
                        }
                        val builder = request.newBuilder().url(next)
                        if (NetworkPolicy.origin(next) != currentOrigin) {
                            builder.removeHeader("Authorization")
                                .removeHeader("Cookie")
                                .removeHeader("Proxy-Authorization")
                                .removeHeader("Connection")
                        }
                        if ((response.code == 303 && request.method != "HEAD") ||
                            ((response.code == 301 || response.code == 302) && request.method == "POST")) {
                            builder.method("GET", null)
                                .removeHeader("Content-Type")
                                .removeHeader("Content-Length")
                                .removeHeader("Transfer-Encoding")
                        } else if (request.body?.isOneShot() == true || request.body?.isDuplex() == true) {
                            throw NetworkPolicyException("不能重放一次性重定向请求体")
                        }
                        prior = response.newBuilder().body(null).networkResponse(null).cacheResponse(null).build()
                        request = builder.build()
                        NetworkPolicy.checkRequest(request)
                        synchronized(lock) { activeCall = null }
                    } catch (error: Throwable) {
                        call.cancel()
                        response.close()
                        throw error
                    }
                }
            } catch (error: Throwable) {
                cancel()
                throw normalize(error)
            } finally {
                owner = null
            }
        }

        private fun evictIfCached(host: String, addresses: List<InetAddress>) {
            synchronized(resolvedHosts) {
                val servedFromCache = host !in resolvedHosts
                resolvedHosts += host
                if (servedFromCache) factory.evictCachedAddresses(host)
                Unit
            }
        }

        private fun resolve(host: String): List<InetAddress> {
            NetworkPolicy.literalAddress(host)?.let { return listOf(it) }
            checkActive()
            val cached = synchronized(resolvedHosts) {
                if (host in resolvedHosts) null else factory.cachedAddresses(host)
            }
            if (cached != null) {
                checkActive()
                return cached
            }
            val future = resolver.submit<List<InetAddress>> { factory.client.dns.lookup(host).toList() }
            synchronized(lock) {
                lookup = future
                if (cancelled.get()) future.cancel(true)
            }
            try {
                val resolved = future.get()
                synchronized(resolvedHosts) { resolvedHosts += host }
                // Positive results only: failures and empty answers are never cached.
                if (resolved.isNotEmpty()) factory.cacheAddresses(host, resolved)
                return resolved
            } catch (error: InterruptedException) {
                interrupted = true
                Thread.currentThread().interrupt()
                cancel()
                throw normalize(error)
            } catch (error: ExecutionException) {
                throw normalize(error.cause ?: error)
            } catch (error: CancellationException) {
                throw normalize(error)
            } finally {
                synchronized(lock) { if (lookup === future) lookup = null }
            }
        }

        private fun cancelIfInactive() {
            synchronized(lock) {
                if (finished.get()) return
                if (owner?.isInterrupted == true) interrupted = true
                val now = System.nanoTime()
                val budget = timeout.timeoutNanos()
                if ((awaitingHeaders && factory.nanoTime() - headersStarted >= HEADERS_TIMEOUT_NANOS) ||
                    (budget != 0L && now - started >= budget) ||
                    (timeout.hasDeadline() && now - timeout.deadlineNanoTime() >= 0)) expired = true
            }
            if (interrupted || expired) cancel()
        }

        private fun checkActive() {
            if (Thread.currentThread().isInterrupted) interrupted = true
            cancelIfInactive()
            if (interrupted || expired || cancelled.get()) throw normalize(IOException("Canceled"))
        }

        private fun normalize(error: Throwable): IOException = when {
            interrupted -> InterruptedIOException("请求已取消").apply { initCause(error) }
            expired -> SocketTimeoutException("请求超时").apply { initCause(error) }
            cancelled.get() && error !is NetworkPolicyException && error !is IOException -> IOException("Canceled", error)
            error is IOException -> error
            else -> IOException(error.message ?: "请求失败", error)
        }

        private fun finish() {
            if (!finished.compareAndSet(false, true)) return
            watch?.cancel(false)
            heldGrant?.unregister(this)
        }

        private fun trackBody(response: Response, isolatedPool: ConnectionPool?): Response {
            val body = response.body
            if (body == null || body.contentLength() == 0L) {
                finish()
                isolatedPool?.evictAll()
                return response
            }
            val source = object : ForwardingSource(body.source()) {
                private var ended = false
                private var delivered = 0L
                private val expected = body.contentLength()
                override fun read(sink: okio.Buffer, byteCount: Long): Long {
                    owner = Thread.currentThread()
                    try {
                        checkActive()
                        val read = super.read(sink, byteCount)
                        checkActive()
                        if (read > 0) delivered += read
                        if (read == -1L || (expected >= 0 && delivered >= expected)) {
                            ended = true
                            finish()
                            isolatedPool?.evictAll()
                        }
                        return read
                    } catch (error: Throwable) {
                        cancel()
                        throw normalize(error)
                    } finally {
                        owner = null
                    }
                }

                override fun close() {
                    // An unread body must not be drained after cancellation or redirect rejection.
                    if (!ended) cancel()
                    owner = Thread.currentThread()
                    try {
                        super.close()
                    } finally {
                        owner = null
                        finish()
                        isolatedPool?.evictAll()
                    }
                }
            }.buffer()
            return response.newBuilder().body(object : ResponseBody() {
                override fun contentType() = body.contentType()
                override fun contentLength(): Long = body.contentLength()
                override fun source(): BufferedSource = source
            }).build()
        }
    }

    companion object {
        internal val HEADERS_TIMEOUT_NANOS = TimeUnit.SECONDS.toNanos(12)
        private val DNS_CACHE_TTL_NANOS = TimeUnit.SECONDS.toNanos(30)
        private const val DNS_CACHE_MAX_ENTRIES = 256
        private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
        private val publicPools = WeakHashMap<ConnectionPool, ConnectionPool>()
        private val resolver = Executors.newFixedThreadPool(8) { task ->
            Thread(task, "libretv-policy-dns").apply { isDaemon = true }
        }
        private val watchdog = ScheduledThreadPoolExecutor(1) { task ->
            Thread(task, "libretv-policy-watchdog").apply { isDaemon = true }
        }.apply { removeOnCancelPolicy = true }
    }
}
