package com.libretv.mobile.net

import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.SourceConfig
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Timeout
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

/** Native grant propagation and revocation without DNS, sockets or Android framework behavior. */
class MediaHttpTest {
    private val sessions = mutableListOf<MediaHttp.Session>()

    @After fun closeSessions() {
        sessions.forEach { it.close() }
    }

    private fun session(
        origin: String? = ORIGIN,
        valid: () -> Boolean = { true },
        transport: Transport = Transport(),
        sourceGrantKey: String? = null
    ): MediaHttp.Session = MediaHttp.Session(
        origin, valid, transport::factory, { response ->
            response.request.tag(NetworkAccess::class.java)?.localNetworkOrigin
        }, sourceGrantKey
    ).also { sessions.add(it) }

    @Test fun `same origin playlist key map and segment retain one grant`() {
        val transport = Transport()
        val session = session(transport = transport)
        for (path in listOf("master.m3u8", "media.m3u8", "key.bin", "init.mp4", "seg.ts")) {
            session.newCall(request("$ORIGIN/$path")).execute().use {
                assertEquals(ORIGIN, NetworkPolicy.responseLocalNetworkOrigin(it))
                assertEquals("media", it.body!!.string())
            }
        }
        assertEquals(List(5) { ORIGIN }, transport.origins)
        assertEquals(ORIGIN, session.localNetworkOrigin)
        assertEquals(0L, session.authorizationVersion)
    }

    @Test fun `cross origin request permanently removes session grant and cancels local calls`() {
        val transport = Transport()
        val session = session(transport = transport)
        val pending = session.newCall(request("$ORIGIN/key.bin"))
        val publicCall = session.newCall(request("https://public.test/master.m3u8"))
        publicCall.execute().use { assertEquals("media", it.body!!.string()) }

        assertTrue(pending.isCanceled())
        assertFalse(publicCall.isCanceled())
        assertNull(session.localNetworkOrigin)
        assertEquals(1L, session.authorizationVersion)
        session.newCall(request("$ORIGIN/seg.ts")).execute().close()
        assertEquals(listOf(ORIGIN, null, null), transport.origins)
    }

    @Test fun `redirect callback downgrades before a failed next hop and cannot be reset`() {
        val transport = Transport().apply {
            execute = { call, changed ->
                changed(ORIGIN, "https://public.test")
                assertFalse(call.isCanceled())
                throw IOException("next hop failed")
            }
        }
        val session = session(transport = transport)
        val pending = session.newCall(request("$ORIGIN/init.mp4"))
        assertThrows(IOException::class.java) {
            session.newCall(request("$ORIGIN/master.m3u8")).execute()
        }
        session.restrictLocalNetworkOrigin(ORIGIN)
        assertNull(session.localNetworkOrigin)
        assertEquals(1L, session.authorizationVersion)
        assertTrue(pending.isCanceled())
    }

    @Test fun `public redirect provenance survives and cannot authorize a LAN child`() {
        val transport = Transport().apply {
            execute = { call, changed ->
                changed(ORIGIN, "https://public.test")
                response(call, null, "https://public.test/final.m3u8")
            }
        }
        val session = session(transport = transport)
        val local = session.newCall(request("$ORIGIN/seg.ts"))
        val crossing = session.newCall(request("$ORIGIN/master.m3u8"))
        crossing.execute().use {
            assertEquals("https://public.test/final.m3u8", it.request.url.toString())
            assertEquals("media", it.body!!.string())
            assertNull(NetworkPolicy.responseLocalNetworkOrigin(it))
            assertFalse(crossing.isCanceled())
        }
        assertTrue(local.isCanceled())
        assertNull(session.localNetworkOrigin)
    }

    @Test fun `response provenance loss also downgrades without a redirect callback`() {
        val transport = Transport().apply { execute = { call, _ -> response(call, null) } }
        val session = session(transport = transport)
        session.newCall(request("$ORIGIN/master.m3u8")).execute().close()
        assertNull(session.localNetworkOrigin)
        assertEquals(1L, session.authorizationVersion)
    }

    @Test fun `canonical origin registry revokes active local streams but preserves public sessions`() {
        val localTransport = Transport()
        val local = session(transport = localTransport)
        val other = session("http://other.test:8080")
        val public = session(null)
        val localCall = local.newCall(request("$ORIGIN/live.ts"))
        val otherCall = other.newCall(request("http://other.test:8080/live.ts"))
        val publicCall = public.newCall(request("https://public.test/live.ts"))
        var notifications = 0
        local.addRevocationListener { notifications++ }
        localCall.execute().use { response ->
            MediaHttp.revokeOrigin("HTTP://SOURCE.test:80/path")
            assertTrue(localCall.isCanceled())
            assertThrows(IOException::class.java) { response.body!!.string() }
        }
        MediaHttp.revokeOrigin(ORIGIN)
        assertEquals(1, notifications)
        assertNull(local.localNetworkOrigin)
        assertFalse(otherCall.isCanceled())
        assertFalse(publicCall.isCanceled())
        assertEquals("http://other.test:8080", other.localNetworkOrigin)
    }

