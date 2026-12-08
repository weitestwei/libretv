package com.libretv.mobile.logic

import java.net.URI

/**
 * 从 HTML 播放页中提取嵌入的 m3u8 地址 —— 与桌面端 src/main/m3u8.ts 的
 * extractM3U8FromHtml 等价。
 * 兼容：
 *   const vid = 'https://x.com/a/index.m3u8';
 *   {"url":"https:\/\/x.com\/a.m3u8"}   （JSON 转义斜杠）
 *   src: "//x.com/a.m3u8"               （协议相对）
 *   player.load('/play/hls/abc/index.m3u8')  （相对路径）
 */
object M3U8Extractor {

    private val QUOTED = Regex("([\"'`])([^\"'`\\s<>]{4,600}?\\.m3u8[^\"'`\\s<>]*?)\\1", RegexOption.IGNORE_CASE)
    private val BARE = Regex("([^\\s\"'`<>()]{4,600}?\\.m3u8[^\\s\"'`<>()]*)", RegexOption.IGNORE_CASE)
    private val PREFIX = Regex("^(?:url|src|vid|video|source)\\s*[:=]\\s*", RegexOption.IGNORE_CASE)

    fun extract(html: String, pageUrl: String): String? {
        // 先归一化 JSON/JS 字符串里的转义斜杠，再扫描候选
        val normalized = html.replace("\\/", "/")
        val seen = mutableSetOf<String>()

        fun tryExtract(raw: String): String? {
            var candidate = raw.trim()
            if (candidate.isEmpty() || seen.contains(candidate)) return null
            seen.add(candidate)
            candidate = PREFIX.replace(candidate, "")
            if (!candidate.contains(".m3u8")) return null
            return try {
                val abs = URI(pageUrl).resolve(candidate)
                val scheme = abs.scheme?.lowercase()
                if (scheme == "http" || scheme == "https") abs.toString() else null
            } catch (e: Exception) {
                null
            }
        }

        // 引号包裹的片段优先
        for (m in QUOTED.findAll(normalized)) {
            val r = tryExtract(m.groupValues[2])
            if (r != null) return r
        }
        for (m in BARE.findAll(normalized)) {
            val r = tryExtract(m.groupValues[1])
            if (r != null) return r
        }
        return null
    }
}
