package com.libretv.mobile.model

import org.json.JSONArray
import org.json.JSONObject

/**
 * 数据模型。存盘结构与桌面端 libretv-data.json 保持同一 schema（字段名一致），
 * 便于两端数据互通与文档互认。
 */

private fun JSONObject.readAuthorizationRevision(): Long = when (val value = opt("authorizationRevision")) {
    is Byte, is Short, is Int, is Long -> (value as Number).toLong().coerceAtLeast(0L)
    else -> 0L
}

private val routeIdPattern = Regex("^[A-Za-z0-9_-]{1,64}$")

enum class SourceProvider(val wireValue: String) { CMS("cms"), DYXIA("dyxia") }

data class DiscoveredRoute(val id: String, val name: String, val logic: String, val cache: String) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name); put("logic", logic); put("cache", cache)
    }
}

data class RouteDiscoveryError(val source: String, val error: String) {
    fun toJson(): JSONObject = JSONObject().apply { put("source", source); put("error", error) }
}

data class RouteDiscoveryResult(
    val routes: List<DiscoveredRoute>,
    val fetchedAt: Long,
    val errors: List<RouteDiscoveryError>
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("routes", JSONArray().apply { routes.forEach { put(it.toJson()) } })
        put("fetchedAt", fetchedAt)
        put("errors", JSONArray().apply { errors.forEach { put(it.toJson()) } })
    }
}

data class SourceHeaders(
    val referer: String? = null,
    val userAgent: String? = null
) {
    fun toJson(): JSONObject = JSONObject().apply {
        referer?.let { put("referer", it) }
        userAgent?.let { put("userAgent", it) }
    }

    companion object {
        fun fromJson(o: JSONObject?): SourceHeaders? {
            if (o == null) return null
            val ref = o.optString("referer", "").ifBlank { null }
            val ua = o.optString("userAgent", "").ifBlank { null }
            if (ref == null && ua == null) return null
            return SourceHeaders(ref, ua)
        }
    }
}

