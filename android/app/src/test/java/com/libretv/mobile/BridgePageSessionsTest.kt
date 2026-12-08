package com.libretv.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue

class BridgePageSessionsTest {
    private val prefix = "0123456789abcdef0123456789abcdef"
    private val nextPrefix = "fedcba9876543210fedcba9876543210"
    private val origin = BridgePageSessions.TRUSTED_ORIGIN
    private val entry = BridgePageSessions.ENTRY_URL

    private class Fixture {
        val ui = LinkedBlockingQueue<Runnable>()
        val workload = BridgeWorkload({ ui.add(it) }, { ui.remove(it); Unit }, 1, 1)
        val pages = BridgePageSessions<Any>(workload)
    }

    @Test
    fun `only committed bundled main frame and platform-provided HTTPS origin may handshake`() {
        val f = Fixture()
        val reply = Any()
        try {
            assertNull(f.pages.prepare(prefix, origin, true, reply))
            f.pages.navigate(true)
            assertNull(f.pages.prepare(prefix, origin, true, reply))
            assertNotNull(f.pages.commit(true))
            assertNull(f.pages.prepare(prefix, origin, false, reply))
            for (untrusted in listOf(
                "http://appassets.androidplatform.net", "https://evil.example",
                "https://appassets.androidplatform.net:444", "https://appassets.androidplatform.net.evil.example",
                "https://attacker@appassets.androidplatform.net", "null"
            )) assertNull(f.pages.prepare(prefix, untrusted, true, reply))
            for (invalid in listOf("", "a".repeat(31), "a".repeat(33), "g".repeat(32), "A".repeat(32))) {
                assertNull(f.pages.prepare(invalid, origin, true, reply))
            }
            assertNotNull(f.pages.prepare(prefix, origin, true, reply))
            assertNotNull(f.pages.prepare(prefix, "$origin:443", true, reply))
            f.pages.navigate(false)
            assertNull(f.pages.commit(false))
            assertNull(f.pages.prepare(prefix, origin, true, reply))
        } finally {
            f.workload.close()
        }
    }

    @Test
    fun `handshake must echo current document prefix and cannot complete across native navigation`() {
        val f = Fixture()
        val oldReply = Any()
        val freshReply = Any()
        try {
            f.pages.navigate(true)
            f.pages.commit(true)
            val oldCandidate = f.pages.prepare(prefix, origin, true, oldReply)!!
            assertNull(f.pages.activate(oldCandidate, nextPrefix))
            assertNull(f.pages.current())

            f.pages.navigate(true)
            f.pages.commit(true)
            assertNull(f.pages.activate(oldCandidate, prefix))
            // Even an old-frame message first received AFTER navigation must prove the new document.
            val delayed = f.pages.prepare(prefix, origin, true, oldReply)!!
            assertNull(f.pages.activate(delayed, nextPrefix))
            val fresh = f.pages.prepare(nextPrefix, origin, true, freshReply)!!
            val page = f.pages.activate(fresh, nextPrefix)!!
            assertSame(page, f.pages.current())
            assertNull(f.pages.request("cb_${prefix}_1", oldReply))
            assertNull(f.pages.request("cb_${nextPrefix}_1", oldReply))
            assertSame(page, f.pages.request("cb_${nextPrefix}_1", freshReply))
        } finally {
            f.workload.close()
        }
    }

    @Test
    fun `duplicate handshake is idempotent while competing older probe cannot replace active page`() {
        val f = Fixture()
        val reply = Any()
        try {
            f.pages.navigate(true)
            f.pages.commit(true)
            val candidate = f.pages.prepare(prefix, origin, true, reply)!!
            val olderProbe = f.pages.prepare(nextPrefix, origin, true, Any())!!
            val page = f.pages.activate(candidate, prefix)!!
            assertNull(f.pages.activate(olderProbe, nextPrefix))
            val duplicate = f.pages.prepare(prefix, origin, true, reply)!!
            assertSame(page, f.pages.activate(duplicate, prefix))
            for (invalid in listOf("cb_${prefix}_", "cb_${prefix}_-1", "cb_${prefix}_1_more", "cb_wrong_1")) {
                assertNull(f.pages.request(invalid, reply))
            }
            assertSame(page, f.pages.request("cb_${prefix}_123", reply))
        } finally {
            f.workload.close()
        }
    }

    @Test
    fun `pagehide retires work only for its own document and restored page binds fresh prefix`() {
        val f = Fixture()
        val reply = Any()
        try {
            f.pages.navigate(true)
            f.pages.commit(true)
            val page = f.pages.activate(f.pages.prepare(prefix, origin, true, reply)!!, prefix)!!
            var oldCallback = false
            assertTrue(f.workload.post(page.workSession) { oldCallback = true })
            val dequeued = f.ui.remove()
            assertFalse(f.pages.hide(nextPrefix, reply))
            assertFalse(f.pages.hide(prefix, Any()))
            assertTrue(f.workload.isCurrent(page.workSession))
            assertTrue(f.pages.hide(prefix, reply))
            dequeued.run()
            assertFalse(oldCallback)
            assertFalse(f.workload.isCurrent(page.workSession))
            assertNull(f.pages.request("cb_${prefix}_1", reply))
            val resumed = f.pages.prepare(nextPrefix, origin, true, reply)!!
            val fresh = f.pages.activate(resumed, nextPrefix)!!
            assertTrue(fresh.workSession.generation > page.workSession.generation)
            assertSame(fresh, f.pages.request("cb_${nextPrefix}_2", reply))
            assertFalse(f.pages.hide(prefix, reply))
            f.workload.close()
            assertNull(f.pages.current())
            assertNull(f.pages.prepare(nextPrefix, origin, true, reply))
        } finally {
            f.workload.close()
        }
    }

    @Test
    fun `trusted entry path and same-document fragments do not permit external or sibling pages`() {
        assertTrue(BridgePageSessions.isTrustedPage(entry))
        assertTrue(BridgePageSessions.isTrustedPage("$entry#/music"))
        assertTrue(BridgePageSessions.isTrustedPage("$origin:443/assets/web/index.html#/sources"))
        for (url in listOf(
            "$origin/assets/web/other.html", "$origin/assets/web/../other.html",
            "$origin/assets/web/%69ndex.html", "$origin.evil.example/assets/web/index.html",
            "http://appassets.androidplatform.net/assets/web/index.html",
            "https://user@appassets.androidplatform.net/assets/web/index.html", "file:///assets/web/index.html"
        )) assertFalse(BridgePageSessions.isTrustedPage(url))
        assertTrue(BridgePageSessions.isSameDocumentNavigation(entry, "$entry#/music"))
        assertTrue(BridgePageSessions.isSameDocumentNavigation("$entry#/music", "$entry#/sources"))
        assertFalse(BridgePageSessions.isSameDocumentNavigation(entry, entry))
        assertFalse(BridgePageSessions.isSameDocumentNavigation("$entry#/music", "$entry#/music"))
        assertFalse(BridgePageSessions.isSameDocumentNavigation(entry, "$entry?reload=true#/music"))
        assertFalse(BridgePageSessions.isSameDocumentNavigation(entry, "https://evil.example/#/music"))
    }
}
