package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.net.MediaHttp
import com.libretv.mobile.net.NetworkAccess
import com.libretv.mobile.net.NetworkPolicyException
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

/** In-memory HTTP replies exercise native resolver metadata without Android or network access. */
class PlayResolverPolicyTest {
    @Test fun `same origin HTML retains grant and resolves relative URLs against final response URL`() {
        val transport = Stub("<video src='../hls/index.m3u8'></video>", "$ORIGIN/redirected/pages/watch")
        transport.session().use { session ->
            val info = resolve("$ORIGIN/watch", session)
            assertEquals("$ORIGIN/redirected/hls/index.m3u8", info.url)
            assertEquals("hls", info.kind)
            assertEquals(ORIGIN, info.localNetworkOrigin)
            assertEquals(listOf(ORIGIN), transport.grants)
            assertEquals("Custom-UA", transport.userAgent)
            assertEquals("https://referer.test/", transport.referer)
        }
    }

    @Test fun `public redirect cannot regain grant from an embedded source origin HLS URL`() {
        val transport = Stub("<script>const src='$ORIGIN/private/index.m3u8';</script>",
            "https://public.test/page", responseOrigin = null)
        transport.session().use { session ->
            val info = resolve("$ORIGIN/watch", session)
            assertEquals("$ORIGIN/private/index.m3u8", info.url)
            assertNull(info.localNetworkOrigin)
            assertNull(session.localNetworkOrigin)
            assertEquals(1L, session.authorizationVersion)
        }
    }

    @Test fun `same origin HTML extracting public HLS permanently drops the session grant`() {
        val transport = Stub("<video src='https://cdn.test/a.m3u8'></video>")
        transport.session().use { session ->
            val info = resolve("$ORIGIN/watch", session)
            assertEquals("https://cdn.test/a.m3u8", info.url)
            assertNull(info.localNetworkOrigin)
            val next = resolve("$ORIGIN/next.m3u8", session)
            assertNull(next.localNetworkOrigin)
            assertEquals(1, transport.grants.size)
        }
    }

    @Test fun `sniffed extensionless HLS returns final URL and effective provenance`() {
        val transport = Stub("#EXTM3U\n#EXTINF:5,\nseg.ts\n", "$ORIGIN/hls/token?id=1")
        transport.session().use { session ->
            val info = resolve("$ORIGIN/watch", session)
            assertEquals("$ORIGIN/hls/token?id=1", info.url)
            assertEquals("hls", info.kind)
            assertEquals(ORIGIN, info.localNetworkOrigin)
        }
    }

    @Test fun `direct media avoids an HTML probe while reducing authorization for other origins`() {
        val transport = Stub("unused")
        transport.session().use { session ->
            assertEquals(ORIGIN, resolve("$ORIGIN/v.mp4?token=1", session).localNetworkOrigin)
            assertEquals(ORIGIN, resolve("$ORIGIN/master.m3u8", session).localNetworkOrigin)
            assertNull(resolve("https://public.test/master.m3u8", session).localNetworkOrigin)
            assertNull(resolve("$ORIGIN/return.m3u8", session).localNetworkOrigin)
            assertTrue(transport.grants.isEmpty())
        }
    }

    @Test fun `non HTTP media URLs are rejected before transport`() {
        val transport = Stub("unused")
        transport.session().use { session ->
            for (url in listOf("file:///private/a.m3u8", "content://media/1", "rtsp://camera.test/live")) {
                assertThrows(NetworkPolicyException::class.java) { resolve(url, session) }
            }
            assertTrue(transport.grants.isEmpty())
        }
    }

    @Test fun `policy failure cannot become a granted playable fallback`() {
        val transport = Stub("unused", failure = NetworkPolicyException("blocked"))
        transport.session().use { session ->
            assertThrows(NetworkPolicyException::class.java) { resolve("$ORIGIN/watch", session) }
            assertNull(session.localNetworkOrigin)
        }
    }

    @Test fun `native effective grant is excluded from renderer JSON`() {
        val json = PlayResolver.toJson(ResolvedPlay("$ORIGIN/a.m3u8", null, "UA", "hls", ORIGIN))
        assertEquals("$ORIGIN/a.m3u8", json.getString("url"))
        assertFalse(json.has("localNetworkOrigin"))
        assertFalse(json.has("allowLocalNetwork"))
    }

    private class Stub(
        private val text: String,
        private val finalUrl: String? = null,
        private val responseOrigin: String? = ORIGIN,
        private val failure: java.io.IOException? = null
    ) {
        val grants = mutableListOf<String?>()
        var userAgent: String? = null
        var referer: String? = null
        fun session() = MediaHttp.Session(ORIGIN, factoryForOrigin = { origin, _ ->
            grants.add(origin)
            OkHttpClient.Builder().addInterceptor { chain ->
                failure?.let { throw it }
                userAgent = chain.request().header("User-Agent")
                referer = chain.request().header("Referer")
                val request = chain.request().newBuilder()
                    .apply { finalUrl?.let { url(it) } }
                    .tag(NetworkAccess::class.java, NetworkAccess(responseOrigin)).build()
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200)
                    .message("OK").body(text.toResponseBody()).build()
            }.build()
        })
    }

    companion object {
        private const val ORIGIN = "http://source.test"
        private fun resolve(url: String, session: MediaHttp.Session) = PlayResolver.resolve(
            url, "https://referer.test/", "Custom-UA", AppSettings(), session
        )
    }
}
