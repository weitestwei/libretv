package com.libretv.mobile.net

import com.libretv.mobile.logic.Aggregator
import com.libretv.mobile.logic.Vod
import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.model.VodItem
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.io.InterruptedIOException

/**
 * 苹果CMS 客户端 —— 与桌面端 src/main/cms.ts 等价。
 * 搜索：GET {api}?ac=detail&wd=关键词&pg=页码；空结果回退 ac=videolist。
 * 浏览：GET {api}?ac=detail&t=分类&pg=页码&year=年份&order=排序
 * 详情：GET {api}?ac=detail&ids=id
 */
object CmsClient {

    const val UNSUPPORTED_MESSAGE = DyxiaApi.UNSUPPORTED_MESSAGE

    private val searches = SearchCoordinator(fetch = { source, keyword, page, settings, deadline ->
        searchPage(source, keyword, settings, page, deadline)
    })

    open class CmsError(message: String) : Exception(message)

    class CmsTimeoutException(message: String) : CmsError(message)

    data class CmsClass(val id: String, val name: String)

    data class CmsPage(
        val items: List<VodItem>,
        val page: Int,
        val pageCount: Int,
        val total: Int,
        val classes: List<CmsClass>
    )

    fun search(
        source: SourceConfig,
        keyword: String,
        settings: AppSettings,
        page: Int = 1,
        deadline: Long = Long.MAX_VALUE
    ): List<VodItem> = searchPage(source, keyword, settings, page, deadline).items

    /** 搜索保留分页元数据；分类回退仍通过上面的列表接口调用。 */
    fun searchPage(
        source: SourceConfig,
        keyword: String,
        settings: AppSettings,
        page: Int = 1,
        deadline: Long = Long.MAX_VALUE
    ): CmsPage {
        if (Thread.currentThread().isInterrupted) throw InterruptedIOException("搜索已取消")
        if (source.isDyxiaSource()) {
            val result = DyxiaApi.search(source, keyword, page, remainingTimeout(settings, deadline))
            return CmsPage(result.items, result.page, result.pageCount, result.total, result.classes)
        }
        val primary = requestPage(
            source,
            mapOf("ac" to "detail", "wd" to keyword, "pg" to page.toString()),
            settings,
            deadline
        )
        if (primary.items.isNotEmpty()) return primary
        return try {
            if (Thread.currentThread().isInterrupted) throw InterruptedIOException("搜索已取消")
            requestPage(
                source,
                mapOf("ac" to "videolist", "wd" to keyword, "pg" to page.toString()),
                settings,
                deadline
            )
        } catch (e: Exception) {
            if (e is InterruptedIOException || e is CmsTimeoutException || Thread.currentThread().isInterrupted) throw e
            primary
        }
    }

    fun detail(source: SourceConfig, vodId: String, settings: AppSettings, fresh: Boolean = false): List<VodItem> {
        val data = requestJson(source, mapOf("ac" to "detail", "ids" to vodId), settings, fresh = fresh)
        return normalizeItems(data.optJSONArray("list"))
    }

    /** 分类浏览：依次尝试 detail / videolist / list，取第一个有结果的模式 */
    fun browse(
        source: SourceConfig,
        typeId: String?,
        year: String?,
        order: String?,
        page: Int,
        settings: AppSettings,
        deadline: Long = Long.MAX_VALUE
    ): CmsPage {
        val params = mutableMapOf("pg" to page.toString())
        if (!typeId.isNullOrBlank()) params["t"] = typeId
        if (!year.isNullOrBlank()) params["year"] = year
        if (!order.isNullOrBlank()) params["order"] = order

        var best: CmsPage? = null
        var lastError: Exception? = null
        for (mode in listOf("detail", "videolist", "list")) {
            try {
                val result = requestPage(source, params + ("ac" to mode), settings, deadline)
                if (best == null || result.items.size > best!!.items.size) best = result
                if (result.items.isNotEmpty()) break
            } catch (e: Exception) {
                lastError = e
                // 超时说明源站已经卡住，继续试下一种模式只会把单源等待翻倍
                if (e is CmsTimeoutException) break
            }
        }
        return best ?: throw (lastError ?: CmsError("该源暂不支持分类浏览"))
    }

    /** 读取分类列表（部分源只在列表接口返回 class 字段） */
    fun classes(
        source: SourceConfig,
        settings: AppSettings,
        deadline: Long = Long.MAX_VALUE
    ): List<CmsClass> {
        val attempts = listOf(
            mapOf("ac" to "list"),
            mapOf("ac" to "detail", "pg" to "1")
        )
        for (params in attempts) {
            try {
                val page = requestPage(source, params, settings, deadline)
                if (page.classes.isNotEmpty()) return page.classes
            } catch (e: Exception) {
                if (e is CmsTimeoutException) break
            }
        }
        return emptyList()
    }

    private fun requestList(
        source: SourceConfig,
        params: Map<String, String>,
        settings: AppSettings,
        deadline: Long = Long.MAX_VALUE
    ): List<VodItem> {
        val data = requestJson(source, params, settings, deadline)
        return normalizeItems(data.optJSONArray("list"))
    }

    private fun requestPage(
        source: SourceConfig,
        params: Map<String, String>,
        settings: AppSettings,
        deadline: Long = Long.MAX_VALUE
    ): CmsPage {
        val data = requestJson(source, params, settings, deadline)
        return CmsPage(
            items = normalizeItems(data.optJSONArray("list")),
            page = data.optInt("page", params["pg"]?.toIntOrNull() ?: 1).coerceAtLeast(1),
            pageCount = data.optInt("pagecount", 0).coerceAtLeast(0),
            total = data.optInt("total", 0).coerceAtLeast(0),
            classes = parseClasses(data.opt("class"))
        )
    }