data class SourceConfig(
    val id: String,
    val name: String,
    val api: String,
    val enabled: Boolean = true,
    val headers: SourceHeaders? = null,
    val createdAt: Long = System.currentTimeMillis(),
    /** 手动授权：仅此源 origin 的 RFC1918 / ULA 地址，不含回环或链路本地地址。 */
    val allowLocalNetwork: Boolean = false,
    /** 仅供原生授权撤销使用的版本号，不接受导入内容或前端补丁指定。 */
    val authorizationRevision: Long = 0L,
    /** 旧配置缺失时按 CMS 处理；dyxia 通过已选择线路提供首页、详情和播放。 */
    val provider: String? = null,
    /** 仅允许由本次原生发现结果选择的线路 ID。 */
    val preferredRouteId: String? = null,
    /** 仅 dyxia 使用：已选择线路的 API 基址（必须是公共 HTTPS origin）。 */
    val routeLogic: String? = null,
    /** 仅 dyxia 使用：已选择线路的资源基址（必须是公共 HTTPS origin）。 */
    val routeCache: String? = null,
    /** 仅 dyxia 使用：已选择线路的显示名称。 */
    val routeName: String? = null
) {
    /** CMS 与 dyxia 都参与首页/详情/播放；未知类型不参与。 */
    fun isCatalogSource(): Boolean = provider == null || provider == "cms" || provider == "dyxia"

    fun isDyxiaSource(): Boolean = provider == "dyxia"

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("api", api)
        put("enabled", enabled)
        provider?.let { put("provider", it) }
        preferredRouteId?.let { put("preferredRouteId", it) }
        routeLogic?.let { put("routeLogic", it) }
        routeCache?.let { put("routeCache", it) }
        routeName?.let { put("routeName", it) }
        headers?.let { put("headers", it.toJson()) }
        put("createdAt", createdAt)
        put("allowLocalNetwork", allowLocalNetwork)
        put("authorizationRevision", authorizationRevision)
    }

    companion object {
        fun fromJson(o: JSONObject): SourceConfig {
            val provider = o.optString("provider", "").takeIf { it == "cms" || it == "dyxia" }
            fun optional(key: String): String? =
                if (!o.has(key) || o.isNull(key)) null else o.optString(key, "").ifBlank { null }
            return SourceConfig(
                id = o.optString("id"),
                name = o.optString("name"),
                api = o.optString("api"),
                enabled = o.optBoolean("enabled", true),
                headers = SourceHeaders.fromJson(o.optJSONObject("headers")),
                createdAt = o.optLong("createdAt", 0L),
                allowLocalNetwork = o.opt("allowLocalNetwork") == true,
                authorizationRevision = o.readAuthorizationRevision(),
                provider = provider,
                preferredRouteId = optional("preferredRouteId"),
                routeLogic = optional("routeLogic"),
                routeCache = optional("routeCache"),
                routeName = optional("routeName")
            )
        }

        fun isValidRouteId(value: String): Boolean = routeIdPattern.matches(value)

        /** 已发现线路保存的必须是 HTTPS 公共 origin，不能带路径、凭据或内网地址。 */
        fun isValidRouteOrigin(value: String): Boolean {
            if (!value.startsWith("https://") || value.length > 512 ||
                value.any { it.isWhitespace() || it in "\\%@?#" }) return false
            val authority = value.substring(8)
            if (authority.isEmpty()) return false
            val match = Regex("^([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?$").matchEntire(authority) ?: return false
            val host = match.groupValues[1].lowercase()
            val port = match.groupValues[2].toIntOrNull()
            if (!host.contains('.') || host.length > 253 || host.endsWith(".localhost") ||
                host.endsWith(".local") || host.endsWith(".internal")) return false
            if (host.all { it.isDigit() || it == '.' }) {
                val parts = host.split('.')
                if (parts.size != 4 || parts.any {
                        it.isEmpty() || (it.length > 1 && it[0] == '0') || it.toIntOrNull() !in 0..255
                    }) return false
                val ip = parts.map { it.toInt() }
                if (ip[0] == 0 || ip[0] == 10 || ip[0] == 127 || ip[0] >= 224 ||
                    (ip[0] == 100 && ip[1] in 64..127) || (ip[0] == 169 && ip[1] == 254) ||
                    (ip[0] == 172 && ip[1] in 16..31) ||
                    (ip[0] == 192 && (ip[1] == 0 || ip[1] == 168 || (ip[1] == 88 && ip[2] == 99))) ||
                    (ip[0] == 198 && (ip[1] in 18..19 || (ip[1] == 51 && ip[2] == 100))) ||
                    (ip[0] == 203 && ip[1] == 0 && ip[2] == 113)) return false
            } else if (host.split('.').any { label ->
                    label.isEmpty() || label.length > 63 ||
                        !Regex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$").matches(label)
                }) return false
            if (match.groupValues[2].isNotEmpty() && port !in 1..65535) return false
            return true
        }

        fun isValidRouteName(value: String): Boolean =
            value.length <= 120 && value.none { it == '\r' || it == '\n' || it == '\u0000' }
    }
}

/** 苹果CMS 影片对象：字段随源站不同，保留原始 JSON 以透传给前端 */
data class VodItem(
    val vodId: String,
    val vodName: String,
    val pic: String?,
    val remarks: String?,
    val year: String?,
    val typeName: String?,
    val playFrom: String?,
    val playUrl: String?,
    /** 原始对象（原样回传给 WebView，前端用原始字段名读取） */
    val raw: JSONObject
) {
    fun toJson(): JSONObject = raw

    companion object {
        fun fromJson(o: JSONObject): VodItem {
            val idVal = o.opt("vod_id")
            return VodItem(
                vodId = when (idVal) {
                    is Number -> idVal.toLong().toString()
                    else -> o.optString("vod_id")
                },
                vodName = o.optString("vod_name"),
                pic = o.optString("vod_pic", "").ifBlank { null },
                remarks = o.optString("vod_remarks", "").ifBlank { null },
                year = o.optString("vod_year", "").ifBlank { null },
                typeName = o.optString("type_name", "").ifBlank { null },
                playFrom = o.optString("vod_play_from", "").ifBlank { null },
                playUrl = o.optString("vod_play_url", "").ifBlank { null },
                raw = o
            )
        }
    }
}

