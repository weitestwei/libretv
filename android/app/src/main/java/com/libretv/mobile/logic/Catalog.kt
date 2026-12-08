package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.model.VodItem
import com.libretv.mobile.net.CmsClient
import com.libretv.mobile.net.DyxiaApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/**
 * 内容目录 —— 与桌面端 src/main/catalog.ts 等价。
 * 分类浏览优先使用苹果CMS 的 t 参数；源不支持时退化为热词搜索，保证首页不空。
 */
object Catalog {

    data class Category(val id: String, val label: String, val keyword: String, val hints: List<String>)

    val CATEGORIES = listOf(
        Category("latest", "最新更新", "2025", emptyList()),
        Category("movie", "电影", "电影", listOf("电影")),
        Category(
            "tv", "电视剧", "电视剧",
            listOf("电视剧", "连续剧", "国产剧", "港剧", "台剧", "日剧", "韩剧", "美剧", "海外剧", "欧美剧", "短剧")
        ),
        Category("variety", "综艺", "综艺", listOf("综艺", "真人秀", "选秀", "脱口秀")),
        Category("anime", "动漫", "动漫", listOf("动漫", "动画", "番剧")),
        Category("doc", "纪录片", "纪录片", listOf("纪录片", "记录片", "纪实"))
    )

    private val categoryMap = CATEGORIES.associateBy { it.id }

    private const val BROWSE_TTL = 10 * 60 * 1000L
    private const val HOME_TTL = 10 * 60 * 1000L
    private const val CLASS_TTL = 30 * 60 * 1000L
    private const val EMPTY_CLASS_TTL = 5 * 60 * 1000L
    private const val DETAIL_TTL = 10 * 60 * 1000L

    private data class CacheEntry(val expires: Long, val value: JSONObject)
    private data class ClassEntry(val expires: Long, val value: List<CmsClient.CmsClass>)

    private val cache = ConcurrentHashMap<String, CacheEntry>()
    private val classCache = ConcurrentHashMap<String, ClassEntry>()
    private val homeInflight = ConcurrentHashMap<String, CompletableFuture<JSONObject>>()
    private val classInflight = ConcurrentHashMap<String, CompletableFuture<List<CmsClient.CmsClass>>>()
    /** 详情在途请求：同一 (源, vodId) 并发只回源一次 */
    private val detailInflight = ConcurrentHashMap<String, CompletableFuture<JSONObject>>()
    @Volatile private var hits = 0
    @Volatile private var misses = 0

    fun cacheStats(): JSONObject {
        var bytes = 0
        for (entry in cache.values) bytes += entry.value.toString().length
        return JSONObject().apply {
            put("entries", cache.size + classCache.size)
            put("bytes", bytes)
            put("hits", hits)
            put("misses", misses)
        }
    }

    fun clearCache() {
        CmsClient.clearSearchCache()
        cache.clear()
        classCache.clear()
        detailInflight.clear()
        SourceHealth.clear()
        hits = 0
        misses = 0
    }

    /** 分类名匹配源站 type_id；电影需排除动漫/纪录/综艺等干扰项 */
    fun matchTypeId(classes: List<CmsClient.CmsClass>, categoryId: String): String? {
        val meta = categoryMap[categoryId] ?: return null
        if (categoryId == "latest") return null
        for (cls in classes) {
            val name = cls.name.trim()
            if (name.isEmpty()) continue
            if (categoryId == "movie") {
                val isMovie = name.contains("电影") ||
                    (name.endsWith("片") &&
                        !Regex("动漫|动画|纪录|记录|综艺|专题|预告|解说|剧|片花|短视频").containsMatchIn(name))
                if (isMovie) return cls.id
            } else if (meta.hints.any { name.contains(it) }) {
                return cls.id
            }
        }
        return null
    }

