package com.libretv.mobile.logic

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import com.libretv.mobile.net.MediaHttp
import java.io.ByteArrayOutputStream

/**
 * 嵌套 HLS 展平：部分直播源的“分片”本身还是 m3u8（播放列表套播放列表），
 * hls.js 能自动跟随，ExoPlayer 会把播放列表当 TS 解析而卡住。
 *
 * 这里在 DataSource 层把媒体播放列表展开成真正的分片列表：
 *   #EXTINF / a.m3u8  →  子列表里的 #EXTINF / a-1.ts、a-2.ts ...
 * 只对标记为 nested 的直播频道启用；普通点播/加密 HLS 不走这里。
 */
@UnstableApi
class FlatteningHlsDataSource(
    private val upstream: DataSource,
    private val userAgent: String,
    private val referer: String?,
    private val childFactory: DataSource.Factory = OkHttpDataSource.Factory(MediaHttp.callFactory())
        .setDefaultRequestProperties(buildMap {
            put("User-Agent", userAgent)
            referer?.let { put("Referer", it) }
        })
) : DataSource {

    private var flattened: ByteArray? = null
    private var flattenedPos = 0
    // DefaultHttpDataSource.close() 会清空 dataSpec，media3 在 open 返回后还会读 getUri()；
    // 展平时我们提前关闭了上游，所以必须自己缓存最终地址（含重定向）和响应头。
    private var currentUri: Uri? = null
    private var currentHeaders: Map<String, List<String>> = emptyMap()
    private val children = java.util.concurrent.ConcurrentHashMap.newKeySet<DataSource>()
    @Volatile private var closed = true

    override fun addTransferListener(transferListener: TransferListener) {
        upstream.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        flattened = null
        flattenedPos = 0
        closed = false
        val length = upstream.open(dataSpec)
        currentUri = upstream.uri ?: dataSpec.uri
        currentHeaders = upstream.responseHeaders
        val url = dataSpec.uri.toString()
        val contentType = currentHeaders.entries
            .firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }
            ?.value?.firstOrNull().orEmpty()
        val looksPlaylist =
            url.contains(".m3u8", ignoreCase = true) || contentType.contains("mpegurl", ignoreCase = true)
        if (!looksPlaylist) return length

        val raw = readAll(upstream)
        upstream.close()
        val text = String(raw, Charsets.UTF_8)
        val rewritten =
            if (text.trimStart().startsWith("#EXTM3U") && !hasStructuredHls(text)) {
                flatten(text, currentUri ?: dataSpec.uri)
            } else text
        val bytes = rewritten.toByteArray(Charsets.UTF_8)
        flattened = bytes
        return bytes.size.toLong()
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        val data = flattened
        if (data == null) return upstream.read(buffer, offset, length)
        if (flattenedPos >= data.size) return C.RESULT_END_OF_INPUT
        val count = minOf(length, data.size - flattenedPos)
        System.arraycopy(data, flattenedPos, buffer, offset, count)
        flattenedPos += count
        return count
    }

    override fun getUri(): Uri? = currentUri

    override fun getResponseHeaders(): Map<String, List<String>> = currentHeaders

    override fun close() {
        closed = true
        children.toList().forEach { source ->
            try { source.close() } catch (_: Exception) { /* Cancel every nested read. */ }
        }
        children.clear()
        flattened = null
        currentUri = null
        currentHeaders = emptyMap()
        try {
            upstream.close()
        } catch (_: Exception) {
            /* 关闭失败不影响播放器换源 */
        }
    }

    private fun readAll(source: DataSource): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (true) {
            if (closed || Thread.currentThread().isInterrupted) throw java.io.InterruptedIOException("播放请求已取消")
            val read = source.read(buffer, 0, buffer.size)
            if (read == C.RESULT_END_OF_INPUT) break
            if (read > 4 * 1024 * 1024 - out.size()) throw java.io.IOException("播放列表超过大小限制")
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }

    private fun hasStructuredHls(text: String): Boolean = text.lineSequence().any { line ->
        val tag = line.trimStart()
        tag.startsWith("#EXT-X-KEY:") || tag.startsWith("#EXT-X-MAP:") ||
            tag.startsWith("#EXT-X-STREAM-INF:") || tag.startsWith("#EXT-X-MEDIA:") ||
            tag.startsWith("#EXT-X-BYTERANGE:")
    }

    private data class Entry(val duration: String, val uri: Uri)

    private fun flatten(text: String, base: Uri): String {
        val entries = mutableListOf<Entry>()
        var pendingDuration: String? = null
        for (rawLine in text.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            if (line.startsWith("#EXTINF")) {
                pendingDuration = line.substringAfter(':', "").substringBefore(',')
                continue
            }
            if (line.startsWith("#")) continue
            val absolute = resolve(base, line) ?: continue
            entries.add(Entry(pendingDuration ?: "10", absolute))
            pendingDuration = null
        }

        // 每条父分片都指向一个 3 段子窗口，相邻窗口内容重叠；
        // 只取最新几条，既够 ExoPlayer 的直播缓冲，又不重复下载老内容。
        val candidates = entries.takeLast(4)
        val nestedLists = fetchAll(candidates)
        val flattenedEntries = mutableListOf<Entry>()
        val seen = mutableSetOf<String>()
        for ((index, entry) in candidates.withIndex()) {
            val nested = nestedLists.getOrNull(index)
            if (nested != null && nested.text.trimStart().startsWith("#EXTM3U")) {
                // Do not discard keys/maps or byte ranges while rewriting an unsupported nested list.
                if (hasStructuredHls(nested.text)) return text
                var duration: String? = null
                for (rawLine in nested.text.lineSequence()) {
                    val line = rawLine.trim()
                    if (line.isEmpty()) continue
                    if (line.startsWith("#EXTINF")) {
                        duration = line.substringAfter(':', "").substringBefore(',')
                        continue
                    }
                    if (line.startsWith("#")) continue
                    // 关键：子列表里的相对分片要相对“重定向后的最终地址”解析，
                    // 否则会拼回源站域名，拿到的是另一个播放列表而不是 TS。
                    val absolute = resolve(nested.base, line) ?: continue
                    // 相邻父窗口内容重叠：按最终地址去重，避免同一段被重复加入时间线
                    if (!seen.add(absolute.toString())) continue
                    flattenedEntries.add(Entry(duration ?: entry.duration, absolute))
                    duration = null
                }
            }
            // 子列表拉取失败时不要退化成父 .m3u8（它不是 TS，会触发解码错误）
        }

        // 所有子列表都失败时保留原始列表，交给上层刷新/重试
        if (flattenedEntries.isEmpty()) return text

        val target = flattenedEntries
            .mapNotNull { it.duration.toFloatOrNull() }
            .maxOrNull()
            ?.let { kotlin.math.ceil(it.toDouble()).toInt() }
            ?: 10
        // 媒体序号取子列表的真实序号：父列表每次刷新只前进 1 条，而展平后前进多条，
        // 沿用父序号会让播放器把窗口判成回退。取不到再退回父列表序号。
        val sequenceRegex = Regex("#EXT-X-MEDIA-SEQUENCE:(\\d+)")
        val mediaSequence = nestedLists
            .asSequence()
            .mapNotNull { list ->
                list?.let { sequenceRegex.find(it.text)?.groupValues?.getOrNull(1) }
            }
            .firstOrNull()
            ?: sequenceRegex.find(text)?.groupValues?.getOrNull(1)
            ?: "0"
        val out = StringBuilder()
        out.append("#EXTM3U\n")
        out.append("#EXT-X-VERSION:3\n")
        out.append("#EXT-X-TARGETDURATION:").append(target).append('\n')
        out.append("#EXT-X-MEDIA-SEQUENCE:").append(mediaSequence).append('\n')
        for (entry in flattenedEntries) {
            out.append("#EXTINF:").append(entry.duration).append(",\n")
            out.append(entry.uri).append('\n')
        }
        return out.toString()
    }

    private data class NestedPlaylist(val text: String, val base: Uri)

    private fun fetchAll(entries: List<Entry>): List<NestedPlaylist?> {
        if (entries.isEmpty()) return emptyList()
        val pool = java.util.concurrent.Executors.newFixedThreadPool(minOf(4, entries.size))
        return try {
            entries
                .map { entry ->
                    pool.submit(java.util.concurrent.Callable { fetchPlaylist(entry.uri) })
                }
                .map { future ->
                    try {
                        // 单个子列表最多等 12 秒，避免直播刷新被一个慢请求长期阻塞
                        future.get(12, java.util.concurrent.TimeUnit.SECONDS)
                    } catch (_: Exception) {
                        null
                    }
                }
        } finally {
            children.toList().forEach { source ->
                try { source.close() } catch (_: Exception) { /* Cancel timed-out child reads. */ }
            }
            pool.shutdownNow()
        }
    }

    private fun fetchPlaylist(uri: Uri): NestedPlaylist? {
        if (closed) return null
        val source = childFactory.createDataSource()
        children.add(source)
        return try {
            if (closed) return null
            source.open(DataSpec(uri))
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(16 * 1024)
            var probed = false
            while (true) {
                if (closed || Thread.currentThread().isInterrupted) return null
                val read = source.read(buffer, 0, buffer.size)
                if (read == C.RESULT_END_OF_INPUT) break
                out.write(buffer, 0, read)
                if (!probed && out.size() >= 64) {
                    probed = true
                    // 父分片可能本来就是真 TS：只读首块判断，别把整段下载下来又丢弃
                    val head = String(out.toByteArray(), Charsets.UTF_8)
                        .trimStart('\uFEFF', ' ', '\r', '\n', '\t')
                    if (!head.startsWith("#EXTM3U")) return null
                }
                if (out.size() > 4 * 1024 * 1024) return null
            }
            if (out.size() == 0) {
                null
            } else {
                // 源站会 301 到带 token 的 CDN 地址，子分片必须相对这个最终地址解析
                NestedPlaylist(String(out.toByteArray(), Charsets.UTF_8), source.uri ?: uri)
            }
        } catch (_: Exception) {
            null
        } finally {
            children.remove(source)
            try {
                source.close()
            } catch (_: Exception) {
                /* 探测结束即释放连接 */
            }
        }
    }

    private fun resolve(base: Uri, reference: String): Uri? = try {
        Uri.parse(java.net.URI(base.toString()).resolve(reference).toString())
    } catch (_: Exception) {
        null
    }
}

/** 用展平后的 DataSource 包装原始工厂 */
@UnstableApi
class FlatteningHlsDataSourceFactory(
    private val delegate: DataSource.Factory,
    private val userAgent: String,
    private val referer: String?
) : DataSource.Factory {
    override fun createDataSource(): DataSource =
        FlatteningHlsDataSource(delegate.createDataSource(), userAgent, referer, delegate)
}