data class Episode(val name: String, val url: String) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("name", name)
        put("url", url)
    }
}

data class PlayLine(val name: String, val episodes: List<Episode>) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("name", name)
        put("episodes", JSONArray().apply { episodes.forEach { put(it.toJson()) } })
    }
}

data class HistoryItem(
    val key: String,
    val title: String,
    val pic: String?,
    val sourceId: String,
    val sourceName: String,
    val vodId: String,
    val episodeIndex: Int,
    val episodeName: String,
    val lineIndex: Int? = null,
    val lineName: String? = null,
    val position: Double,
    val duration: Double,
    val updatedAt: Long
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("key", key)
        put("title", title)
        pic?.let { put("pic", it) }
        put("sourceId", sourceId)
        put("sourceName", sourceName)
        put("vodId", vodId)
        put("episodeIndex", episodeIndex)
        put("episodeName", episodeName)
        lineIndex?.let { put("lineIndex", it) }
        lineName?.let { put("lineName", it) }
        put("position", position)
        put("duration", duration)
        put("updatedAt", updatedAt)
    }

    companion object {
        fun fromJson(o: JSONObject): HistoryItem = HistoryItem(
            key = o.optString("key"),
            title = o.optString("title"),
            pic = o.optString("pic", "").ifBlank { null },
            sourceId = o.optString("sourceId"),
            sourceName = o.optString("sourceName"),
            vodId = o.optString("vodId"),
            episodeIndex = o.optInt("episodeIndex", 0),
            episodeName = o.optString("episodeName"),
            lineIndex = if (o.has("lineIndex") && !o.isNull("lineIndex")) o.optInt("lineIndex") else null,
            lineName = o.optString("lineName", "").ifBlank { null },
            position = o.optDouble("position", 0.0),
            duration = o.optDouble("duration", 0.0),
            updatedAt = o.optLong("updatedAt", 0L)
        )
    }
}

data class FavoriteItem(
    val key: String,
    val title: String,
    val pic: String?,
    val sourceId: String,
    val sourceName: String,
    val vodId: String,
    val addedAt: Long
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("key", key)
        put("title", title)
        pic?.let { put("pic", it) }
        put("sourceId", sourceId)
        put("sourceName", sourceName)
        put("vodId", vodId)
        put("addedAt", addedAt)
    }

    companion object {
        fun fromJson(o: JSONObject): FavoriteItem = FavoriteItem(
            key = o.optString("key"),
            title = o.optString("title"),
            pic = o.optString("pic", "").ifBlank { null },
            sourceId = o.optString("sourceId"),
            sourceName = o.optString("sourceName"),
            vodId = o.optString("vodId"),
            addedAt = o.optLong("addedAt", 0L)
        )
    }
}

data class LiveSourceConfig(
    val id: String,
    val name: String,
    val url: String,
    val enabled: Boolean = true,
    val headers: SourceHeaders? = null,
    val createdAt: Long = System.currentTimeMillis(),
    /** 手动授权：仅此源 origin 的 RFC1918 / ULA 地址，不含回环或链路本地地址。 */
    val allowLocalNetwork: Boolean = false,
    /** 仅供原生授权撤销使用的版本号，不接受导入内容或前端补丁指定。 */
    val authorizationRevision: Long = 0L
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("url", url)
        put("enabled", enabled)
        headers?.let { put("headers", it.toJson()) }
        put("createdAt", createdAt)
        put("allowLocalNetwork", allowLocalNetwork)
        put("authorizationRevision", authorizationRevision)
    }

    companion object {
        fun fromJson(o: JSONObject): LiveSourceConfig = LiveSourceConfig(
            id = o.optString("id"),
            name = o.optString("name"),
            url = o.optString("url"),
            enabled = o.optBoolean("enabled", true),
            headers = SourceHeaders.fromJson(o.optJSONObject("headers")),
            createdAt = o.optLong("createdAt", 0L),
            allowLocalNetwork = o.opt("allowLocalNetwork") == true,
            authorizationRevision = o.readAuthorizationRevision()
        )
    }
}

