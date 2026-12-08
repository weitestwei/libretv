package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.HistoryItem
import org.json.JSONObject

/** Pure input checks: finish parsing before a caller mutates the Store. */
internal object StoreInputs {
    fun history(args: JSONObject, updatedAt: Long): HistoryItem {
        val item = HistoryItem(
            key = string(args, "key"),
            title = string(args, "title"),
            pic = optionalString(args, "pic"),
            sourceId = string(args, "sourceId"),
            sourceName = string(args, "sourceName"),
            vodId = string(args, "vodId"),
            episodeIndex = integer(args, "episodeIndex", 0, 0..Int.MAX_VALUE),
            episodeName = string(args, "episodeName"),
            lineIndex = if (!args.has("lineIndex") || args.isNull("lineIndex")) null
                else integer(args, "lineIndex", 0, 0..Int.MAX_VALUE),
            lineName = optionalString(args, "lineName"),
            position = seconds(args, "position"),
            duration = seconds(args, "duration"),
            updatedAt = updatedAt
        )
        require(isValidHistory(item)) { "历史记录无效" }
        return item
    }

    /** Also used by native Activity writes, which bypass the JSON parser. */
    fun isValidHistory(item: HistoryItem): Boolean =
        item.key.isNotBlank() && item.episodeIndex >= 0 &&
            (item.lineIndex == null || item.lineIndex >= 0) &&
            item.position.isFinite() && item.position >= 0.0 &&
            item.duration.isFinite() && item.duration >= 0.0

    fun settingsUpdate(args: JSONObject, old: AppSettings): AppSettings = old.copy(
        requestTimeoutMs = integer(args, "requestTimeoutMs", old.requestTimeoutMs, 3_000..60_000),
        autoNext = boolean(args, "autoNext", old.autoNext),
        rememberProgress = boolean(args, "rememberProgress", old.rememberProgress),
        adFilter = boolean(args, "adFilter", old.adFilter),
        videoCacheContinuous = boolean(args, "videoCacheContinuous", old.videoCacheContinuous),
        videoCacheMaxMb = integer(
            args, "videoCacheMaxMb", old.videoCacheMaxMb, AppSettings.MIN_VIDEO_CACHE_MB..AppSettings.MAX_VIDEO_CACHE_MB
        ),
        defaultUserAgent = if (!args.has("defaultUserAgent")) old.defaultUserAgent else {
            string(args, "defaultUserAgent").also { value ->
                // Match ordinary HTTP header values; reject CR/LF, NUL, DEL and non-ASCII.
                require(value.length <= 1024 && value.all { it == '\t' || it in ' '..'~' }) {
                    "默认 User-Agent 无效"
                }
            }
        },
        searchConcurrency = integer(args, "searchConcurrency", old.searchConcurrency, 1..20)
    )

    private fun string(args: JSONObject, key: String): String {
        if (!args.has(key)) return ""
        val value = args.opt(key)
        require(value is String) { "$key 必须是字符串" }
        return value
    }

    private fun optionalString(args: JSONObject, key: String): String? =
        if (!args.has(key) || args.isNull(key)) null else string(args, key).ifBlank { null }

    private fun boolean(args: JSONObject, key: String, fallback: Boolean): Boolean {
        if (!args.has(key)) return fallback
        val value = args.opt(key)
        require(value is Boolean) { "$key 必须是布尔值" }
        return value
    }

    private fun number(args: JSONObject, key: String): Double {
        val value = args.opt(key)
        require(value is Number) { "$key 必须是数字" }
        return value.toDouble().also { require(it.isFinite()) { "$key 必须是有限数字" } }
    }

    private fun seconds(args: JSONObject, key: String): Double =
        if (!args.has(key)) 0.0 else number(args, key).also {
            require(it >= 0.0) { "$key 不得为负数" }
        }

    private fun integer(args: JSONObject, key: String, fallback: Int, range: IntRange): Int {
        if (!args.has(key)) return fallback
        val value = number(args, key)
        require(value >= range.first.toDouble() && value <= range.last.toDouble() && value % 1.0 == 0.0) {
            "$key 必须是 ${range.first}..${range.last} 范围内的整数"
        }
        return value.toInt()
    }
}
