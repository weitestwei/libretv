package com.libretv.mobile

import java.util.UUID
import java.util.concurrent.TimeUnit

/** Opaque native provenance can cross the renderer once, for one exact document and playback. */
internal class PlayTickets<Authorization : Any>(
    private val clockMs: () -> Long = { TimeUnit.NANOSECONDS.toMillis(System.nanoTime()) },
    private val ttlMs: Long = 2 * 60 * 1000L,
    private val capacity: Int = 64
) {
    private data class Entry<A>(
        val session: Any,
        val url: String,
        val sourceId: String?,
        val liveSourceId: String?,
        val kind: String,
        val authorization: A,
        val expiresAt: Long
    )

    private val entries = LinkedHashMap<String, Entry<Authorization>>()

    init {
        require(ttlMs > 0 && capacity > 0)
    }

    @Synchronized
    fun issue(
        session: Any,
        url: String,
        sourceId: String?,
        liveSourceId: String?,
        kind: String,
        authorization: Authorization
    ): String {
        val now = clockMs()
        entries.entries.removeAll { it.value.expiresAt <= now }
        while (entries.size >= capacity) entries.remove(entries.keys.first())
        val token = UUID.randomUUID().toString()
        entries[token] = Entry(session, url, sourceId, liveSourceId, kind, authorization, now + ttlMs)
        return token
    }

    @Synchronized
    fun consume(
        token: String,
        session: Any,
        url: String,
        sourceId: String?,
        liveSourceId: String?,
        kind: String
    ): Authorization? {
        val entry = entries.remove(token) ?: return null
        return entry.authorization.takeIf {
            entry.expiresAt > clockMs() && entry.session === session && entry.url == url &&
                entry.sourceId == sourceId && entry.liveSourceId == liveSourceId && entry.kind == kind
        }
    }

    @Synchronized
    fun revokeSource(sourceId: String? = null, liveSourceId: String? = null) {
        entries.entries.removeAll {
            (sourceId != null && it.value.sourceId == sourceId) ||
                (liveSourceId != null && it.value.liveSourceId == liveSourceId)
        }
    }

    @Synchronized
    fun clear() = entries.clear()
}