data class LiveChannel(
    val id: String,
    val name: String,
    val url: String,
    val group: String,
    val logo: String? = null,
    val tvgId: String? = null,
    /** 分片本身还是播放列表的嵌套 HLS（ExoPlayer 不支持，安卓端改用网页播放器） */
    val nested: Boolean = false,
    val headers: SourceHeaders? = null
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("url", url)
        put("group", group)
        if (nested) put("nested", true)
        logo?.let { put("logo", it) }
        tvgId?.let { put("tvgId", it) }
        headers?.let { put("headers", it.toJson()) }
    }

    companion object {
        fun fromJson(o: JSONObject): LiveChannel = LiveChannel(
            id = o.optString("id"),
            name = o.optString("name"),
            url = o.optString("url"),
            group = o.optString("group", "未分组"),
            logo = o.optString("logo", "").ifBlank { null },
            tvgId = o.optString("tvgId", "").ifBlank { null },
            nested = o.optBoolean("nested", false),
            headers = SourceHeaders.fromJson(o.optJSONObject("headers"))
        )
    }
}

data class LiveFavorite(
    val id: String,
    val name: String,
    val url: String,
    val group: String,
    val sourceId: String,
    val addedAt: Long
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("url", url)
        put("group", group)
        put("sourceId", sourceId)
        put("addedAt", addedAt)
    }

    companion object {
        fun fromJson(o: JSONObject): LiveFavorite = LiveFavorite(
            id = o.optString("id"),
            name = o.optString("name"),
            url = o.optString("url"),
            group = o.optString("group"),
            sourceId = o.optString("sourceId"),
            addedAt = o.optLong("addedAt", 0L)
        )
    }
}

data class AppSettings(
    val requestTimeoutMs: Int = 10000,
    val autoNext: Boolean = true,
    val rememberProgress: Boolean = true,
    val adFilter: Boolean = false,
    val defaultUserAgent: String = DEFAULT_UA,
    val searchConcurrency: Int = 10,
    val videoCacheContinuous: Boolean = true,
    /** 视频缓存磁盘额度，单位 MiB。 */
    val videoCacheMaxMb: Int = DEFAULT_VIDEO_CACHE_MAX_MB
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("requestTimeoutMs", requestTimeoutMs)
        put("autoNext", autoNext)
        put("rememberProgress", rememberProgress)
        put("adFilter", adFilter)
        put("videoCacheContinuous", videoCacheContinuous)
        put("videoCacheMaxMb", videoCacheMaxMb)
        put("defaultUserAgent", defaultUserAgent)
        put("searchConcurrency", searchConcurrency)
    }

    companion object {
        const val MIN_VIDEO_CACHE_MB = 256
        const val MAX_VIDEO_CACHE_MB = 16384
        const val DEFAULT_VIDEO_CACHE_MAX_MB = 4096
        const val DEFAULT_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

        fun fromJson(o: JSONObject?): AppSettings {
            if (o == null) return AppSettings()
            val videoCacheMaxMb = (o.opt("videoCacheMaxMb") as? Number)?.toDouble()
            return AppSettings(
                requestTimeoutMs = o.optInt("requestTimeoutMs", 10000),
                autoNext = o.optBoolean("autoNext", true),
                rememberProgress = o.optBoolean("rememberProgress", true),
                adFilter = o.optBoolean("adFilter", false),
                defaultUserAgent = o.optString("defaultUserAgent", DEFAULT_UA).ifBlank { DEFAULT_UA },
                searchConcurrency = o.optInt("searchConcurrency", 10),
                videoCacheContinuous = o.opt("videoCacheContinuous") as? Boolean ?: true,
                videoCacheMaxMb = if (videoCacheMaxMb != null && videoCacheMaxMb.isFinite() &&
                    videoCacheMaxMb >= MIN_VIDEO_CACHE_MB && videoCacheMaxMb <= MAX_VIDEO_CACHE_MB &&
                    videoCacheMaxMb % 1.0 == 0.0) videoCacheMaxMb.toInt() else DEFAULT_VIDEO_CACHE_MAX_MB
            )
        }
    }
}
