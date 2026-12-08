package com.libretv.mobile.logic

import com.libretv.mobile.model.Episode
import com.libretv.mobile.model.PlayLine
import com.libretv.mobile.model.VodItem
import java.util.Locale

/**
 * 苹果CMS 播放信息解析 —— 与桌面端 src/shared/vod.ts 保持逐行等价。
 * - vod_play_from: 线路名以 `$$$` 分隔
 * - vod_play_url:  每线路内 集名$地址 以 `#` 分隔，线路之间同样 `$$$` 分隔
 */
object Vod {

    private val SEP_LINES = "\\$\\$\\$".toRegex()

    /** 去掉 API 地址上的 ac/wd/pg/ids 等参数，留下基础地址 */
    fun baseApi(api: String): String {
        val trimmed = api.trim()
        return try {
            val u = java.net.URI(trimmed)
            var query = u.rawQuery ?: ""
            val kept = query.split("&").filter { part ->
                val key = part.substringBefore('=')
                key !in setOf("ac", "wd", "pg", "ids", "t", "h")
            }
            query = kept.joinToString("&")
            val sb = StringBuilder()
            sb.append(u.scheme).append("://").append(u.rawAuthority).append(u.rawPath ?: "")
            if (query.isNotEmpty()) sb.append('?').append(query)
            sb.toString().trimEnd('/')
        } catch (e: Exception) {
            trimmed
        }
    }

    /** 从 API 地址推导站点 Referer */
    fun refererFromApi(api: String): String? {
        return try {
            val u = java.net.URI(api.trim())
            "${u.scheme}://${u.rawAuthority}/"
        } catch (e: Exception) {
            null
        }
    }

    /** 处理协议相对地址（//cdn.xxx/a.m3u8）等异常形式 */
    fun normalizePlayUrl(url: String?, apiBase: String): String {
        val trimmed = (url ?: "").trim()
        if (trimmed.startsWith("//")) {
            val scheme = if (apiBase.startsWith("http://")) "http:" else "https:"
            return scheme + trimmed
        }
        return trimmed
    }

    /**
     * 解析苹果CMS 播放信息为线路 + 剧集列表。
     */
    fun parsePlaySources(vod: VodItem, apiBase: String = ""): List<PlayLine> {
        val froms = (vod.playFrom ?: "").split(SEP_LINES)
        val urls = (vod.playUrl ?: "").split(SEP_LINES)
        val lines = mutableListOf<PlayLine>()
        val count = maxOf(froms.size, urls.size)

        for (i in 0 until count) {
            val lineName = froms.getOrNull(i)?.trim().orEmpty().ifBlank { "线路${i + 1}" }
            val chunk = urls.getOrNull(i)?.trim().orEmpty()
            if (chunk.isEmpty()) continue

            val episodes = chunk.split("#")
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .mapIndexedNotNull { idx, seg ->
                    val dollar = seg.indexOf('$')
                    if (dollar == -1) {
                        val url = normalizePlayUrl(seg, apiBase)
                        if (url.isEmpty()) null else Episode(defaultEpisodeName(idx), url)
                    } else {
                        val name = seg.substring(0, dollar).trim()
                        val url = normalizePlayUrl(seg.substring(dollar + 1).trim(), apiBase)
                        if (url.isEmpty()) null else Episode(name.ifBlank { defaultEpisodeName(idx) }, url)
                    }
                }
            if (episodes.isNotEmpty()) lines.add(PlayLine(lineName, episodes))
        }
        return lines
    }

    private fun defaultEpisodeName(index: Int): String = "第${index + 1}集"

    /** 判断直播/视频地址类型 */
    fun liveKind(url: String): String {
        if (Regex("\\.flv(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(url)) return "flv"
        if (Regex("\\.m3u8?(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(url) ||
            url.contains("mpegurl", ignoreCase = true)
        ) return "hls"
        return "other"
    }
}
