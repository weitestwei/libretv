package com.libretv.mobile.logic

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import com.libretv.mobile.net.NetworkPolicy
import java.io.ByteArrayOutputStream
import java.io.IOException

/**
 * Observes VOD playlists without rewriting them. Production disk mode promotes a shared HTTP spool
 * and streams its existing prefix; playback retries can seek within that same resource. Unsupported
 * playlists and explicit HTTP Range/custom-header requests remain on the policy-guarded upstream.
 * The legacy bounded RAM path is retained for callers that do not supply a disk backend.
 */
@UnstableApi
class PrefetchingDataSource(
    private val upstream: DataSource,
    private val prefetcher: SegmentPrefetcher,
    private val context: SegmentPrefetcher.Context
) : DataSource {

    private var cached: ByteArray? = null
    private var shared: VideoSegmentCache.Playback? = null
    private var sharedRemaining = C.LENGTH_UNSET.toLong()
    private var cachedPos = 0
    private var currentUri: Uri? = null
    private var currentHeaders: Map<String, List<String>> = emptyMap()
    private var requestUrl: String? = null
    private var capturingPlaylist = false
    private var capturingSegment = false
    private var playlistOverflow = false
    private var segmentOverflow = false
    private val playlistBuffer = ByteArrayOutputStream()
    private val segmentBuffer = ByteArrayOutputStream()
    private val redirectUrls = mutableMapOf<String, String>()
    private var authorizationVersion: Long? = null
    private var responseLocalNetworkOrigin: String? = null

    private fun checkAuthorization() {
        val session = context.networkSession ?: return
        session.refreshAuthorization()
        if (session.isClosed || (responseLocalNetworkOrigin != null &&
                session.localNetworkOrigin != responseLocalNetworkOrigin)) {
            cached = null
            throw IOException("播放请求已取消或局域网授权已撤销")
        }
    }

    override fun addTransferListener(transferListener: TransferListener) {
        upstream.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        reset()
        currentUri = dataSpec.uri
        requestUrl = dataSpec.uri.toString()
        context.networkSession?.let { session ->
            session.restrictTo(requestUrl!!)
            responseLocalNetworkOrigin = session.localNetworkOrigin
            authorizationVersion = session.authorizationVersion
        }
        checkAuthorization()

        val cacheableGet = dataSpec.httpMethod == DataSpec.HTTP_METHOD_GET &&
            dataSpec.httpRequestHeaders.keys.none { it.equals("Range", ignoreCase = true) }
        val simpleGet = cacheableGet && dataSpec.position == 0L &&
            dataSpec.length == C.LENGTH_UNSET.toLong()
        val requestedUrl = requestUrl!!
        if (prefetcher.usesDisk && cacheableGet && dataSpec.httpRequestHeaders.isEmpty()) {
            prefetcher.onPlayerRequest(requestedUrl)
            prefetcher.openForPlayback(requestedUrl)?.let { playback ->
                shared = playback
                try {
                    playback.awaitResponse()
                    playback.seekTo(dataSpec.position)
                    currentUri = playback.finalUrl?.let { Uri.parse(it) } ?: dataSpec.uri
                    currentHeaders = playback.headers
                    checkAuthorization()
                    sharedRemaining = if (dataSpec.length != C.LENGTH_UNSET.toLong()) dataSpec.length
                    else if (playback.length >= 0L) playback.length - dataSpec.position else C.LENGTH_UNSET.toLong()
                    prefetcher.hint(requestedUrl)
                    return sharedRemaining
                } catch (failure: Exception) {
                    playback.close()
                    shared = null
                    throw failure
                }
            }
        }
        if (!simpleGet) {
            val length = upstream.open(dataSpec)
            opened(dataSpec)
            return length
        }

        prefetcher.onPlayerRequest(requestedUrl)
        // 后台预取可能已跟随 CDN 重定向，播放器仍使用列表中的原始 URL。
        val url = redirectUrls[requestedUrl] ?: requestedUrl
        prefetcher.takeForPlayback(url)?.let { hit ->
            cached = hit
            checkAuthorization()
            prefetcher.hint(url, includeCurrent = false)
            return hit.size.toLong()
        }
        val length = upstream.open(dataSpec)
        opened(dataSpec)
        if (currentUri.toString() != requestedUrl) {
            redirectUrls[requestedUrl] = currentUri.toString()
            while (redirectUrls.size > MAX_REDIRECTS) {
                redirectUrls.remove(redirectUrls.keys.first())
            }
        }
        currentHeaders = upstream.responseHeaders
        val contentType = currentHeaders["Content-Type"]?.firstOrNull()
            ?: currentHeaders["content-type"]?.firstOrNull()
            ?: ""
        capturingPlaylist = url.contains(".m3u8", ignoreCase = true) ||
            contentType.contains("mpegurl", ignoreCase = true)
        if (capturingPlaylist) playlistBuffer.reset()
        capturingSegment = !prefetcher.usesDisk && prefetcher.isKnownSegment(url)
        if (capturingSegment) segmentBuffer.reset()
        // 目标分片已经开始出流，再拉起后续分片，避免抢当前片的带宽
        prefetcher.hint(url, includeCurrent = false)
        return length
    }

    private fun opened(dataSpec: DataSpec) {
        currentUri = upstream.uri ?: dataSpec.uri
        currentHeaders = upstream.responseHeaders
        context.networkSession?.let { session ->
            // The shared session processed redirect provenance before open returned.
            responseLocalNetworkOrigin = session.localNetworkOrigin?.takeIf {
                it == NetworkPolicy.originOf(currentUri.toString())
            }
            authorizationVersion = session.authorizationVersion
        }
        checkAuthorization()
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        checkAuthorization()
        if (length == 0) return 0
        shared?.let { playback ->
            if (sharedRemaining == 0L) return C.RESULT_END_OF_INPUT
            val wanted = if (sharedRemaining >= 0L) minOf(length.toLong(), sharedRemaining).toInt() else length
            val read = playback.read(buffer, offset, wanted)
            if (read > 0 && sharedRemaining >= 0L) sharedRemaining -= read
            return read
        }
        cached?.let { data ->
            if (cachedPos >= data.size) return C.RESULT_END_OF_INPUT
            val count = minOf(length, data.size - cachedPos)
            System.arraycopy(data, cachedPos, buffer, offset, count)
            cachedPos += count
            return count
        }

        val read = upstream.read(buffer, offset, length)
        if (read > 0) {
            if (capturingPlaylist && !playlistOverflow) {
                if (playlistBuffer.size() + read <= MAX_PLAYLIST_BYTES) {
                    playlistBuffer.write(buffer, offset, read)
                } else {
                    playlistOverflow = true
                    playlistBuffer.reset()
                }
            }
            if (capturingSegment && !segmentOverflow) {
                if (segmentBuffer.size() + read <= MAX_SEGMENT_BYTES) {
                    segmentBuffer.write(buffer, offset, read)
                } else {
                    segmentOverflow = true
                    segmentBuffer.reset()
                }
            }
        } else if (read == C.RESULT_END_OF_INPUT) {
            finishCapture()
        }
        return read
    }

    override fun getUri(): Uri? = currentUri

    override fun getResponseHeaders(): Map<String, List<String>> = currentHeaders

    override fun close() {
        reset()
        try {
            upstream.close()
        } catch (_: Exception) {
            /* 关闭失败不影响换源 */
        }
    }

    private fun finishCapture() {
        checkAuthorization()
        if (context.networkSession?.let { it.authorizationVersion != authorizationVersion } == true) {
            capturingPlaylist = false
            capturingSegment = false
            playlistBuffer.reset()
            segmentBuffer.reset()
            return
        }
        if (capturingPlaylist) {
            capturingPlaylist = false
            if (!playlistOverflow) {
                val base = currentUri?.toString()
                if (base != null) {
                    val text = playlistBuffer.toString("UTF-8")
                    prefetcher.observePlaylist(text)
                    HlsPlaylist.parse(text, base)?.let { parsed ->
                        prefetcher.register(
                            base, parsed.segments, true, context, parsed.durations, authorizationVersion,
                            parsed.auxiliary, parsed.dependencies, parsed.hasEndList
                        )
                        lastPlaylistUrl = base
                    }
                }
            }
            playlistBuffer.reset()
        }
        if (capturingSegment) {
            capturingSegment = false
            val url = requestUrl
            if (url != null && !segmentOverflow) {
                prefetcher.put(
                    url, segmentBuffer.toByteArray(), context.networkSession, authorizationVersion
                )
            }
            segmentBuffer.reset()
        }
    }

    private fun reset() {
        shared?.close()
        shared = null
        sharedRemaining = C.LENGTH_UNSET.toLong()
        cached = null
        cachedPos = 0
        currentHeaders = emptyMap()
        requestUrl = null
        authorizationVersion = null
        responseLocalNetworkOrigin = null
        capturingPlaylist = false
        capturingSegment = false
        playlistOverflow = false
        segmentOverflow = false
        playlistBuffer.reset()
        segmentBuffer.reset()
    }

    companion object {
        /** 最近一次登记的 VOD 播放列表地址，供播放器 seek 预热使用 */
        @Volatile
        var lastPlaylistUrl: String? = null
            private set

        private const val MAX_REDIRECTS = 128
        private const val MAX_PLAYLIST_BYTES = 4 * 1024 * 1024
        private const val MAX_SEGMENT_BYTES = 16 * 1024 * 1024
    }
}

@UnstableApi
class PrefetchingDataSourceFactory(
    private val upstream: DataSource.Factory,
    private val prefetcher: SegmentPrefetcher,
    private val context: SegmentPrefetcher.Context
) : DataSource.Factory {
    override fun createDataSource(): DataSource =
        PrefetchingDataSource(upstream.createDataSource(), prefetcher, context)
}
