package com.libretv.mobile

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PlayTicketsTest {
    @Test fun `opaque ticket is exact one use and expires at its deadline`() {
        var now = 10L
        val tickets = PlayTickets<String>({ now }, ttlMs = 20L)
        val session = Any()
        val token = tickets.issue(session, "https://media.test/a", "source", null, "hls", "native")
        assertFalse(token.contains("native"))
        assertEquals("native", tickets.consume(token, session, "https://media.test/a", "source", null, "hls"))
        assertNull(tickets.consume(token, session, "https://media.test/a", "source", null, "hls"))
        val expired = tickets.issue(session, "https://media.test/a", "source", null, "hls", "native")
        now = 30L
        assertNull(tickets.consume(expired, session, "https://media.test/a", "source", null, "hls"))
    }

    @Test fun `document url source and kind mismatches burn the ticket`() {
        val tickets = PlayTickets<String>()
        val session = Any()
        fun issue() = tickets.issue(session, "https://media.test/a", "source", null, "hls", "native")
        for (mismatch in 0..4) {
            val token = issue()
            assertNull(tickets.consume(
                token, if (mismatch == 0) Any() else session,
                if (mismatch == 1) "https://media.test/b" else "https://media.test/a",
                if (mismatch == 2) "other" else "source",
                if (mismatch == 3) "live" else null,
                if (mismatch == 4) "flv" else "hls"
            ))
            assertNull(tickets.consume(token, session, "https://media.test/a", "source", null, "hls"))
        }
    }

    @Test fun `capacity and source revocation retain only eligible tickets`() {
        val tickets = PlayTickets<String>(capacity = 2)
        val session = Any()
        val first = tickets.issue(session, "a", "first", null, "hls", "first")
        val second = tickets.issue(session, "b", "second", null, "hls", "second")
        val live = tickets.issue(session, "c", null, "second", "hls", "live")
        assertNull(tickets.consume(first, session, "a", "first", null, "hls"))
        tickets.revokeSource(sourceId = "second")
        assertNull(tickets.consume(second, session, "b", "second", null, "hls"))
        assertEquals("live", tickets.consume(live, session, "c", null, "second", "hls"))
        val cleared = tickets.issue(session, "d", null, "live", "hls", "cleared")
        tickets.clear()
        assertNull(tickets.consume(cleared, session, "d", null, "live", "hls"))
    }

    @Test fun `concurrent consumers receive a ticket at most once`() {
        val tickets = PlayTickets<String>()
        val session = Any()
        val token = tickets.issue(session, "a", "source", null, "hls", "native")
        val pool = Executors.newFixedThreadPool(4)
        try {
            val results = (0 until 20).map {
                pool.submit<String?> { tickets.consume(token, session, "a", "source", null, "hls") }
            }.map { it.get(5, TimeUnit.SECONDS) }
            assertEquals(1, results.count { it == "native" })
        } finally { pool.shutdownNow() }
    }
}
