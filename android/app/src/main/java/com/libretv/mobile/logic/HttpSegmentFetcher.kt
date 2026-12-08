package com.libretv.mobile.logic

import com.libretv.mobile.net.MediaHttp
import okhttp3.Call
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.IOException

/** Shared policy session and connection pool; seek/revocation can interrupt an active body read. */
class HttpSegmentFetcher(
    private val maxSegmentBytes: Int = 16 * 1024 * 1024,
    private val publicFactory: Call.Factory = MediaHttp.callFactory()
) {
    /** 播放列表预热需要最终 URL 作为相对地址基准。 */
    data class Fetched(val body: ByteArray, val finalUrl: String)

    /** Disk mode: one policy-guarded HTTP body, shared with foreground readers as bytes arrive. */
    fun stream(
        url: String,
        ctx: SegmentPrefetcher.Context,
        task: SegmentPrefetcher.Task,
        download: VideoSegmentCache.Download
    ) {
        if (task.cancelled) throw IOException("分片请求已取消")
        val request = Request.Builder().url(url)
            .header("User-Agent", ctx.userAgent).header("Accept", "*/*")
            .apply { ctx.referer?.let { header("Referer", it) } }.build()
        val call = (ctx.networkSession ?: publicFactory).newCall(request)
        task.cancelAction = { call.cancel() }
        try {
            if (task.cancelled) throw IOException("分片请求已取消")
            call.execute().use { response ->
                // A partial response must never masquerade as a whole cached resource.
                if (response.code != 200 || response.header("Content-Range") != null) {
                    throw IOException("分片响应不是完整资源：${response.code}")
                }
                val body = response.body ?: throw IOException("分片响应为空")
                download.response(response.request.url.toString(), response.headers.toMultimap(), body.contentLength())
                val buffer = ByteArray(64 * 1024)
                body.byteStream().use { input ->
                    while (true) {
                        if (task.cancelled) throw IOException("分片请求已取消")
                        val read = input.read(buffer)
                        if (read == -1) break
                        if (read > 0) download.append(buffer, 0, read)
                    }
                }
            }
        } catch (failure: Exception) {
            call.cancel()
            throw if (failure is IOException) failure else IOException(failure)
        } finally {
            task.cancelAction = null
        }
    }

    fun fetch(url: String, ctx: SegmentPrefetcher.Context, task: SegmentPrefetcher.Task): ByteArray? =
        fetchResult(url, ctx, task)?.body

    fun fetchResult(
        url: String,
        ctx: SegmentPrefetcher.Context,
        task: SegmentPrefetcher.Task
    ): Fetched? {
        if (task.cancelled) return null
        var call: Call? = null
        return try {
            val request = Request.Builder()
                .url(url)
                .header("User-Agent", ctx.userAgent)
                .header("Accept", "*/*")
                .apply { ctx.referer?.let { header("Referer", it) } }
                .build()
            val activeCall = (ctx.networkSession ?: publicFactory).newCall(request)
            call = activeCall
            task.cancelAction = { activeCall.cancel() }
            if (task.cancelled) return null
            activeCall.execute().use { response ->
                if (!response.isSuccessful) {
                    activeCall.cancel()
                    return null
                }
                val body = response.body ?: return null
                val declared = body.contentLength()
                if (declared > maxSegmentBytes) {
                    activeCall.cancel()
                    return null
                }
                val out = ByteArrayOutputStream(if (declared in 1..maxSegmentBytes) declared.toInt() else 64 * 1024)
                val buffer = ByteArray(64 * 1024)
                val input = body.byteStream()
                var total = 0
                while (true) {
                    if (task.cancelled) return null
                    val wanted = minOf(buffer.size, maxSegmentBytes - total + 1)
                    val read = input.read(buffer, 0, wanted)
                    if (read == -1) break
                    if (read == 0) continue
                    if (read > maxSegmentBytes - total) {
                        activeCall.cancel()
                        return null
                    }
                    total += read
                    out.write(buffer, 0, read)
                }
                if (task.cancelled) return null
                Fetched(out.toByteArray(), response.request.url.toString())
            }
        } catch (_: Exception) {
            call?.cancel()
            null
        } finally {
            if (task.cancelled) call?.cancel()
            task.cancelAction = null
        }
    }
}
