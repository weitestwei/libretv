package com.libretv.mobile.net

import com.libretv.mobile.logic.SourceHealth
import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.model.SourceHeaders
import com.libretv.mobile.model.VodItem
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.InterruptedIOException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class SearchCoordinatorTest {
    private val engines = mutableListOf<SearchCoordinator>()
    private val callers = Executors.newFixedThreadPool(4)
    private val settings = AppSettings(searchConcurrency = 2)
    private fun source(id: String) = SourceConfig(id, id, "https://$id.example.test/api", createdAt = 1L)
    private fun page(name: String, pg: Int = 1, pages: Int = 1): CmsClient.CmsPage = CmsClient.CmsPage(
        listOf(VodItem.fromJson(JSONObject().put("vod_id", name).put("vod_name", name))), pg, pages, pages, emptyList()
    )
    private fun engine(fetch: (SourceConfig, String, Int, AppSettings, Long) -> CmsClient.CmsPage): SearchCoordinator =
        SearchCoordinator(fetch, health = { _, _ -> }).also { engines.add(it) }
    private fun search(
        engine: SearchCoordinator, keyword: String = "keyword", sources: List<SourceConfig> = listOf(source("a")),
        page: Int = 1, token: SearchCancellation = SearchCancellation(),
        progress: ((JSONArray, Boolean) -> Unit)? = null
    ): JSONArray = engine.search(keyword, sources, settings, page, progress, token)

    @After fun cleanup() {
        engines.forEach { it.close() }
        callers.shutdownNow()
        SourceHealth.clear()
    }

    @Test fun fastSourceIsVisibleWhileSlowSourceIsPending() {
        val release = CountDownLatch(1)
        val partial = CountDownLatch(1)
        val updates = Collections.synchronizedList(mutableListOf<Pair<Int, Boolean>>())
        val engine = engine { source, _, _, _, _ ->
            if (source.id == "slow") release.await()
            page(source.id)
        }
        val future = callers.submit<JSONArray> {
            search(engine, sources = listOf(source("slow"), source("fast")), progress = { raw, done ->
                updates.add(raw.length() to done)
                if (!done && raw.length() == 1) partial.countDown()
            })
        }
        assertTrue(partial.await(2, TimeUnit.SECONDS))
        assertFalse(future.isDone)
        release.countDown()
        val raw = future.get(2, TimeUnit.SECONDS)
        assertEquals(2, raw.length())
        assertEquals(listOf(1 to false, 2 to true), updates.toList())
        val response = CmsClient.searchPageResponse("keyword", 1, raw)
        assertEquals(2, response.getJSONArray("items").length())
        assertFalse(response.getBoolean("hasMore"))
    }

    @Test fun oneDeadlineCancelsAllActiveWorkersAndNeverStartsTailSources() {
        val started = CountDownLatch(2)
        val interrupted = CountDownLatch(2)
        val count = AtomicInteger()
        val engine = engine { source, _, _, _, _ ->
            count.incrementAndGet()
            started.countDown()
            try { CountDownLatch(1).await() } catch (error: InterruptedException) { interrupted.countDown(); throw error }
            page(source.id)
        }
        val token = SearchCancellation(300)
        val before = System.nanoTime()
        val result = callers.submit<JSONArray> {
            search(engine, sources = listOf(source("a"), source("b"), source("tail")), token = token)
        }
        assertTrue(started.await(2, TimeUnit.SECONDS))
        val raw = result.get(2, TimeUnit.SECONDS)
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - before) < 1_500)
        assertEquals(3, raw.length())
        assertEquals(2, count.get())
        assertTrue(interrupted.await(2, TimeUnit.SECONDS))
        assertFalse(token.isCancelled())
        assertEquals(0L, token.remainingMs())
        for (i in 0 until raw.length()) assertTrue(raw.getJSONObject(i).has("error"))
    }

    @Test fun aShorterSubscriberDeadlineReturnsPartialWithoutCancellingTheSharedJob() {
        val release = CountDownLatch(1)
        val partial = CountDownLatch(1)
        val engine = engine { current, _, _, _, _ ->
            if (current.id == "slow") release.await()
            page(current.id)
        }
        val sources = listOf(source("fast"), source("slow"))
        val first = callers.submit<JSONArray> {
            search(engine, sources = sources, progress = { _, done -> if (!done) partial.countDown() })
        }
        assertTrue(partial.await(2, TimeUnit.SECONDS))
        val token = SearchCancellation(80)
        val shorter = search(engine, sources = sources, token = token)
        assertFalse(token.isCancelled())
        assertEquals(2, shorter.length())
        assertFalse(shorter.getJSONObject(0).has("error"))
        assertTrue(shorter.getJSONObject(1).has("error"))
        assertFalse(first.isDone)
        release.countDown()
        assertFalse(first.get(2, TimeUnit.SECONDS).getJSONObject(1).has("error"))
    }

    @Test fun aTokenExpiredBeforeDequeueStartsNoNetworkWork() {
        val count = AtomicInteger()
        val engine = engine { _, _, _, _, _ -> count.incrementAndGet(); page("never") }
        val token = SearchCancellation(0)
        val raw = search(engine, token = token)
        assertEquals(0, count.get())
        assertTrue(raw.getJSONObject(0).getString("error").contains("超时"))
        assertFalse(token.isCancelled())
    }

    @Test fun cancellingOneSubscriberKeepsSharedWorkAliveAndLastCancelInterruptsIt() {
        val release = CountDownLatch(1)
        val partial = CountDownLatch(1)
        val joined = CountDownLatch(1)
        val interrupted = CountDownLatch(1)
        val calls = AtomicInteger()
        val engine = engine { current, _, _, _, _ ->
            calls.incrementAndGet()
            if (current.id == "slow") {
                try { release.await() } catch (error: InterruptedException) { interrupted.countDown(); throw error }
            }
            page(current.id)
        }
        val sources = listOf(source("fast"), source("slow"))
        val a = SearchCancellation()
        val b = SearchCancellation()
        val first = callers.submit<JSONArray> {
            search(engine, sources = sources, token = a, progress = { _, done -> if (!done) partial.countDown() })
        }
        assertTrue(partial.await(2, TimeUnit.SECONDS))
        val second = callers.submit<JSONArray> {
            search(engine, sources = sources, token = b, progress = { _, done -> if (!done) joined.countDown() })
        }
        assertTrue(joined.await(2, TimeUnit.SECONDS))
        a.cancel()
        assertCancelled(first)
        assertEquals(1L, interrupted.count)
        assertFalse(second.isDone)
        b.cancel()
        assertCancelled(second)
        assertTrue(interrupted.await(2, TimeUnit.SECONDS))
        assertEquals(2, calls.get())
        release.countDown()
        val fresh = search(engine, sources = sources)
        assertEquals(2, fresh.length())
        assertEquals(4, calls.get())
    }

    @Test fun successfulCacheIsShortLivedBoundedAndCopied() {
        var now = 1L
        val calls = AtomicInteger()
        val engine = SearchCoordinator({ _, keyword, _, _, _ -> calls.incrementAndGet(); page(keyword) },
            health = { _, _ -> }, cacheTime = { now }).also { engines.add(it) }
        val first = search(engine)
        first.getJSONObject(0).getJSONArray("items").put(JSONObject().put("vod_id", "injected"))
        val cached = search(engine)
        assertEquals(1, calls.get())
        assertEquals(1, cached.getJSONObject(0).getJSONArray("items").length())
        assertTrue(CmsClient.searchPageResponse("keyword", 1, cached).getBoolean("cached"))
        now += 30_000_000_000L
        search(engine)
        assertEquals(2, calls.get())
        repeat(41) { search(engine, "query-$it") }
        search(engine, "query-40")
        assertEquals(43, calls.get())
        search(engine, "query-0")
        assertEquals(44, calls.get())
    }

    @Test fun sourceIdentityDefaultUaAndPermissionsPartitionCache() {
        val calls = AtomicInteger()
        val engine = engine { _, _, _, _, _ -> calls.incrementAndGet(); page("item") }
        val original = source("a")
        val changes = listOf(
            original, original.copy(api = "https://new.example.test/api"),
            original.copy(allowLocalNetwork = true), original.copy(authorizationRevision = 1L),
            original.copy(headers = SourceHeaders(referer = "https://referer.example.test")),
            original.copy(routeLogic = "https://route.example.test"), original.copy(name = "renamed")
        )
        changes.forEach { search(engine, sources = listOf(it)) }
        engine.search("keyword", listOf(original), settings.copy(defaultUserAgent = "changed"), 1, null, SearchCancellation())
        assertEquals(8, calls.get())
    }

    @Test fun metadataStopsExhaustedSourcesAndUnknownRepeatedPagesStop() {
        val calls = AtomicInteger()
        val engine = engine { current, keyword, pg, _, _ ->
            calls.incrementAndGet()
            if (keyword == "repeat") page("same", pg, 0)
            else page("${current.id}-$pg", pg, if (current.id == "short") 1 else 2)
        }
        val sources = listOf(source("short"), source("long"))
        val first = search(engine, sources = sources)
        assertTrue(CmsClient.searchPageResponse("keyword", 1, first).getBoolean("hasMore"))
        val second = search(engine, sources = sources, page = 2)
        assertFalse(CmsClient.searchPageResponse("keyword", 2, second).getBoolean("hasMore"))
        assertEquals(3, calls.get())
        assertTrue(search(engine, "repeat").getJSONObject(0).getBoolean("hasMore"))
        val repeated = search(engine, "repeat", page = 2)
        assertEquals(0, repeated.getJSONObject(0).getJSONArray("items").length())
        assertFalse(repeated.getJSONObject(0).getBoolean("hasMore"))
        search(engine, "repeat", page = 3)
        assertEquals(5, calls.get())
    }

    @Test fun concurrentSnapshotsAreOrderedCompleteAndSafeFromConsumerMutation() {
        val count = AtomicInteger()
        val completed = mutableListOf<Int>()
        val engine = engine { current, _, _, _, _ -> page(current.id) }
        val sources = (1..40).map { source("source-$it") }
        val raw = engine.search("all", sources, settings.copy(searchConcurrency = 16), 1, { snapshot, _ ->
            completed.add(snapshot.length())
            count.incrementAndGet()
            snapshot.getJSONObject(0).put("sourceName", "modified")
        }, SearchCancellation())
        assertEquals(40, raw.length())
        assertEquals((1..40).toList(), completed)
        assertEquals(40, count.get())
        assertEquals("source-1", raw.getJSONObject(0).getString("sourceName"))
    }

    @Test fun cancelledOrClearedJobsCannotChangeHealthOrRefillCache() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val health = AtomicInteger()
        val calls = AtomicInteger()
        val engine = SearchCoordinator({ _, _, _, _, _ ->
            if (calls.incrementAndGet() == 1) { started.countDown(); release.await() }
            page("fresh")
        }, health = { _, _ -> health.incrementAndGet() }).also { engines.add(it) }
        val pending = callers.submit<JSONArray> { search(engine) }
        assertTrue(started.await(2, TimeUnit.SECONDS))
        engine.clear()
        assertCancelled(pending)
        release.countDown()
        search(engine)
        assertEquals(1, health.get())
        assertEquals(2, calls.get())
        assertTrue(search(engine).getJSONObject(0).getBoolean("cached"))
    }

    private fun assertCancelled(future: java.util.concurrent.Future<JSONArray>) {
        try {
            future.get(2, TimeUnit.SECONDS)
            fail("Expected search cancellation")
        } catch (error: ExecutionException) {
            assertTrue(error.cause is InterruptedIOException)
        }
    }
}
