package com.libretv.mobile.update

import com.libretv.mobile.net.Http
import com.libretv.mobile.net.NetworkPolicy
import okhttp3.Call
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.TimeUnit

/** The only update transport: no LAN grants, fixed DNS policy, HTTPS checked before every hop. */
internal object UpdateHttp {
    fun newCall(url: String, timeoutMs: Long): Call {
        val checked = UpdateUrls.checked(url)
        val client = Http.client.newBuilder()
            .cache(null)
            .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .addInterceptor { chain ->
                // Defense against rewrites as well as fragments introduced by relative redirects.
                UpdateUrls.checked(chain.request().url.toString())
                chain.proceed(chain.request())
            }
            .build()
        val factory = NetworkPolicy.callFactory(client, localNetworkOrigin = null,
            onOriginChange = { _, to -> UpdateUrls.checked(to) })
        return factory.newCall(Request.Builder().url(checked)
            .header("Accept-Encoding", "identity")
            .header("Cache-Control", "no-store")
            .build())
    }

    fun <T> consume(call: Call, block: (Response) -> T): T {
        try {
            return call.execute().use { response ->
                try {
                    require(response.code == 200) { "更新服务器返回 HTTP ${response.code}，需要完整的 200 响应" }
                    val encoding = response.header("Content-Encoding")
                    require(encoding == null || encoding.equals("identity", ignoreCase = true)) {
                        "更新服务器必须返回未压缩的原始文件"
                    }
                    require(response.body != null) { "更新服务器返回空响应" }
                    block(response)
                } catch (failure: Throwable) {
                    // Cancel before close so a rejected response cannot drain an unbounded body.
                    call.cancel()
                    throw failure
                }
            }
        } catch (failure: Throwable) {
            call.cancel()
            throw failure
        }
    }

    fun manifestBytes(response: Response, checkActive: () -> Unit): ByteArray {
        val max = UpdateManifestParser.MAX_MANIFEST_BYTES
        val body = response.body ?: throw IOException("更新清单为空")
        val declared = contentLength(response)
        require((declared == null || declared <= max) && body.contentLength() <= max) {
            "更新清单超过 256 KiB 限制"
        }
        val output = ByteArrayOutputStream(8192)
        val input = body.byteStream()
        val buffer = ByteArray(8192)
        while (true) {
            checkActive()
            val read = input.read(buffer, 0, minOf(buffer.size, max - output.size() + 1))
            checkActive()
            if (read == -1) break
            if (read == 0) continue
            require(read <= max - output.size()) { "更新清单超过 256 KiB 限制" }
            output.write(buffer, 0, read)
        }
        val bytes = output.toByteArray()
        require(declared == null || declared == bytes.size.toLong()) { "更新清单响应不完整" }
        return bytes
    }

    fun contentLength(response: Response): Long? {
        val values = response.headers.values("Content-Length")
        if (values.isEmpty()) return null
        require(values.size == 1 && values[0].isNotEmpty() && values[0].all { it in '0'..'9' }) {
            "更新服务器 Content-Length 无效"
        }
        return values[0].toLongOrNull() ?: throw IllegalArgumentException("更新服务器 Content-Length 超出范围")
    }
}
