package com.libretv.mobile.net

import android.webkit.WebResourceResponse
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.ByteArrayInputStream
import java.io.InterruptedIOException

/**
 * 海报/封面图片的原生缓存代理。
 *
 * WebView 自身按 HTTP 缓存头缓存，但很多图床返回 no-cache 或根本不带缓存头，
 * 来回滚动首页会反复下载同一张海报（这是"卡"的主要来源之一）。
 *
 * 这里把 http(s) 图片请求统一交给带 32MB 磁盘缓存的 OkHttp 客户端：
 *  - OkHttp 依据服务端 Cache-Control / ETag 复用响应，命中缓存零网络；
 *  - shouldInterceptRequest 在 WebView 的 IO 线程执行，同步调用不会卡 UI。
 *
 * 仅处理图片：其余请求返回 null，交回 WebView / WebViewAssetLoader 正常处理。
 */
object ImageFetcher {

    internal const val MAX_IMAGE_BYTES = 8 * 1024 * 1024

    private val imageExtensions = listOf(".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif")

    /** 扩展名或 WebView 的 Accept 头识别图片；无扩展名的图床地址也必须执行策略。 */
    fun isCacheableImage(url: String, accept: String? = null): Boolean {
        if (!url.startsWith("http://", ignoreCase = true) &&
            !url.startsWith("https://", ignoreCase = true)) return false
        val parsed = url.toHttpUrlOrNull()
        // 仅跳过真正的内置资源域，不能让 query/path 中的同名文本绕过代理。
        if (parsed?.host == "appassets.androidplatform.net") return false
        val path = (parsed?.encodedPath ?: url.substringBefore('?').substringBefore('#')).lowercase()
        return imageExtensions.any { path.endsWith(it) } ||
            accept?.split(',')?.any { it.trim().startsWith("image/", ignoreCase = true) } == true
    }

    /**
     * 同步取图片字节；所有失败都返回显式响应，不能让 WebView 重新解析 DNS/重定向绕过策略。
     * 超限/超时/策略拒绝分别返回 413/504/403。
     * 返回体带 Content-Type 与 Cache-Control，WebView 也会据此做内存缓存。
     */
    fun fetch(url: String, referer: String?): WebResourceResponse {
        return try {
            val requestBuilder = okhttp3.Request.Builder()
                .url(NetworkPolicy.checkedUrl(url))
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) LibreTV"
                )
                .header("Accept", "image/avif,image/webp,image/*,*/*;q=0.8")
            // 部分图床防盗链：带上页面来源
            if (!referer.isNullOrBlank()) requestBuilder.header("Referer", referer)

            BoundedHttp.execute(Http.client, requestBuilder.build(), 15000) { response, operation ->
                if (!response.isSuccessful) throw Http.HttpError("HTTP ${response.code}")
                val bytes = operation.readBytes(response, MAX_IMAGE_BYTES)
                if (bytes.isEmpty()) throw Http.HttpError("空图片响应")
                val mime = response.body?.contentType()?.let { "${it.type}/${it.subtype}" } ?: guessMime(url)
                WebResourceResponse(
                    mime,
                    "UTF-8",
                    200,
                    "OK",
                    mapOf(
                        "Access-Control-Allow-Origin" to "*",
                        "Cache-Control" to "public, max-age=86400"
                    ),
                    ByteArrayInputStream(bytes)
                )
            }
        } catch (_: NetworkPolicyException) {
            rejected(403, "Forbidden")
        } catch (_: BodyLimitException) {
            rejected(413, "Content Too Large")
        } catch (_: InterruptedIOException) {
            rejected(504, "Gateway Timeout")
        } catch (_: Exception) {
            rejected(502, "Bad Gateway")
        }
    }

    private fun rejected(status: Int, reason: String): WebResourceResponse = WebResourceResponse(
        "text/plain",
        "UTF-8",
        status,
        reason,
        mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream(ByteArray(0))
    )

    private fun guessMime(url: String): String {
        val path = url.substringBefore('?').lowercase()
        return when {
            path.endsWith(".png") -> "image/png"
            path.endsWith(".webp") -> "image/webp"
            path.endsWith(".gif") -> "image/gif"
            path.endsWith(".bmp") -> "image/bmp"
            path.endsWith(".avif") -> "image/avif"
            else -> "image/jpeg"
        }
    }
}
