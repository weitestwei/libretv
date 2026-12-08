package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.net.BoundedHttp
import com.libretv.mobile.net.Http
import com.libretv.mobile.net.MediaHttp
import com.libretv.mobile.net.NetworkPolicy
import com.libretv.mobile.net.NetworkPolicyException
import okhttp3.Request
import org.json.JSONObject
import java.io.InterruptedIOException

/** The effective grant is native metadata; renderer claims never authorize playback. */
data class ResolvedPlay(
    val url: String,
    val referer: String?,
    val userAgent: String,
    val kind: String,
    val localNetworkOrigin: String? = null
)

/** Playback URL resolution shared by the bridge and native automatic episode changes. */
object PlayResolver {

    fun resolve(
        url: String,
        referer: String?,
        userAgent: String?,
        settings: AppSettings,
        timeoutMs: Int = 15000,
        localNetworkOrigin: String? = null
    ): ResolvedPlay = MediaHttp.session(localNetworkOrigin).use { session ->
        resolve(url, referer, userAgent, settings, session, timeoutMs)
    }

    /** Auto-next shares the player's monotonic grant and cancellation context. */
    fun resolve(
        url: String,
        referer: String?,
        userAgent: String?,
        settings: AppSettings,
        session: MediaHttp.Session,
        timeoutMs: Int = 15000
    ): ResolvedPlay {
        if (Thread.currentThread().isInterrupted) throw InterruptedIOException("播放解析已取消")
        session.restrictTo(url)
        val ua = userAgent?.takeIf { it.isNotBlank() } ?: settings.defaultUserAgent
        val ref = referer?.takeIf { it.isNotBlank() } ?: Vod.refererFromApi(url)
        val kind = Vod.liveKind(url)
        if (kind == "hls" || kind == "flv" || isDirectMedia(url)) {
            return ResolvedPlay(url, ref, ua, kind, session.localNetworkOrigin)
        }

        return try {
            val request = Request.Builder().url(url).header("User-Agent", ua).apply {
                ref?.let { header("Referer", it) }
            }.build()
            BoundedHttp.execute(session, request, timeoutMs) { response, operation ->
                if (!response.isSuccessful) throw Http.HttpError("HTTP ${response.code}")
                if (response.body == null) throw Http.HttpError("空响应")
                val bytes = operation.readBytes(response, 2 * 1024 * 1024)
                operation.checkActive()
                val finalUrl = response.request.url.toString()
                val text = String(bytes, Charsets.UTF_8)
                session.restrictLocalNetworkOrigin(NetworkPolicy.responseLocalNetworkOrigin(response))
                val extracted = if (text.trimStart().startsWith("#EXTM3U")) null
                    else M3U8Extractor.extract(text, finalUrl)
                val target = extracted ?: finalUrl
                session.restrictTo(target)
                ResolvedPlay(
                    target, ref, ua,
                    if (extracted != null || text.trimStart().startsWith("#EXTM3U")) "hls" else "other",
                    session.localNetworkOrigin
                )
            }
        } catch (failure: NetworkPolicyException) {
            session.dropLocalNetworkGrant()
            throw failure
        } catch (failure: InterruptedIOException) {
            // Cancellation belongs to this resolver generation, not to later episodes on the session.
            throw failure
        } catch (_: Exception) {
            // The session already observes every redirect hop, including a failed next hop.
            ResolvedPlay(url, ref, ua, "other", session.localNetworkOrigin)
        }
    }

    private fun isDirectMedia(url: String): Boolean =
        Regex("\\.(?:mp4|m4v|mkv|webm|mp3|m4a|aac|ogg|wav|ts)(?:[?#]|$)", RegexOption.IGNORE_CASE)
            .containsMatchIn(url)

    fun toJson(info: ResolvedPlay): JSONObject = JSONObject().apply {
        put("url", info.url)
        info.referer?.let { put("referer", it) }
        put("userAgent", info.userAgent)
        put("kind", info.kind)
    }
}
