package com.libretv.mobile.net

import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.SourceConfig
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Saved snapshots may restrict an authorization, but never restore or revoke a newer revision. */
class SourceNetworkGrantsTest {
    private fun source(revision: Long = 0L) = SourceConfig(
        UUID.randomUUID().toString(), "Source", "$ORIGIN/api", allowLocalNetwork = true,
        authorizationRevision = revision
    )

    @After fun revokeActiveGrants() {
        SourceNetworkGrants.revokeAll()
    }

    @Test fun `only enabled explicitly authorized valid saved sources issue grants`() {
        val source = source()
        assertNull(SourceNetworkGrants.forSource(source.copy(allowLocalNetwork = false)))
        assertNull(SourceNetworkGrants.forSource(source.copy(enabled = false)))
        assertNull(SourceNetworkGrants.forSource(source.copy(api = "file:///private")))
        assertNull(SourceNetworkGrants.forSource(source.copy(authorizationRevision = -1L)))
        val live = LiveSourceConfig(source.id, "Live", "$ORIGIN/list.m3u", allowLocalNetwork = true)
        assertNull(SourceNetworkGrants.forLiveSource(live.copy(enabled = false)))
        assertNull(SourceNetworkGrants.forLiveSource(live.copy(allowLocalNetwork = false)))
        assertNotNull(SourceNetworkGrants.forSource(source))
        assertNotNull(SourceNetworkGrants.forLiveSource(live))
    }

    @Test fun `one revision reuses its grant and a newer revision cancels the old one`() {
        val saved = source(1L)
        val first = SourceNetworkGrants.forSource(saved)!!
        assertSame(first, SourceNetworkGrants.forSource(saved.copy(name = "Renamed")))
        val current = SourceNetworkGrants.forSource(saved.copy(authorizationRevision = 2L))!!
        assertNotSame(first, current)
        assertTrue(first.isRevoked)
        assertFalse(current.isRevoked)
        assertNull(SourceNetworkGrants.forSource(saved))
        assertNull(SourceNetworkGrants.forSource(saved.copy(allowLocalNetwork = false)))
        assertFalse(current.isRevoked)
        assertSame(current, SourceNetworkGrants.forSource(saved.copy(authorizationRevision = 2L)))
    }

    @Test fun `revision advance rejects stale source snapshots without cancelling the current grant`() {
        val old = source(3L)
        val key = "vod:${old.id}"
        val previous = SourceNetworkGrants.forSource(old)!!
        SourceNetworkGrants.advanceRevision(key, 4L)
        assertTrue(previous.isRevoked)
        assertNull(SourceNetworkGrants.forSource(old))
        val updated = old.copy(authorizationRevision = 4L)
        val current = SourceNetworkGrants.forSource(updated)!!
        SourceNetworkGrants.advanceRevision(key, 2L)
        assertNull(SourceNetworkGrants.forSource(old))
        assertFalse(current.isRevoked)
        assertSame(current, SourceNetworkGrants.forSource(updated))
    }

    @Test fun `source removal tombstones survive clearing active network grants`() {
        val old = source(7L)
        val grant = SourceNetworkGrants.forSource(old)!!
        SourceNetworkGrants.invalidate("vod:${old.id}", old.authorizationRevision)
        assertTrue(grant.isRevoked)
        SourceNetworkGrants.revokeAll()
        assertNull(SourceNetworkGrants.forSource(old))
        assertNotNull(SourceNetworkGrants.forSource(old.copy(authorizationRevision = 8L)))
    }

    @Test fun `removing maximum revision permanently revokes captured snapshots`() {
        val old = source(Long.MAX_VALUE)
        val grant = SourceNetworkGrants.forSource(old)!!
        SourceNetworkGrants.invalidate("vod:${old.id}", Long.MAX_VALUE)
        assertTrue(grant.isRevoked)
        assertNull(SourceNetworkGrants.forSource(old))
        SourceNetworkGrants.revokeAll()
        assertNull(SourceNetworkGrants.forSource(old))
    }

    @Test fun `same origin sources and vod live identities have independent grants`() {
        val first = source()
        val second = source()
        val live = LiveSourceConfig(first.id, "Live", "$ORIGIN/list.m3u", allowLocalNetwork = true)
        val a = SourceNetworkGrants.forSource(first)!!
        val b = SourceNetworkGrants.forSource(second)!!
        val c = SourceNetworkGrants.forLiveSource(live)!!
        SourceNetworkGrants.invalidate("vod:${first.id}", 0L)
        assertTrue(a.isRevoked)
        assertFalse(b.isRevoked)
        assertFalse(c.isRevoked)
        assertSame(b, SourceNetworkGrants.forSource(second))
        assertSame(c, SourceNetworkGrants.forLiveSource(live))
    }

    @Test fun `concurrent stale snapshots cannot displace current authorization`() {
        val old = source(1L)
        SourceNetworkGrants.advanceRevision("vod:${old.id}", 2L)
        val updated = old.copy(authorizationRevision = 2L)
        val current = SourceNetworkGrants.forSource(updated)!!
        val workers = Executors.newFixedThreadPool(4)
        val start = CountDownLatch(1)
        try {
            val tasks = (0 until 4).map { worker ->
                workers.submit {
                    assertTrue(start.await(5, TimeUnit.SECONDS))
                    repeat(40) {
                        if (worker % 2 == 0) assertNull(SourceNetworkGrants.forSource(old))
                        else assertSame(current, SourceNetworkGrants.forSource(updated))
                    }
                }
            }
            start.countDown()
            tasks.forEach { it.get(10, TimeUnit.SECONDS) }
            assertFalse(current.isRevoked)
        } finally {
            workers.shutdownNow()
        }
    }

    companion object {
        private const val ORIGIN = "http://192.168.1.20:8080"
    }
}
