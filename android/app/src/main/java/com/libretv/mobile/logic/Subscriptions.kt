package com.libretv.mobile.logic

import com.libretv.mobile.model.LiveChannel
import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.model.SourceHeaders
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.UUID

/**
 * 订阅导入 —— 与桌面端 src/main/subscriptions.ts 等价：
 * - TVBox 配置 JSON（sites 数组）
 * - LibreTV-SourceList JSON
 * - 纯数组 [{name, api}]
 * - M3U/M3U8 直播列表
 */
object Subscriptions {

    data class ParseResult(
        val sources: List<Pair<String, String>>,          // name to api
        val liveUrls: List<Pair<String, String>>,         // name to url
        val channels: List<LiveChannel>,
        val skipped: Int
    )

    data class ImportResult(
        val addedSources: List<SourceConfig>,
        val addedLiveSources: List<LiveSourceConfig>,
        val skipped: Int,
        val channels: List<LiveChannel>
    )

    private data class RawEntry(val name: String?, val api: String?, val url: String?)

    /** 判断是否像苹果CMS 采集接口 */
    fun looksLikeCmsApi(api: String?): Boolean {
        if (api == null) return false
        val a = api.trim()
        if (!Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(a)) return false
        return a.contains("api.php", ignoreCase = true) || a.contains("/provide/vod", ignoreCase = true)
    }

    fun parse(text: String): ParseResult {
        val trimmed = text.removePrefix("\uFEFF").trim()

        // M3U 直播列表
        if (trimmed.startsWith("#EXTM3U") || Regex("^#EXTINF", RegexOption.MULTILINE).containsMatchIn(trimmed)) {
            val parsed = M3U.parse(trimmed)
            val channels = parsed.mapIndexed { i, c ->
                LiveChannel(
                    id = "import-$i-${base64Url(c.url).take(24)}",
                    name = c.name,
                    url = c.url,
                    group = c.group,
                    logo = c.logo,
                    tvgId = c.tvgId,
                    headers = if (c.userAgent != null || c.referrer != null)
                        SourceHeaders(c.referrer, c.userAgent) else null
                )
            }
            return ParseResult(emptyList(), emptyList(), channels, 0)
        }

        val data = try {
            if (trimmed.startsWith("[")) JSONArray(trimmed) else JSONObject(trimmed)
        } catch (e: Exception) {
            throw IllegalArgumentException("无法识别的订阅内容（既不是 JSON 也不是 M3U）")
        }

        val sources = mutableListOf<Pair<String, String>>()
        val liveUrls = mutableListOf<Pair<String, String>>()
        var skipped = 0

        for (entry in collectEntries(data)) {
            if (looksLikeCmsApi(entry.api)) {
                val api = entry.api!!
                sources.add((entry.name?.trim()?.ifBlank { null } ?: hostOf(api)) to Vod.baseApi(api))
                continue
            }
            val maybeLive = entry.url ?: entry.api?.takeIf {
                Regex("\\.(m3u8?|txt)(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(it)
            }
            if (maybeLive != null && Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(maybeLive)) {
                val url = maybeLive.trim()
                liveUrls.add((entry.name?.trim()?.ifBlank { null } ?: hostOf(url)) to url)
                continue
            }
            skipped++
        }
        return ParseResult(sources, liveUrls, emptyList(), skipped)
    }

    private fun collectEntries(data: Any?, depth: Int = 0): List<RawEntry> {
        if (depth > 4) return emptyList()
        return when (data) {
            is JSONArray -> {
                val allStrings = (0 until data.length()).all { data.opt(it) is String }
                if (allStrings) {
                    (0 until data.length())
                        .mapNotNull { data.optString(it) }
                        .filter { Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(it) }
                        .map { RawEntry(null, it, null) }
                } else {
                    (0 until data.length()).flatMap { collectEntries(data.opt(it), depth + 1) }
                }
            }
            is JSONObject -> {
                val out = mutableListOf<RawEntry>()
                for (key in listOf("sites", "sources", "list", "urls", "lives", "livesources", "livesSources")) {
                    if (data.has(key)) out.addAll(collectEntries(data.opt(key), depth + 1))
                }
                if (out.isNotEmpty()) out
                else if (data.has("name") || data.has("api") || data.has("url")) {
                    listOf(
                        RawEntry(
                            name = data.optString("name", "").ifBlank { null },
                            api = data.optString("api", "").ifBlank { null },
                            url = data.optString("url", "").ifBlank { null }
                        )
                    )
                } else emptyList()
            }
            else -> emptyList()
        }
    }

    fun buildImport(
        parsed: ParseResult,
        existingSourceApis: MutableSet<String>,
        existingLiveUrls: MutableSet<String>
    ): ImportResult {
        val addedSources = mutableListOf<SourceConfig>()
        val addedLiveSources = mutableListOf<LiveSourceConfig>()
        var skipped = parsed.skipped

        for ((name, api) in parsed.sources) {
            val key = api.lowercase()
            if (existingSourceApis.contains(key)) {
                skipped++
                continue
            }
            existingSourceApis.add(key)
            addedSources.add(
                SourceConfig(
                    id = UUID.randomUUID().toString(),
                    name = name,
                    api = api,
                    enabled = true,
                    createdAt = System.currentTimeMillis()
                )
            )
        }

        for ((name, url) in parsed.liveUrls) {
            val key = url.lowercase()
            if (existingLiveUrls.contains(key)) {
                skipped++
                continue
            }
            existingLiveUrls.add(key)
            addedLiveSources.add(
                LiveSourceConfig(
                    id = UUID.randomUUID().toString(),
                    name = name,
                    url = url,
                    enabled = true,
                    createdAt = System.currentTimeMillis()
                )
            )
        }

        return ImportResult(addedSources, addedLiveSources, skipped, parsed.channels)
    }

    private fun hostOf(url: String): String = try {
        URI(url).host ?: "未命名源"
    } catch (e: Exception) {
        "未命名源"
    }

    private fun base64Url(s: String): String {
        // 纯 JVM 实现（java.security 可在单元测试中直接运行）
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(s.toByteArray())
        return digest.joinToString("") { "%02x".format(it) }.take(24)
    }
}