    @Test fun `source revocation closes only matching sessions sharing an origin`() {
        val first = session(sourceGrantKey = "vod:first")
        val anotherFirst = session(sourceGrantKey = "vod:first")
        val second = session(sourceGrantKey = "vod:second")
        val live = session(sourceGrantKey = "live:first")
        val unkeyed = session()
        val firstCall = first.newCall(request("$ORIGIN/live.ts"))
        val anotherFirstCall = anotherFirst.newCall(request("$ORIGIN/live.ts"))
        val secondCall = second.newCall(request("$ORIGIN/live.ts"))
        val liveCall = live.newCall(request("$ORIGIN/live.ts"))
        val unkeyedCall = unkeyed.newCall(request("$ORIGIN/live.ts"))
        var notifications = 0
        first.addRevocationListener { notifications++ }
        firstCall.execute().use { response ->
            MediaHttp.revokeSource("vod:first")
            assertTrue(first.isClosed)
            assertTrue(anotherFirst.isClosed)
            assertTrue(firstCall.isCanceled())
            assertTrue(anotherFirstCall.isCanceled())
            assertThrows(IOException::class.java) { response.body!!.string() }
        }
        MediaHttp.revokeSource("vod:first")
        assertEquals(1, notifications)
        assertFalse(second.isClosed)
        assertFalse(live.isClosed)
        assertFalse(unkeyed.isClosed)
        assertFalse(secondCall.isCanceled())
        assertFalse(liveCall.isCanceled())
        assertFalse(unkeyedCall.isCanceled())
        assertEquals(ORIGIN, second.localNetworkOrigin)
        assertEquals(ORIGIN, live.localNetworkOrigin)
        assertThrows(IOException::class.java) { first.newCall(request("$ORIGIN/new.ts")) }
    }

    @Test fun `source registry retains downgraded and public sessions until close`() {
        val downgraded = session(sourceGrantKey = "live:channel")
        downgraded.restrictTo("https://public.test/master.m3u8")
        val directPublic = session(null, sourceGrantKey = "live:channel")
        val otherPublic = session(null, sourceGrantKey = "live:other")
        val downgradedCall = downgraded.newCall(request("https://public.test/live.ts"))
        val directCall = directPublic.newCall(request("https://public.test/live.ts"))
        val otherCall = otherPublic.newCall(request("https://public.test/live.ts"))
        var notifications = 0
        downgraded.addRevocationListener { notifications++ }
        directPublic.addRevocationListener { notifications++ }
        MediaHttp.revokeOrigin(ORIGIN)
        assertFalse(downgraded.isClosed)
        assertFalse(directPublic.isClosed)
        MediaHttp.revokeSource("live:channel")
        assertTrue(downgraded.isClosed)
        assertTrue(directPublic.isClosed)
        assertTrue(downgradedCall.isCanceled())
        assertTrue(directCall.isCanceled())
        assertFalse(otherPublic.isClosed)
        assertFalse(otherCall.isCanceled())
        assertEquals(2, notifications)
    }

    @Test fun `source revocation ignores blank missing and already closed keys`() {
        val active = session(sourceGrantKey = "vod:active")
        val closed = session(sourceGrantKey = "vod:closed")
        var notifications = 0
        closed.addRevocationListener { notifications++ }
        closed.close()
        MediaHttp.revokeSource("")
        MediaHttp.revokeSource("   ")
        MediaHttp.revokeSource("vod:missing")
        MediaHttp.revokeSource("vod:closed")
        assertFalse(active.isClosed)
        assertEquals(0, notifications)
    }

    @Test fun `closed session unregisters and cancels streams and new requests`() {
        val session = session()
        val call = session.newCall(request("$ORIGIN/live.ts"))
        var notifications = 0
        session.addRevocationListener { notifications++ }
        session.close()
        MediaHttp.revokeOrigin(ORIGIN)
        assertTrue(call.isCanceled())
        assertTrue(session.isClosed)
        assertEquals(0, notifications)
        assertThrows(IOException::class.java) { session.newCall(request("$ORIGIN/new.ts")) }
    }

