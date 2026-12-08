package com.libretv.mobile.net

import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.SourceConfig
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.BufferedSource
import okio.ForwardingSource
import okio.Timeout
import okio.buffer
import java.io.Closeable
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/** Playback and prefetch share connections, but never obtain an unrestricted HTTP factory. */
object MediaHttp {
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .connectionPool(ConnectionPool(12, 5, TimeUnit.MINUTES))
        .build()

    private val activeSessions = ConcurrentHashMap.newKeySet<Session>()

    /** Public-only by default. A logical playback must share a Session across every child request. */
    fun callFactory(localNetworkOrigin: String? = null): Call.Factory =
        NetworkPolicy.callFactory(client, localNetworkOrigin)

    fun session(
        localNetworkOrigin: String? = null,
        consentValid: () -> Boolean = { true },
        sourceGrantKey: String? = null
    ): Session = Session(localNetworkOrigin, consentValid, sourceGrantKey = sourceGrantKey)

    /** Called after a saved source is disabled, edited, deleted, or loses its explicit consent. */
    fun revokeOrigin(origin: String) {
        val canonical = NetworkPolicy.originOf(origin) ?: return
        activeSessions.toList().forEach { it.revokeOrigin(canonical) }
    }

    /** Close every logical playback session belonging to one trusted saved source identity. */
    fun revokeSource(sourceGrantKey: String) {
        val key = sourceGrantKey.takeIf { it.isNotBlank() } ?: return
        activeSessions.toList().forEach { it.revokeSource(key) }
    }

    fun revokeAllSessions() {
        activeSessions.toList().forEach { it.dropLocalNetworkGrant() }
    }

    /**
     * The intent's origin is only a restriction on a current, saved source grant. Null intentionally
     * stays null: a resolver that visited a public origin must not regain permission at launch.
     */
    fun authorizedLocalNetworkOrigin(
        requestedOrigin: String?,
        sourceId: String?,
        liveSourceId: String?,
        sources: List<SourceConfig>,
        liveSources: List<LiveSourceConfig>,
        authorizationRevision: Long? = null
    ): String? {
        val requested = requestedOrigin?.let(NetworkPolicy::originOf) ?: return null
        val revision = authorizationRevision?.takeIf { it >= 0L } ?: return null
        if (!sourceId.isNullOrBlank() && !liveSourceId.isNullOrBlank()) return null
        val saved = if (!liveSourceId.isNullOrBlank()) {
            liveSources.find {
                it.id == liveSourceId && it.enabled && it.allowLocalNetwork && it.authorizationRevision == revision
            }?.url?.let(NetworkPolicy::originOf)
        } else {
            sources.find {
                it.id == sourceId && it.enabled && it.allowLocalNetwork && it.authorizationRevision == revision
            }?.api?.let(NetworkPolicy::originOf)
        }
        return saved?.takeIf { it == requested }
    }

