package com.libretv.mobile.logic

/** Conservative URL-keyed VOD parsing; unsupported playlists remain untouched by the DataSource. */
object HlsPlaylist {
    data class Parsed(
        val segments: List<String>,
        val durations: List<Double> = emptyList(),
        val auxiliary: List<SegmentPrefetcher.Auxiliary> = emptyList(),
        /** Exact active key/map dependencies at each media segment, including rotations. */
        val dependencies: List<List<String>> = emptyList(),
        val hasEndList: Boolean = true
    )

    private val vodRegex = Regex("#EXT-X-ENDLIST|#EXT-X-PLAYLIST-TYPE:\\s*VOD", RegexOption.IGNORE_CASE)
    private val attributeRegex = Regex("([A-Z0-9-]+)=(\"[^\"]*\"|[^,]*)", RegexOption.IGNORE_CASE)
    private fun attributes(line: String): Map<String, String> = attributeRegex.findAll(line.substringAfter(':'))
        .associate { it.groupValues[1].uppercase() to it.groupValues[2].trim().removeSurrounding("\"") }

    fun isMaster(text: String): Boolean = text.contains("#EXT-X-STREAM-INF", ignoreCase = true)

    /** Alternate renditions/session encryption require track-aware completeness; use passthrough. */
    fun supportsMaster(text: String): Boolean = text.lineSequence().none { raw ->
        val line = raw.trim().uppercase()
        line.startsWith("#EXT-X-MEDIA:") || line.startsWith("#EXT-X-SESSION-KEY:") ||
            line.startsWith("#EXT-X-DEFINE:") || line.startsWith("#EXT-X-I-FRAME-STREAM-INF:")
    }

    fun firstVariant(text: String, masterUrl: String): String? {
        if (!isMaster(text) || !supportsMaster(text)) return null
        val base = try { java.net.URI(masterUrl) } catch (_: Exception) { return null }
        var afterStreamInf = false
        for (rawLine in text.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            if (line.startsWith("#")) {
                if (line.startsWith("#EXT-X-STREAM-INF", ignoreCase = true)) afterStreamInf = true
                continue
            }
            if (afterStreamInf) return resolve(base, line)
            afterStreamInf = false
        }
        return null
    }

    fun parse(text: String, baseUrl: String): Parsed? {
        val trimmed = text.trimStart('\uFEFF', ' ', '\r', '\n', '\t')
        if (!trimmed.startsWith("#EXTM3U") || isMaster(text) || !vodRegex.containsMatchIn(text)) return null
        val base = try { java.net.URI(baseUrl) } catch (_: Exception) { return null }
        val segments = mutableListOf<String>()
        val durations = mutableListOf<Double>()
        val dependencies = mutableListOf<List<String>>()
        val auxiliary = LinkedHashMap<String, SegmentPrefetcher.Auxiliary>()
        val seen = HashSet<String>()
        var pendingDuration: Double? = null
        var activeKey: String? = null
        var activeMap: String? = null
        var mapKey: String? = null
        var hasEndList = false
        val unsupported = listOf(
            "#EXT-X-BYTERANGE", "#EXT-X-GAP", "#EXT-X-PART", "#EXT-X-PRELOAD-HINT",
            "#EXT-X-SKIP", "#EXT-X-DEFINE", "#EXT-X-I-FRAMES-ONLY", "#EXT-X-SESSION-KEY",
            "#EXT-X-MEDIA:"
        )
        for (rawLine in trimmed.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            val upper = line.uppercase()
            if (unsupported.any { upper.startsWith(it) }) return null
            when {
                upper == "#EXT-X-ENDLIST" -> hasEndList = true
                upper.startsWith("#EXTINF:") -> {
                    if (pendingDuration != null) return null
                    pendingDuration = line.substringAfter(':').substringBefore(',').trim().toDoubleOrNull()
                    if (pendingDuration == null || !pendingDuration.isFinite() || pendingDuration <= 0.0) return null
                }
                upper.startsWith("#EXT-X-KEY:") -> {
                    val attrs = attributes(line)
                    val method = attrs["METHOD"]?.uppercase() ?: return null
                    if (method == "NONE") {
                        activeKey = null
                    } else {
                        if (method != "AES-128" || (attrs["KEYFORMAT"] ?: "identity") != "identity") return null
                        activeKey = resolve(base, attrs["URI"] ?: return null) ?: return null
                        auxiliary[activeKey] = SegmentPrefetcher.Auxiliary(activeKey, true)
                    }
                }
                upper.startsWith("#EXT-X-MAP:") -> {
                    val attrs = attributes(line)
                    if (attrs.containsKey("BYTERANGE")) return null
                    activeMap = resolve(base, attrs["URI"] ?: return null) ?: return null
                    mapKey = activeKey
                    auxiliary[activeMap] = SegmentPrefetcher.Auxiliary(activeMap, false)
                }
                line.startsWith("#") -> Unit
                else -> {
                    val duration = pendingDuration ?: return null
                    val absolute = resolve(base, line) ?: return null
                    val path = try { java.net.URI(absolute).path } catch (_: Exception) { return null }
                    // A nested playlist is not a media resource. Never cache/report it as one.
                    if (Regex("\\.m3u8?$", RegexOption.IGNORE_CASE).containsMatchIn(path)) return null
                    if (!seen.add(absolute)) return null
                    segments.add(absolute)
                    durations.add(duration)
                    dependencies.add(listOfNotNull(activeKey, activeMap, mapKey).distinct())
                    pendingDuration = null
                }
            }
        }
        if (segments.isEmpty() || pendingDuration != null) return null
        return Parsed(segments, durations, auxiliary.values.toList(), dependencies, hasEndList)
    }

    private fun resolve(base: java.net.URI, value: String): String? = try {
        val result = base.resolve(value)
        result.toString().takeIf {
            (result.scheme.equals("http", true) || result.scheme.equals("https", true)) &&
                !result.host.isNullOrBlank() && result.rawUserInfo == null && !it.contains("{\$")
        }
    } catch (_: Exception) { null }
}