    fun browse(
        categoryId: String,
        page: Int,
        year: String,
        sort: String,
        sources: List<SourceConfig>,
        settings: AppSettings,
        gate: Semaphore? = null,
        force: Boolean = false
    ): JSONObject {
        val cat = if (categoryMap.containsKey(categoryId)) categoryId else "latest"
        val safePage = page.coerceAtLeast(1)
        if (sources.isEmpty()) {
            return JSONObject().apply {
                put("items", JSONArray())
                put("page", safePage)
                put("pageCount", 0)
                put("total", 0)
                put("stats", JSONArray())
                put("cached", false)
            }
        }
        val ids = sources.map { it.id }.sorted().joinToString(",")
        val key = "browse:$cat:$safePage:$year:$sort:$ids"
        if (!force) {
            cache[key]?.let {
                if (it.expires > System.currentTimeMillis()) {
                    hits++
                    return it.value.apply { put("cached", true) }
                }
                cache.remove(key)
            }
        }
        misses++

        val entries = mapLimit(
            sources,
            settings.searchConcurrency,
            // 单源已有 6 秒预算，这里再兜一层（多给 0.5 秒让 worker 记录错误并更新源健康）
            minOf(settings.requestTimeoutMs.toLong() + 500, 6_500L)
        ) { source ->
            browseOne(source, cat, safePage, year, sort, settings, null, force)
        }

        // 失败一次进入 5 分钟冷却，成功一次立即恢复
        for (entry in entries) {
            val id = entry.optString("sourceId")
            if (id.isNotEmpty()) {
                if (entry.has("error")) SourceHealth.markDown(id) else SourceHealth.markUp(id)
            }
        }

        val raw = JSONArray()
        val stats = JSONArray()
        var pageCount = 0
        var total = 0
        for (entry in entries) {
            raw.put(entry)
            stats.put(JSONObject().apply {
                put("sourceId", entry.optString("sourceId"))
                put("sourceName", entry.optString("sourceName"))
                put("count", entry.optJSONArray("items")?.length() ?: 0)
                put("tookMs", entry.optLong("tookMs"))
                put("ok", !entry.has("error"))
                entry.optString("error").takeIf { it.isNotBlank() }?.let { put("error", it) }
            })
            pageCount = maxOf(pageCount, entry.optInt("pageCount"))
            total = maxOf(total, entry.optInt("total"))
        }

        val response = JSONObject().apply {
            put("items", Aggregator.aggregateResults(raw))
            put("page", safePage)
            put("pageCount", pageCount)
            put("total", total)
            put("stats", stats)
            put("cached", false)
        }
        // 首页第一页的空结果通常是网络抖动/源站临时失败，不缓存；翻页到底的空页仍缓存
        val itemCount = response.optJSONArray("items")?.length() ?: 0
        if (itemCount > 0 || safePage > 1) {
            cache[key] = CacheEntry(System.currentTimeMillis() + BROWSE_TTL, response)
            if (cache.size > 60) cache.keys.firstOrNull()?.let { cache.remove(it) }
        }
        return response
    }

