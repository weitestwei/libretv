package com.libretv.mobile.logic

/**
 * M3U / M3U8(EXTM3U) IPTV 播放列表解析 —— 与桌面端 src/main/m3u.ts 等价。
 */
object M3U {

    data class ParsedChannel(
        val name: String,
        val url: String,
        val group: String,
        val logo: String?,
        val tvgId: String?,
        val userAgent: String?,
        val referrer: String?
    )

    private val ATTR_RE = Regex("([\\w-]+)=\"([^\"]*)\"")

    fun parse(text: String): List<ParsedChannel> {
        val lines = text.split(Regex("\\r?\\n"))
        val channels = mutableListOf<ParsedChannel>()

        var pendingName: String? = null
        var pendingAttrs = mutableMapOf<String, String>()
        var pendingGroup = ""
        var pendingUa: String? = null
        var pendingRef: String? = null

        fun reset() {
            pendingName = null
            pendingAttrs = mutableMapOf()
            pendingGroup = ""
            pendingUa = null
            pendingRef = null
        }

        for (rawLine in lines) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue

            if (line.startsWith("#EXTINF")) {
                pendingAttrs = mutableMapOf()
                ATTR_RE.findAll(line).forEach { m ->
                    pendingAttrs[m.groupValues[1].lowercase()] = m.groupValues[2]
                }
                val comma = line.lastIndexOf(',')
                pendingName = if (comma >= 0) line.substring(comma + 1).trim() else ""
                pendingGroup = pendingAttrs["group-title"] ?: pendingAttrs["group"]
                    ?: pendingAttrs["tvg-group"] ?: ""
                continue
            }

            if (line.startsWith("#EXTGRP:")) {
                pendingGroup = line.substring("#EXTGRP:".length).trim()
                continue
            }

            if (line.startsWith("#EXTVLCOPT:")) {
                val value = line.substring("#EXTVLCOPT:".length).trim()
                val eq = value.indexOf('=')
                if (eq > 0) {
                    val key = value.substring(0, eq).lowercase()
                    val v = value.substring(eq + 1).trim()
                    if (key == "http-user-agent") pendingUa = v
                    if (key == "http-referrer" || key == "http-referer") pendingRef = v
                }
                continue
            }

            if (line.startsWith("#")) continue

            // URL 行
            if (pendingName != null) {
                channels.add(
                    ParsedChannel(
                        name = pendingName!!.ifBlank { line },
                        url = line,
                        group = pendingGroup.ifBlank { "未分组" },
                        logo = pendingAttrs["tvg-logo"] ?: pendingAttrs["logo"],
                        tvgId = pendingAttrs["tvg-id"],
                        userAgent = pendingUa,
                        referrer = pendingRef
                    )
                )
                reset()
            } else {
                // 没有 EXTINF 头的裸 URL 行（部分 txt 源）
                channels.add(ParsedChannel(line, line, "未分组", null, null, null, null))
            }
        }
        return channels
    }
}
