package com.libretv.mobile.logic

import com.libretv.mobile.net.MediaHttp
import com.libretv.mobile.net.NetworkAccess
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class HttpSegmentFetcherPolicyTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun `disk streaming shares media policy and does not use the bounded RAM fetch path`() {
        val grants = mutableListOf<String?>()
        MediaHttp.Session(ORIGIN, factoryForOrigin = { origin, _ ->
            grants.add(origin)
            OkHttpClient.Builder().addInterceptor { chain -> response(chain.request(), origin) }.build()
        }).use { network ->
            val cache = VideoSegmentCache(temporary.newFolder(), reserveBytes = 0L, usableSpace = { Long.MAX_VALUE })
            val version = network.authorizationVersion
            val download = cache.begin("owner/resource", { !network.isClosed && network.authorizationVersion == version }, {})
            val fetcher = HttpSegmentFetcher(maxSegmentBytes = 2, publicFactory = Call.Factory {
                throw AssertionError("Disk streaming must use the shared media session")
            })
            fetcher.stream("$ORIGIN/seg.ts", SegmentPrefetcher.Context(null, "UA", network), SegmentPrefetcher.Task(), download)
            assertTrue(download.complete())
            assertEquals(listOf(ORIGIN), grants)
            cache.open("owner/resource", { true })!!.use { reader ->
                val bytes = ByteArray(4)
                assertEquals(3, reader.read(bytes, 0, 4))
                assertArrayEquals(byteArrayOf(1, 2, 3, 0), bytes)
            }
        }
    }

    @Test fun `partial HTTP responses are never published as complete disk resources`() {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            response(chain.request(), null).newBuilder().code(206).header("Content-Range", "bytes 0-2/9").build()
        }.build()
        val cache = VideoSegmentCache(temporary.newFolder(), reserveBytes = 0L, usableSpace = { Long.MAX_VALUE })
        val download = cache.begin("partial", { true }, {})
        val failure = assertThrows(IOException::class.java) {
            HttpSegmentFetcher(publicFactory = client).stream("https://public.test/seg.ts",
                SegmentPrefetcher.Context(null, "UA"), SegmentPrefetcher.Task(), download)
        }
        download.fail(failure)
        assertFalse(cache.contains("partial"))
        assertEquals(0L, cache.stats()["inflightBytes"])
    }

    @Test fun `prefetch uses the shared media session instead of issuing a fresh origin grant`() {
        val grants = mutableListOf<String?>()
        val requests = mutableListOf<okhttp3.Request>()
        MediaHttp.Session(ORIGIN, factoryForOrigin = { origin, _ ->
            grants.add(origin)
            OkHttpClient.Builder().addInterceptor { chain ->
                requests.add(chain.request())
                response(chain.request(), origin)
            }.build()
        }).use { network ->
            val fetcher = HttpSegmentFetcher(publicFactory = Call.Factory {
                throw AssertionError("Shared session must be used for prefetch")
            })
            val context = SegmentPrefetcher.Context("https://referer.test/", "Media-UA", network)
            assertArrayEquals(byteArrayOf(1, 2, 3), fetcher.fetch("$ORIGIN/seg1.ts", context, SegmentPrefetcher.Task()))
            network.restrictTo("https://public.test/master.m3u8")
            assertArrayEquals(byteArrayOf(1, 2, 3), fetcher.fetch("$ORIGIN/seg2.ts", context, SegmentPrefetcher.Task()))
            assertEquals(listOf(ORIGIN, null), grants)
            assertEquals("Media-UA", requests.first().header("User-Agent"))
            assertEquals("https://referer.test/", requests.first().header("Referer"))
            assertNull(network.localNetworkOrigin)
        }
    }

    @Test fun `cancellation interrupts a prefetch call and cannot return completed bytes`() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val actualCall = AtomicReference<Call>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            actualCall.set(chain.call())
            started.countDown()
            release.await(2, TimeUnit.SECONDS)
            response(chain.request(), null)
        }.build()
        val fetcher = HttpSegmentFetcher(publicFactory = client)
        val task = SegmentPrefetcher.Task()
        val result = AtomicReference<ByteArray?>()
        val worker = Thread {
            result.set(fetcher.fetch("https://public.test/seg.ts", SegmentPrefetcher.Context(null, "UA"), task))
        }
        worker.start()
        try {
            assertTrue(started.await(1, TimeUnit.SECONDS))
            task.cancel()
            assertTrue(actualCall.get().isCanceled())
        } finally {
            release.countDown()
            worker.join(2000)
        }
        assertFalse(worker.isAlive)
        assertNull(result.get())
        assertNull(task.cancelAction)
    }

    @Test fun `already cancelled prefetch never creates a network request`() {
        val task = SegmentPrefetcher.Task().apply { cancel() }
        val fetcher = HttpSegmentFetcher(publicFactory = Call.Factory {
            throw AssertionError("Cancelled task must not create a call")
        })
        assertNull(fetcher.fetch("https://public.test/seg.ts", SegmentPrefetcher.Context(null, "UA"), task))
    }

    companion object {
        private const val ORIGIN = "http://source.test"
        private fun response(request: okhttp3.Request, origin: String?) = Response.Builder()
            .request(request.newBuilder().tag(NetworkAccess::class.java, NetworkAccess(origin)).build())
            .protocol(Protocol.HTTP_1_1).code(200).message("OK")
            .body(byteArrayOf(1, 2, 3).toResponseBody()).build()
    }
}