    /**
     * One monotonic grant for an entire player session, including HTML resolution, HLS playlists,
     * keys, maps, segments and prefetch. Each policy call still checks every DNS/redirect hop.
     */
    class Session internal constructor(
        localNetworkOrigin: String?,
        private val consentValid: () -> Boolean = { true },
        private val factoryForOrigin: (String?, (String, String) -> Unit) -> Call.Factory =
            { origin, changed -> NetworkPolicy.callFactory(client, origin, changed) },
        private val responseOrigin: (Response) -> String? = NetworkPolicy::responseLocalNetworkOrigin,
        val sourceGrantKey: String? = null
    ) : Call.Factory, Closeable {
        private val lock = Any()
        private var origin = localNetworkOrigin?.let(NetworkPolicy::originOf)
        private var closed = false
        private var version = 0L
        private val calls = LinkedHashSet<SessionCall>()
        private val revocationListeners = LinkedHashSet<() -> Unit>()

        init {
            if (origin != null || !sourceGrantKey.isNullOrBlank()) activeSessions.add(this)
        }

        val localNetworkOrigin: String?
            get() {
                refreshAuthorization()
                return synchronized(lock) { origin }
            }

        /** Cache entries made under an old authorization cannot be reused after a downgrade. */
        val authorizationVersion: Long
            get() {
                refreshAuthorization()
                return synchronized(lock) { version }
            }

        val isClosed: Boolean get() = synchronized(lock) { closed }

        fun addRevocationListener(listener: () -> Unit) {
            synchronized(lock) {
                if (!closed) revocationListeners.add(listener)
            }
        }

        fun refreshAuthorization() {
            if (synchronized(lock) { origin == null || closed }) return
            val valid = try { consentValid() } catch (_: Exception) { false }
            if (!valid) dropGrant(revoked = true)
        }

        /** Also used for extracted URLs before their first HTTP request is created. */
        fun restrictTo(url: String) {
            refreshAuthorization()
            val target = NetworkPolicy.originOf(url)
                ?: throw NetworkPolicyException("仅支持有效的 HTTP(S) 播放地址")
            if (synchronized(lock) { origin != null && origin != target }) dropGrant()
        }

        /** Intersect trusted resolver provenance; this can never issue or restore a grant. */
        fun restrictLocalNetworkOrigin(effectiveOrigin: String?) {
            val effective = effectiveOrigin?.let(NetworkPolicy::originOf)
            if (synchronized(lock) { origin != null && origin != effective }) dropGrant()
        }

        fun dropLocalNetworkGrant() = dropGrant()

        override fun newCall(request: Request): Call {
            restrictTo(request.url.toString())
            return synchronized(lock) {
                if (closed) throw IOException("播放请求已取消")
                lateinit var call: SessionCall
                val factory = factoryForOrigin(origin) { _, _ ->
                    // The core signals before the next hop, even if that hop later fails.
                    synchronized(lock) { call.effectiveOrigin = null }
                    dropGrant()
                }
                call = SessionCall(factory.newCall(request), origin)
                calls.add(call)
                call
            }
        }

        internal fun revokeOrigin(target: String) {
            if (synchronized(lock) { origin == target && !closed }) dropGrant(revoked = true)
        }

        internal fun revokeSource(target: String) {
            if (sourceGrantKey == target) close(revoked = true)
        }

        private fun dropGrant(revoked: Boolean = false) {
            val cancelled: List<SessionCall>
            val listeners: List<() -> Unit>
            synchronized(lock) {
                if (origin == null || closed) return
                origin = null
                version++
                cancelled = calls.filter { it.effectiveOrigin != null }
                listeners = if (revoked) revocationListeners.toList() else emptyList()
            }
            if (sourceGrantKey.isNullOrBlank()) activeSessions.remove(this)
            cancelled.forEach { it.cancel() }
            listeners.forEach { listener ->
                try { listener() } catch (_: Exception) { /* Revocation must finish for every call. */ }
            }
        }

        override fun close() = close(revoked = false)

        private fun close(revoked: Boolean) {
            val cancelled: List<SessionCall>
            val listeners: List<() -> Unit>
            synchronized(lock) {
                if (closed) return
                closed = true
                origin = null
                version++
                cancelled = calls.toList()
                listeners = if (revoked) revocationListeners.toList() else emptyList()
                calls.clear()
                revocationListeners.clear()
            }
            activeSessions.remove(this)
            cancelled.forEach { it.cancel() }
            listeners.forEach { listener ->
                try { listener() } catch (_: Exception) { /* Notify every playback owner. */ }
            }
        }

        private fun received(call: SessionCall, response: Response): Response {
            // Update this call before dropping the grant so a public redirect keeps streaming.
            val effective = responseOrigin(response)?.takeIf {
                it == NetworkPolicy.originOf(response.request.url.toString())
            }
            synchronized(lock) { call.effectiveOrigin = effective }
            if (effective == null) dropGrant()
            refreshAuthorization()
            call.checkActive()
            val body = response.body
            if (body == null) {
                finished(call)
                return response
            }
            val source = object : ForwardingSource(body.source()) {
                override fun read(sink: okio.Buffer, byteCount: Long): Long {
                    try {
                        refreshAuthorization()
                        call.checkActive()
                        val count = super.read(sink, byteCount)
                        call.checkActive()
                        if (count == -1L) finished(call)
                        return count
                    } catch (failure: IOException) {
                        call.cancel()
                        finished(call)
                        throw failure
                    }
                }

                override fun close() {
                    try { super.close() } finally { finished(call) }
                }
            }.buffer()
            return response.newBuilder().body(object : ResponseBody() {
                override fun contentType(): MediaType? = body.contentType()
                override fun contentLength(): Long = body.contentLength()
                override fun source(): BufferedSource = source
            }).build()
        }

        private fun finished(call: SessionCall) {
            synchronized(lock) { calls.remove(call) }
        }

        private inner class SessionCall(
            private val delegate: Call,
            var effectiveOrigin: String?
        ) : Call {
            fun checkActive() {
                val allowed = synchronized(lock) {
                    !closed && (effectiveOrigin == null || effectiveOrigin == origin)
                }
                if (!allowed || delegate.isCanceled()) {
                    delegate.cancel()
                    throw IOException("播放请求已取消或局域网授权已撤销")
                }
            }

            override fun request(): Request = delegate.request()
            override fun timeout(): Timeout = delegate.timeout()
            override fun isExecuted(): Boolean = delegate.isExecuted()
            override fun isCanceled(): Boolean = delegate.isCanceled()
            override fun clone(): Call = newCall(request())

            override fun cancel() {
                delegate.cancel()
                finished(this)
            }

            override fun execute(): Response {
                var response: Response? = null
                try {
                    refreshAuthorization()
                    checkActive()
                    response = delegate.execute()
                    return received(this, response)
                } catch (failure: Exception) {
                    cancel()
                    response?.close()
                    throw failure
                }
            }

            override fun enqueue(responseCallback: Callback) {
                refreshAuthorization()
                val blocked = synchronized(lock) { closed || delegate.isCanceled() ||
                    (effectiveOrigin != null && effectiveOrigin != origin) }
                if (blocked) {
                    cancel()
                    responseCallback.onFailure(this, IOException("播放请求已取消或局域网授权已撤销"))
                    return
                }
                delegate.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        finished(this@SessionCall)
                        responseCallback.onFailure(this@SessionCall, e)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        val guarded = try {
                            received(this@SessionCall, response)
                        } catch (failure: IOException) {
                            cancel()
                            response.close()
                            responseCallback.onFailure(this@SessionCall, failure)
                            return
                        }
                        responseCallback.onResponse(this@SessionCall, guarded)
                    }
                })
            }
        }
    }
}