    private fun requestJson(
        source: SourceConfig,
        params: Map<String, String>,
        settings: AppSettings,
        deadline: Long = Long.MAX_VALUE,
        fresh: Boolean = false
    ): JSONObject {
        if (source.isDyxiaSource() || !source.isCatalogSource()) throw CmsError(UNSUPPORTED_MESSAGE)
        val base = Vod.baseApi(source.api)
        val query = params.entries.joinToString("&") { (k, v) -> "${encode(k)}=${encode(v)}" }
        val url = if (base.contains("?")) "$base&$query" else "$base?$query"

        val grant = SourceNetworkGrants.forSource(source)
        val headers = Http.headersOf(source.headers, settings.defaultUserAgent) +
            if (fresh) mapOf("Cache-Control" to "no-cache", "Pragma" to "no-cache") else emptyMap()
        val text = if (grant != null) {
            Http.getText(grant, url, headers, remainingTimeout(settings, deadline))
        } else {
            Http.getText(url, headers, remainingTimeout(settings, deadline))
        }
        return try {
            JSONObject(text)
        } catch (e: Exception) {
            throw CmsError("该源返回了非 JSON 数据（可能是 XML 源，暂不支持）")
        }
    }

    /** 本次请求可用的超时：单次超时与源总预算取较小值；预算耗尽直接判超时 */
    private fun remainingTimeout(settings: AppSettings, deadline: Long): Int {
        val base = settings.requestTimeoutMs
        if (deadline == Long.MAX_VALUE) return base
        val remaining = deadline - System.currentTimeMillis()
        if (remaining <= 0) throw CmsTimeoutException("请求超时")
        return minOf(base.toLong(), remaining).coerceAtLeast(1L).toInt()
    }

    private fun normalizeItems(list: JSONArray?): List<VodItem> {
        if (list == null) return emptyList()
        val out = mutableListOf<VodItem>()
        for (i in 0 until list.length()) {
            val o = list.optJSONObject(i) ?: continue
            if (o.has("vod_name") || o.has("vod_id")) out.add(VodItem.fromJson(o))
        }
        return out
    }

    /** class 字段可能是 [{type_id,type_name}] / [{id,name}] / {id:name} */
    fun parseClasses(raw: Any?): List<CmsClass> {
        val out = mutableListOf<CmsClass>()
        fun push(id: Any?, name: Any?) {
            val idStr = when (id) {
                is Number -> id.toLong().toString()
                is String -> id.trim()
                else -> ""
            }
            val nameStr = (name as? String)?.trim().orEmpty()
            if (idStr.isEmpty() || nameStr.isEmpty()) return
            if (out.none { it.name == nameStr }) out.add(CmsClass(idStr, nameStr))
        }
        when (raw) {
            is JSONArray -> {
                for (i in 0 until raw.length()) {
                    val obj = raw.optJSONObject(i) ?: continue
                    val id = if (obj.has("type_id")) obj.opt("type_id") else obj.opt("id")
                    val name = when {
                        obj.has("type_name") -> obj.opt("type_name")
                        obj.has("name") -> obj.opt("name")
                        else -> obj.opt("title")
                    }
                    push(id, name)
                }
            }
            is JSONObject -> {
                val keys = raw.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    push(key, raw.opt(key))
                }
            }
        }
        return out
    }

    private fun encode(s: String): String = URLEncoder.encode(s, "UTF-8")

    /** 并行搜索：共享任务、整体截止和逐源累计进度，取消仅影响自己的订阅。 */
    fun aggregateSearch(
        keyword: String,
        sources: List<SourceConfig>,
        settings: AppSettings,
        page: Int = 1,
        onProgress: ((JSONArray, Boolean) -> Unit)? = null,
        cancellation: SearchCancellation? = null
    ): JSONArray = searches.search(keyword, sources, settings, page, onProgress, cancellation ?: SearchCancellation())

    fun clearSearchCache() = searches.clear()

    /** Bridge 的最终返回和进度共用同一个转换，分页行为在两条路径保持一致。 */
    fun searchPageResponse(keyword: String, page: Int, raw: JSONArray): JSONObject {
        val stats = JSONArray()
        var pageCount = 0
        var total = 0
        var hasMore = false
        var unknownPages = false
        var cached = raw.length() > 0
        for (i in 0 until raw.length()) {
            val result = raw.optJSONObject(i) ?: continue
            val ok = !result.has("error")
            val more = ok && result.optBoolean("hasMore")
            hasMore = hasMore || more
            unknownPages = unknownPages || (more && result.optInt("pageCount") == 0)
            pageCount = maxOf(pageCount, result.optInt("pageCount"))
            total += result.optInt("total")
            cached = cached && result.optBoolean("cached")
            stats.put(JSONObject().apply {
                put("sourceId", result.optString("sourceId")); put("sourceName", result.optString("sourceName"))
                put("count", result.optJSONArray("items")?.length() ?: 0)
                put("tookMs", result.optLong("tookMs")); put("ok", ok)
                if (!ok) put("error", result.optString("error"))
            })
        }
        return JSONObject().apply {
            put("keyword", keyword.trim()); put("page", page.coerceAtLeast(1))
            put("items", Aggregator.aggregateResults(raw)); put("stats", stats)
            put("pageCount", if (unknownPages) 0 else pageCount); put("total", total)
            put("hasMore", hasMore); put("cached", cached)
        }
    }
}
