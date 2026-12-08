package com.libretv.mobile.net

import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.SourceConfig

/** Native source revisions prevent captured pre-edit models from restoring a revoked grant. */
internal object SourceNetworkGrants {
    private data class Entry(val revision: Long, val origin: String, val grant: NetworkPolicy.LocalNetworkGrant)

    private val lock = Any()
    private val entries = mutableMapOf<String, Entry>()
    private val minimumRevisions = mutableMapOf<String, Long>()
    private val permanentlyRevoked = mutableSetOf<String>()

    fun forSource(source: SourceConfig): NetworkPolicy.LocalNetworkGrant? = forConfig(
        "vod:${source.id}", source.authorizationRevision, source.enabled,
        source.allowLocalNetwork, source.api
    )

    fun forLiveSource(source: LiveSourceConfig): NetworkPolicy.LocalNetworkGrant? = forConfig(
        "live:${source.id}", source.authorizationRevision, source.enabled,
        source.allowLocalNetwork, source.url
    )

    fun advanceRevision(sourceKey: String, revision: Long) = synchronized(lock) {
        val next = maxOf(minimumRevisions[sourceKey] ?: 0L, revision.coerceAtLeast(0L))
        minimumRevisions[sourceKey] = next
        if ((entries[sourceKey]?.revision ?: next) < next) revokeLocked(sourceKey)
    }

    fun invalidate(sourceKey: String, oldRevision: Long) = synchronized(lock) {
        if (oldRevision == Long.MAX_VALUE) {
            permanentlyRevoked.add(sourceKey)
            revokeLocked(sourceKey)
        } else {
            advanceRevision(sourceKey, oldRevision + 1L)
        }
    }

    fun revoke(sourceKey: String) = synchronized(lock) { revokeLocked(sourceKey) }

    fun revokeAll() = synchronized(lock) {
        entries.values.forEach { it.grant.revoke() }
        entries.clear()
        // Tombstones must survive cache clearing while old tasks can still hold source snapshots.
        NetworkPolicy.revokeAllSources()
    }

    private fun revokeLocked(sourceKey: String) {
        entries.remove(sourceKey)?.grant?.revoke()
        NetworkPolicy.revokeSource(sourceKey)
    }

    private fun forConfig(
        key: String,
        revision: Long,
        enabled: Boolean,
        allowed: Boolean,
        address: String
    ): NetworkPolicy.LocalNetworkGrant? = synchronized(lock) {
        val minimum = minimumRevisions[key] ?: 0L
        if (key in permanentlyRevoked || revision < 0L || revision < minimum) return@synchronized null
        val current = entries[key]
        if (current != null && revision < current.revision) return@synchronized null
        minimumRevisions[key] = maxOf(minimum, revision)
        val origin = NetworkPolicy.originOf(address)
        if (!enabled || !allowed || origin == null) {
            revokeLocked(key)
            return@synchronized null
        }
        if (current?.revision == revision && current.origin == origin && !current.grant.isRevoked) {
            return@synchronized current.grant
        }
        revokeLocked(key)
        NetworkPolicy.sourceGrant(key, origin).also { entries[key] = Entry(revision, origin, it) }
    }
}