    private fun browseOne(
        source: SourceConfig,
        categoryId: String,
        page: Int,
        year: String,
        sort: String,
        settings: AppSettings,
        gate: Semaphore? = null,
        force: Boolean = false
    ): JSONObject {
        val started = System.currentTimeMillis()
        val deadline = started + SourceHealth.budget(source.id, settings.requestTimeoutMs, force)
        if (source.isDyxiaSource()) {
            return browseDyxia(source, categoryId, page, settings, started, deadline)
        }
        val meta = categoryMap[categoryId]!!
        val order = when (sort) {
            "hot" -> "vod_hits"
            "score" -> "vod_score"
            else -> "vod_time"
        }
        var result: CmsClient.CmsPage? = null
        var error: String? = null

        // 首页三分类并行时共用同一个 gate，保证总网络并发不超过 searchConcurrency
        var acquired = false
        if (gate != null) {
            try {
                gate.acquire()
                acquired = true
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
        try {
            try {
                if (categoryId != "latest") {
                    val typeId = matchTypeId(loadClasses(source, settings, deadline), categoryId)
                    if (typeId != null) {
                        result = CmsClient.browse(source, typeId, year, order, page, settings, deadline)
                    }
                } else {
                    result = CmsClient.browse(source, null, year, order, page, settings, deadline)
                }
            } catch (e: Exception) {
                error = e.message ?: "未知错误"
            }

            if (result == null || result.items.isEmpty()) {
                try {
                    result = CmsClient.CmsPage(
                        items = CmsClient.search(source, meta.keyword, settings, page, deadline),
                        page = page,
                        pageCount = 0,
                        total = 0,
                        classes = result?.classes ?: emptyList()
                    )
                    error = null
                } catch (e: Exception) {
                    if (error == null) error = e.message ?: "未知错误"
                    if (result == null) result = CmsClient.CmsPage(emptyList(), page, 0, 0, emptyList())
                }
            }
        } finally {
            if (acquired) gate?.release()
        }

        return JSONObject().apply {
            put("sourceId", source.id)
            put("sourceName", source.name)
            put("api", source.api)
            put("items", JSONArray().apply { result.items.forEach { put(it.toJson()) } })
            put("tookMs", System.currentTimeMillis() - started)
            error?.let { put("error", it) }
            put("page", result.page)
            put("pageCount", result.pageCount)
            put("total", result.total)
        }
    }

    /** 电影侠没有 CMS 分类接口：最新页直接取首页内容，其他分类留空而不发 CMS 请求。 */
    private fun browseDyxia(
        source: SourceConfig,
        categoryId: String,
        page: Int,
        settings: AppSettings,
        started: Long,
        deadline: Long
    ): JSONObject {
        var items: List<VodItem> = emptyList()
        var error: String? = null
        if (categoryId == "latest") {
            try {
                val remaining = deadline - System.currentTimeMillis()
                val timeout = remaining.coerceIn(1L, settings.requestTimeoutMs.toLong()).toInt()
                items = DyxiaApi.home(source, timeout).items
            } catch (e: Exception) {
                error = e.message ?: "未知错误"
            }
        }
        return JSONObject().apply {
            put("sourceId", source.id)
            put("sourceName", source.name)
            put("api", source.routeLogic ?: "")
            put("items", JSONArray().apply { items.forEach { put(it.toJson()) } })
            put("tookMs", System.currentTimeMillis() - started)
            error?.let { put("error", it) }
            put("page", page)
            put("pageCount", 0)
            put("total", items.size)
        }
    }

    fun searchPage(
        keyword: String,
        page: Int,
        sources: List<SourceConfig>,
        settings: AppSettings
    ): JSONObject {
        val safePage = page.coerceAtLeast(1)
        val raw = CmsClient.aggregateSearch(keyword, sources, settings, safePage)
        val stats = JSONArray()
        var total = 0
        var pageCount = 0
        for (i in 0 until raw.length()) {
            val r = raw.optJSONObject(i) ?: continue
            val count = r.optJSONArray("items")?.length() ?: 0
            total += r.optInt("total", count)
            pageCount = maxOf(pageCount, r.optInt("pageCount", 0))
            stats.put(JSONObject().apply {
                put("sourceId", r.optString("sourceId"))
                put("sourceName", r.optString("sourceName"))
                put("count", count)
                put("tookMs", r.optLong("tookMs"))
                put("ok", !r.has("error"))
                r.optString("error").takeIf { it.isNotBlank() }?.let { put("error", it) }
            })
        }
        return JSONObject().apply {
            put("keyword", keyword)
            put("items", Aggregator.aggregateResults(raw))
            put("page", safePage)
            put("pageCount", pageCount)
            put("total", total)
            put("stats", stats)
            put("cached", false)
        }
    }

    fun home(sources: List<SourceConfig>, settings: AppSettings, force: Boolean = false): JSONObject {
        val ids = sources.map { it.id }.sorted().joinToString(",")
        val key = "home:$ids"
        if (!force) {
            cache[key]?.let {
                if (it.expires > System.currentTimeMillis()) {
                    hits++
                    return it.value.apply { put("cached", true) }
                }
                cache.remove(key)
            }
        }

        // 启动预热和渲染层首次请求合并：只回源一次
        val mine = CompletableFuture<JSONObject>()
        val existing = homeInflight.putIfAbsent(key, mine)
        if (existing != null) {
            return try {
                existing.get(minOf(settings.requestTimeoutMs.toLong() + 2000, 8_000L), TimeUnit.MILLISECONDS)
            } catch (_: Exception) {
                JSONObject().apply {
                    put("rows", JSONArray())
                    put("updatedAt", System.currentTimeMillis())
                    put("cached", false)
                    put("error", "首页加载超时")
                }
            }
        }

        try {
            misses++
            val cmsSources = sources.filter { !it.isDyxiaSource() }
            val dyxiaSources = sources.filter { it.isDyxiaSource() }
            // 三个 CMS 分类各自限制并发即可；共享一个 gate 会退化成 3 波串行
            val parts = runBlocking {
                val a = async(Dispatchers.IO) { browse("latest", 1, "", "new", cmsSources, settings, null, force) }
                val b = async(Dispatchers.IO) { browse("movie", 1, "", "hot", cmsSources, settings, null, force) }
                val c = async(Dispatchers.IO) { browse("tv", 1, "", "hot", cmsSources, settings, null, force) }
                val d = async(Dispatchers.IO) { dyxiaHomeRows(dyxiaSources, settings) }
                HomeParts(a.await(), b.await(), c.await(), d.await())
            }
            val latest = parts.latest
            val movies = parts.movies
            val tv = parts.tv
            val dyxiaRows = parts.dyxia

            val rows = JSONArray().apply {
                put(row("latest", "最新更新", "各源刚刚上架", compactItems(latest.optJSONArray("items"), 18)))
                put(row("movie", "热门电影", "按播放热度", compactItems(movies.optJSONArray("items"), 18)))
                put(row("tv", "热播剧集", "追剧不落队", compactItems(tv.optJSONArray("items"), 18)))
                dyxiaRows.forEach { put(it) }
            }
            val response = JSONObject().apply {
                put("rows", rows)
                put("updatedAt", System.currentTimeMillis())
                put("cached", false)
            }
            // 全空通常是网络/源站临时问题，不写入内存缓存，下次刷新会重新回源
            val hasItems = listOf(latest, movies, tv).any { (it.optJSONArray("items")?.length() ?: 0) > 0 } ||
                dyxiaRows.any { (it.optJSONArray("items")?.length() ?: 0) > 0 }
            if (hasItems) cache[key] = CacheEntry(System.currentTimeMillis() + HOME_TTL, response)
            mine.complete(response)
            return response
        } catch (e: Exception) {
            mine.completeExceptionally(e)
            throw e
        } finally {
            homeInflight.remove(key, mine)
        }
    }

    private data class HomeParts(
        val latest: JSONObject,
        val movies: JSONObject,
        val tv: JSONObject,
        val dyxia: List<JSONObject>
    )

    /** 电影侠首页块各自一行；单源失败不影响 CMS 行和其他发现源。 */
    private fun dyxiaHomeRows(sources: List<SourceConfig>, settings: AppSettings): List<JSONObject> {
        if (sources.isEmpty()) return emptyList()
        val rows = mutableListOf<JSONObject>()
        for (source in sources) {
            try {
                val home = DyxiaApi.home(source, minOf(settings.requestTimeoutMs, 6_000))
                for (dyxiaRow in home.rows) {
                    val cards = JSONArray()
                    dyxiaRow.items.take(18).forEach { cards.put(dyxiaAggregated(source, it)) }
                    rows.add(row(dyxiaRow.key, "${source.name} · ${dyxiaRow.title}", "", compactItems(cards, 18)))
                }
            } catch (_: Exception) {
                /* 单条发现源失败不影响其他来源 */
            }
        }
        return rows.take(8)
    }

    private fun dyxiaAggregated(source: SourceConfig, vod: VodItem): JSONObject = JSONObject().apply {
        put("key", "${source.id}:${vod.vodId}")
        put("name", vod.vodName)
        vod.year?.let { put("year", it) }
        vod.pic?.let { put("pic", it) }
        vod.typeName?.let { put("typeName", it) }
        vod.remarks?.let { put("remarks", it) }
        put("sources", JSONArray().put(JSONObject().apply {
            put("sourceId", source.id)
            put("sourceName", source.name)
            put("api", source.routeLogic ?: "")
            put("vod", vod.toJson())
        }))
    }

    private fun row(key: String, title: String, subtitle: String, items: JSONArray): JSONObject =
        JSONObject().apply {
            put("key", key)
            put("title", title)
            put("subtitle", subtitle)
            put("items", items)
        }

    /**
     * 首页卡片只需要展示字段；裁掉每源的完整 vod 对象（vod_play_url 通常很大），
     * 避免首页响应和持久化快照达到 MB 级。
     */
    private fun compactItems(arr: JSONArray?, count: Int): JSONArray {
        val out = JSONArray()
        if (arr == null) return out
        for (i in 0 until minOf(arr.length(), count)) {
            val item = arr.optJSONObject(i) ?: continue
            val sources = item.optJSONArray("sources")
            val compactSources = JSONArray()
            if (sources != null) {
                for (j in 0 until sources.length()) {
                    val source = sources.optJSONObject(j) ?: continue
                    val vod = source.optJSONObject("vod") ?: JSONObject()
                    val compactVod = JSONObject().apply {
                        put("vod_id", vod.opt("vod_id") ?: "")
                        put("vod_name", vod.optString("vod_name"))
                        vod.optString("vod_pic").takeIf { it.isNotBlank() }?.let { put("vod_pic", it) }
                        vod.optString("vod_remarks").takeIf { it.isNotBlank() }?.let { put("vod_remarks", it) }
                        vod.optString("vod_year").takeIf { it.isNotBlank() }?.let { put("vod_year", it) }
                        vod.optString("type_name").takeIf { it.isNotBlank() }?.let { put("type_name", it) }
                        if (j == 0) {
                            vod.optString("vod_content").trim().takeIf { it.isNotEmpty() }
                                ?.let { put("vod_content", it.take(240)) }
                        }
                    }
                    compactSources.put(JSONObject().apply {
                        put("sourceId", source.optString("sourceId"))
                        put("sourceName", source.optString("sourceName"))
                        put("api", source.optString("api"))
                        put("vod", compactVod)
                    })
                }
            }
            out.put(JSONObject().apply {
                put("key", item.optString("key"))
                put("name", item.optString("name"))
                item.optString("year").takeIf { it.isNotBlank() }?.let { put("year", it) }
                item.optString("pic").takeIf { it.isNotBlank() }?.let { put("pic", it) }
                item.optString("typeName").takeIf { it.isNotBlank() }?.let { put("typeName", it) }
                item.optString("remarks").takeIf { it.isNotBlank() }?.let { put("remarks", it) }
                put("sources", compactSources)
            })
        }
        return out
    }

    private fun loadClasses(
        source: SourceConfig,
        settings: AppSettings,
        deadline: Long = Long.MAX_VALUE
    ): List<CmsClient.CmsClass> {
        val key = "classes:${source.id}:${source.api}"
        classCache[key]?.let {
            if (it.expires > System.currentTimeMillis()) return it.value
            classCache.remove(key)
        }

        // 首页三分类并行时，同一源会同时请求分类列表：只允许一个请求，其余等它的结果
        val mine = CompletableFuture<List<CmsClient.CmsClass>>()
        val existing = classInflight.putIfAbsent(key, mine)
        if (existing != null) {
            val waitMs = maxOf(
                1L,
                minOf(
                    settings.requestTimeoutMs.toLong() + 5000,
                    deadline - System.currentTimeMillis()
                )
            )
            return try {
                existing.get(waitMs, TimeUnit.MILLISECONDS)
            } catch (_: Exception) {
                emptyList()
            }
        }

        return try {
            val classes = CmsClient.classes(source, settings, deadline)
            classCache[key] = ClassEntry(
                System.currentTimeMillis() + if (classes.isNotEmpty()) CLASS_TTL else EMPTY_CLASS_TTL,
                classes
            )
            mine.complete(classes)
            classes
        } catch (e: Exception) {
            classCache[key] = ClassEntry(System.currentTimeMillis() + EMPTY_CLASS_TTL, emptyList())
            mine.complete(emptyList())
            emptyList()
        } finally {
            classInflight.remove(key, mine)
        }
    }

    /**
     * 获取详情：带内存缓存与在途合并。
     * 播放页进入、返回、切换线路往往在几秒内重复请求同一个 ids，
     * 单飞让这些并发共用一次回源，缓存让跨页面读取零等待。
     */
    fun getDetail(source: SourceConfig, vodId: String, settings: AppSettings, fresh: Boolean = false): JSONObject {
        val key = "detail:${source.id}:${source.api}:${source.routeLogic.orEmpty()}:${source.authorizationRevision}:$vodId"
        if (!fresh) cache[key]?.let {
            if (it.expires > System.currentTimeMillis()) {
                hits++
                return it.value
            }
            cache.remove(key)
        }
        misses++

        val mine = CompletableFuture<JSONObject>()
        // A forced playback refresh must not join a request for an older short-lived URL.
        val existing = if (fresh) {
            detailInflight[key] = mine
            null
        } else detailInflight.putIfAbsent(key, mine)
        if (existing != null) {
            return try {
                existing.get(settings.requestTimeoutMs.toLong() + 2000, TimeUnit.MILLISECONDS)
            } catch (e: Exception) {
                throw CmsClient.CmsError("详情加载超时")
            }
        }

        return try {
            val value = if (source.isDyxiaSource()) {
                DyxiaApi.detail(source, vodId, settings.requestTimeoutMs).toJson()
            } else {
                val item = CmsClient.detail(source, vodId, settings, fresh).find { it.vodId == vodId }
                    ?: throw CmsClient.CmsError("影片详情不存在，请返回详情页切换来源")
                item.toJson()
            }
            if (detailInflight[key] === mine) {
                cache[key] = CacheEntry(System.currentTimeMillis() + DETAIL_TTL, value)
                if (cache.size > 80) cache.keys.firstOrNull()?.let { cache.remove(it) }
            }
            mine.complete(value)
            value
        } catch (e: Exception) {
            mine.completeExceptionally(e)
            throw e
        } finally {
            detailInflight.remove(key, mine)
        }
    }

    /** 限制并发的并行映射；超时后返回已完成的结果 */
    private fun <T> mapLimit(
        items: List<SourceConfig>,
        limit: Int,
        timeoutMs: Long,
        worker: (SourceConfig) -> T
    ): List<T> {
        if (items.isEmpty()) return emptyList()
        val results = java.util.Collections.synchronizedList(mutableListOf<T>())
        val queue = ConcurrentLinkedQueue(items)
        val size = limit.coerceIn(1, 20).coerceAtMost(items.size)
        val threads = (0 until size).map {
            Thread {
                while (true) {
                    val source = queue.poll() ?: break
                    results.add(worker(source))
                }
            }
        }
        threads.forEach { it.start() }
        val deadline = System.currentTimeMillis() + timeoutMs
        threads.forEach { it.join(maxOf(1L, deadline - System.currentTimeMillis())) }
        return results.toList()
    }
}
