package com.libretv.mobile.net

import android.content.Context
import com.libretv.mobile.model.SourceHeaders
import okhttp3.Call
import okhttp3.Cache
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Interceptor
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import java.io.IOException
import java.io.InterruptedIOException
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * HTTP 基础设施 —— 与桌面端 src/main/http.ts + cms.ts 等价。
 * 统一 OkHttp 客户端（连接池复用），自动带 Referer/UA。
 */
object Http {

    /** 全局共享连接池：CMS 请求、音源清单、直播列表复用 TCP/TLS，少一次握手 */
    private val connectionPool = ConnectionPool(16, 5, TimeUnit.MINUTES)

    /** 磁盘缓存（响应体，遵循服务端 Cache-Control）；由 App.onCreate 注入缓存目录 */
    @Volatile
    private var diskCache: Cache? = null

    /** 初始化磁盘缓存；重复调用无副作用 */
    fun initCache(context: Context) {
        if (diskCache != null) return
        try {
            val directory = File(context.cacheDir, "http-cache")
            diskCache = Cache(directory, 32L * 1024 * 1024)
            rebuildClient()
        } catch (_: Exception) {
            /* 缓存目录不可用时退化为纯内存缓存，不影响功能 */
        }
    }

    /** 清空磁盘缓存（设置里的「清理缓存」入口可调用） */
    fun clearCache() {
        try {
            diskCache?.evictAll()
        } catch (_: Exception) {
            /* ignore */
        }
    }

    // Large IPTV/subscription lists share getText with CMS metadata.
    internal const val MAX_TEXT_BYTES = 32 * 1024 * 1024

    @Volatile
    var client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .followRedirects(false)
        .connectionPool(connectionPool)
        .build()

    /** 注入磁盘缓存后重建客户端（保留连接池，避免已有连接被丢弃） */
    private fun rebuildClient() {
        client = client.newBuilder()
            // 图床常缺少 Cache-Control：给图片响应补上可缓存头，让磁盘缓存真正生效
            .addNetworkInterceptor(imageCacheHeaderInterceptor())
            .apply { diskCache?.let { cache(it) } }
            .build()
    }

    /** 仅对图片响应补充可缓存头；CMS JSON 等动态响应保持原样，避免缓存到过期内容 */
    private fun imageCacheHeaderInterceptor(): Interceptor = Interceptor { chain ->
        val response = chain.proceed(chain.request())
        val contentType = response.header("Content-Type") ?: ""
        if (!contentType.startsWith("image/") || response.header("Cache-Control") != null) {
            return@Interceptor response
        }
        response.newBuilder()
            .header("Cache-Control", "public, max-age=86400")
            .build()
    }

    class HttpError(message: String) : IOException(message)

    /** 按源配置构造请求头 */
    fun headersOf(sourceHeaders: SourceHeaders?, defaultUa: String): Map<String, String> {
        val headers = mutableMapOf(
            "User-Agent" to (sourceHeaders?.userAgent ?: defaultUa),
            "Accept" to "application/json, text/plain, */*"
        )
        sourceHeaders?.referer?.let { headers["Referer"] = it }
        return headers
    }

    /** Lazy policy-enforcing factory for media, prefetch and downloads. */
    fun callFactory(localNetworkOrigin: String? = null): Call.Factory =
        NetworkPolicy.callFactory(client, localNetworkOrigin)

    fun callFactory(grant: NetworkPolicy.LocalNetworkGrant): Call.Factory =
        NetworkPolicy.callFactory(client, grant)

    data class TextResponse(val text: String, val localNetworkOrigin: String?)

    /** GET 文本（json / IPTV / 订阅）；超限或非 2xx 抛错，不返回截断内容。 */
    fun getText(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 10000,
        localNetworkOrigin: String? = null
    ): String = getText(callFactory(localNetworkOrigin), url, headers, timeoutMs)

    fun getText(
        grant: NetworkPolicy.LocalNetworkGrant,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 10000
    ): String = getText(callFactory(grant), url, headers, timeoutMs)

    fun getText(
        factory: Call.Factory,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 10000
    ): String = requestText(factory, getRequest(url, headers), timeoutMs, MAX_TEXT_BYTES)

    fun getTextWithOrigin(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 10000,
        localNetworkOrigin: String? = null
    ): TextResponse = getTextWithOrigin(callFactory(localNetworkOrigin), url, headers, timeoutMs)

    fun getTextWithOrigin(
        grant: NetworkPolicy.LocalNetworkGrant,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 10000
    ): TextResponse = getTextWithOrigin(callFactory(grant), url, headers, timeoutMs)

    fun getTextWithOrigin(
        factory: Call.Factory,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 10000
    ): TextResponse = readBody(factory, getRequest(url, headers), timeoutMs, MAX_TEXT_BYTES) { bytes, body, response ->
        TextResponse(decodeText(bytes, body), NetworkPolicy.responseLocalNetworkOrigin(response))
    }

    /** Buffered request text, including form POST replies; callers may select a smaller byte budget. */
    fun requestText(
        request: Request,
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024,
        localNetworkOrigin: String? = null
    ): String = requestText(callFactory(localNetworkOrigin), request, timeoutMs, maxBytes)

    fun requestText(
        grant: NetworkPolicy.LocalNetworkGrant,
        request: Request,
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024
    ): String = requestText(callFactory(grant), request, timeoutMs, maxBytes)

    fun requestText(
        factory: Call.Factory,
        request: Request,
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024
    ): String = readBody(factory, request, timeoutMs, maxBytes) { bytes, body, _ -> decodeText(bytes, body) }