    @Test fun `saved consent removal cancels an already opened body and cannot regrant`() {
        var allowed = true
        val session = session(valid = { allowed })
        val call = session.newCall(request("$ORIGIN/live.ts"))
        call.execute().use { response ->
            allowed = false
            assertThrows(IOException::class.java) { response.body!!.string() }
        }
        allowed = true
        assertTrue(call.isCanceled())
        assertNull(session.localNetworkOrigin)
        assertEquals(1L, session.authorizationVersion)
    }

    @Test fun `queued asynchronous call rechecks saved consent before dispatch`() {
        var allowed = true
        val session = session(valid = { allowed })
        val call = session.newCall(request("$ORIGIN/live.ts"))
        allowed = false
        var failed = false
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { failed = true }
            override fun onResponse(call: Call, response: Response) {
                response.close()
                fail("Revoked call must not dispatch")
            }
        })
        assertTrue(failed)
        assertTrue(call.isCanceled())
        assertFalse(call.isExecuted())
        assertNull(session.localNetworkOrigin)
    }

    @Test fun `intent origin requires matching enabled currently saved source consent`() {
        val source = SourceConfig("vod", "Source", "$ORIGIN/api", allowLocalNetwork = true)
        val live = LiveSourceConfig("live", "Live", "$ORIGIN/list.m3u", allowLocalNetwork = true)
        fun authorized(
            claimed: String? = ORIGIN,
            id: String? = "vod",
            liveId: String? = null,
            sources: List<SourceConfig> = listOf(source),
            liveSources: List<LiveSourceConfig> = listOf(live),
            revision: Long? = 0L
        ) = MediaHttp.authorizedLocalNetworkOrigin(claimed, id, liveId, sources, liveSources, revision)

        assertEquals(ORIGIN, authorized("HTTP://SOURCE.test:80/path"))
        assertEquals(ORIGIN, authorized(id = null, liveId = "live"))
        assertNull(authorized(null))
        assertNull(authorized("http://source.test:8080"))
        assertNull(authorized(id = "renderer-invented"))
        assertNull(authorized(sources = listOf(source.copy(enabled = false))))
        assertNull(authorized(sources = listOf(source.copy(allowLocalNetwork = false))))
        assertNull(authorized(sources = emptyList()))
        assertNull(authorized(liveId = "unknown")) // Cannot fall back to the VOD source identity.
        assertNull(authorized(liveId = "live")) // Ambiguous identities cannot carry provenance.
        assertNull(authorized(id = null, liveId = "live", liveSources = listOf(live.copy(enabled = false))))
        assertNull(authorized(id = null, liveId = "live", liveSources = listOf(live.copy(allowLocalNetwork = false))))
        assertNull(authorized(revision = null))
        assertNull(authorized(revision = -1L))
        assertNull(authorized(revision = 1L))
        assertNull(authorized(sources = listOf(source.copy(authorizationRevision = 1L))))
        assertNull(authorized(id = null, liveId = "live", liveSources = listOf(live.copy(authorizationRevision = 1L))))
    }

    private class Transport {
        val origins = mutableListOf<String?>()
        var execute: (MemoryCall, (String, String) -> Unit) -> Response = { call, _ ->
            response(call, call.origin)
        }
        fun factory(origin: String?, changed: (String, String) -> Unit): Call.Factory = Call.Factory { request ->
            origins.add(origin)
            MemoryCall(request, origin) { call -> execute(call, changed) }
        }
    }

    private class MemoryCall(
        private val request: Request,
        val origin: String?,
        private val run: (MemoryCall) -> Response
    ) : Call {
        private var cancelled = false
        private var executed = false
        private val timeout = Timeout()
        override fun request() = request
        override fun execute(): Response {
            check(!executed)
            executed = true
            if (cancelled) throw IOException("Cancelled")
            return run(this)
        }
        override fun enqueue(callback: Callback) {
            val result = try { execute() } catch (failure: IOException) {
                callback.onFailure(this, failure)
                return
            }
            callback.onResponse(this, result)
        }
        override fun cancel() { cancelled = true }
        override fun isExecuted() = executed
        override fun isCanceled() = cancelled
        override fun timeout() = timeout
        override fun clone(): Call = MemoryCall(request, origin, run)
    }

    companion object {
        private const val ORIGIN = "http://source.test"
        private fun request(url: String) = Request.Builder().url(url).build()
        private fun response(call: MemoryCall, origin: String?, finalUrl: String = call.request().url.toString()) =
            Response.Builder().request(call.request().newBuilder().url(finalUrl)
                .tag(NetworkAccess::class.java, NetworkAccess(origin)).build())
                .protocol(Protocol.HTTP_1_1).code(200).message("OK").body("media".toResponseBody()).build()
    }
}