    private fun decodeText(bytes: ByteArray, body: ResponseBody): String =
        // Preserve OkHttp's declared-charset and BOM handling after a bounded byte read.
        bytes.toResponseBody(body.contentType()).use { it.string() }

    /** GET 文本（带最大字节数限制），用于自定义音源清单；保持原有 UTF-8 解码。 */
    fun getTextLimited(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 5 * 1024 * 1024,
        localNetworkOrigin: String? = null
    ): String = getTextLimited(callFactory(localNetworkOrigin), url, headers, timeoutMs, maxBytes)

    fun getTextLimited(
        grant: NetworkPolicy.LocalNetworkGrant,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 5 * 1024 * 1024
    ): String = getTextLimited(callFactory(grant), url, headers, timeoutMs, maxBytes)

    fun getTextLimited(
        factory: Call.Factory,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 5 * 1024 * 1024
    ): String = String(getBytes(factory, url, headers, timeoutMs, maxBytes), Charsets.UTF_8)

    /** GET 原始字节（带最大长度限制），用于 HTML 播放页解析 / 音源清单。 */
    fun getBytes(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024,
        localNetworkOrigin: String? = null
    ): ByteArray = getBytes(callFactory(localNetworkOrigin), url, headers, timeoutMs, maxBytes)

    fun getBytes(
        grant: NetworkPolicy.LocalNetworkGrant,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024
    ): ByteArray = getBytes(callFactory(grant), url, headers, timeoutMs, maxBytes)

    fun getBytes(
        factory: Call.Factory,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024
    ): ByteArray = readBody(factory, getRequest(url, headers), timeoutMs, maxBytes) { bytes, _, _ -> bytes }

    data class BinaryResponse(
        val bytes: ByteArray,
        val code: Int,
        val headers: Map<String, String>
    ) {
        fun header(name: String): String? =
            headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
    }

    /**
     * Bounded binary GET that also exposes response headers (e.g. `encrypted: 1`).
     * Still goes through NetworkPolicy: public HTTPS only, no redirect bypass.
     */
    fun getBinaryResponse(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024,
        allowedStatuses: Set<Int> = emptySet()
    ): BinaryResponse = binaryResponse(getRequest(url, headers), timeoutMs, maxBytes, allowedStatuses)

    /**
     * Bounded empty-body POST used by the app-level anonymous session endpoint.
     * Same NetworkPolicy and response limits as [getBinaryResponse].
     */
    fun postBinaryResponse(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 15000,
        maxBytes: Int = 2 * 1024 * 1024,
        allowedStatuses: Set<Int> = emptySet()
    ): BinaryResponse = binaryResponse(postRequest(url, headers), timeoutMs, maxBytes, allowedStatuses)

    private fun binaryResponse(
        request: Request,
        timeoutMs: Int,
        maxBytes: Int,
        allowedStatuses: Set<Int>
    ): BinaryResponse = BoundedHttp.execute(callFactory(), request, timeoutMs) { response, operation ->
        if (!response.isSuccessful && response.code !in allowedStatuses) {
            throw HttpError("HTTP ${response.code}")
        }
        if (response.body == null) throw HttpError("空响应")
        BinaryResponse(
            bytes = operation.readBytes(response, maxBytes),
            code = response.code,
            headers = response.headers.names().associateWith { response.headers[it] ?: "" }
        )
    }

    private fun getRequest(url: String, headers: Map<String, String>): Request = Request.Builder()
        .url(NetworkPolicy.checkedUrl(url))
        .apply { headers.forEach { (k, v) -> addHeader(k, v) } }
        .build()

    private fun postRequest(url: String, headers: Map<String, String>): Request = Request.Builder()
        .url(NetworkPolicy.checkedUrl(url))
        .apply { headers.forEach { (k, v) -> addHeader(k, v) } }
        .post(ByteArray(0).toRequestBody(null))
        .build()

    private fun <T> readBody(
        factory: Call.Factory,
        request: Request,
        timeoutMs: Int,
        maxBytes: Int,
        decode: (ByteArray, ResponseBody, okhttp3.Response) -> T
    ): T {
        require(maxBytes >= 0) { "maxBytes 必须为非负数" }
        return BoundedHttp.execute(factory, request, timeoutMs) { response, operation ->
            // Error bodies are deliberately never buffered (zero bytes); execute cancels before close.
            if (!response.isSuccessful) throw HttpError("HTTP ${response.code}")
            val body = response.body ?: throw HttpError("空响应")
            decode(operation.readBytes(response, maxBytes), body, response)
        }
    }

    /** HEAD 探测连通性（测活）；任意 HTTP 状态都说明网络连通。 */
    fun ping(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 8000,
        localNetworkOrigin: String? = null
    ): Long = ping(callFactory(localNetworkOrigin), url, headers, timeoutMs)

    fun ping(
        grant: NetworkPolicy.LocalNetworkGrant,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 8000
    ): Long = ping(callFactory(grant), url, headers, timeoutMs)

    fun ping(
        factory: Call.Factory,
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 8000
    ): Long {
        val started = System.nanoTime()
        val request = getRequest(url, headers).newBuilder().head().build()
        try {
            return BoundedHttp.execute(factory, request, timeoutMs) { _, _ ->
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)
            }
        } catch (e: InterruptedIOException) {
            throw e
        } catch (e: NetworkPolicyException) {
            throw e
        } catch (e: Exception) {
            throw HttpError(e.message ?: "连接失败")
        }
    }
}
