package com.libretv.mobile.net

import com.libretv.mobile.model.DiscoveredRoute
import com.libretv.mobile.model.RouteDiscoveryError
import com.libretv.mobile.model.RouteDiscoveryResult
import okhttp3.Request
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.GeneralSecurityException
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.SSLException

/** Explicit metadata discovery for dyxia sources. Returned hosts are never contacted here. */
object DyxiaDiscovery {
    const val UNSUPPORTED_MESSAGE = "此源仅支持线路发现，影片检索与播放接口尚未接入"
    const val MAX_DISCOVERED_ROUTES = 128
    const val MAX_BOOTSTRAP_BYTES = 256 * 1024
    const val MAX_RECORDS = 256
    const val MAX_TXT_VALUE_LENGTH = 16 * 1024
    const val MAX_TXT_CHUNKS = 64

    val TXT_DOMAINS = listOf("v.dsmovie2019.tv", "v.kekedh.com", "v.ddushe.com")
    val HTTP_BOOTSTRAPS = listOf(
        "https://103.147.224.35:51410/dns-query?name=vod",
        "https://103.194.185.51:51410/dns-query?name=vod"
    )

    // libjake.so ARM64 data offsets 0x21d0 + 0x2170; IV 0x2140; APK 3.5.0.
    // These constants only decode discovery metadata and do not authenticate it.
    private val KEY = hex("6630633962623732396339333961333530623565353630343966643536326663")
    private val IV = hex("64393662323132333338656337373563")

    internal interface Transport {
        fun txt(domain: String, timeoutMs: Int): List<List<String>>
        fun json(url: String, timeoutMs: Int): List<List<String>>
    }

    internal class DohTransport(
        private val binaryLookup: (String, Int) -> ByteArray = { url, timeoutMs ->
            Http.getBytes(url, mapOf("Accept" to "application/dns-message"), timeoutMs, 65_535)
        },
        private val jsonLookup: (String, Int) -> String = { url, timeoutMs ->
            val request = Request.Builder()
                .url(url)
                .header("Accept", "application/dns-json, application/json")
                .build()
            Http.requestText(request, timeoutMs, MAX_BOOTSTRAP_BYTES)
        }
    ) : Transport {
        override fun txt(domain: String, timeoutMs: Int): List<List<String>> {
            require(domain in TXT_DOMAINS) { "未知的线路引导域名" }
            val query = DnsTxt.query(domain).toByteString().base64Url().trimEnd('=')
            val started = System.nanoTime()
            val failures = mutableListOf<String>()
            val lookups = listOf<Pair<String, (Int) -> List<List<String>>>>(
                "AliDNS" to { budget ->
                    DnsTxt.records(binaryLookup("https://dns.alidns.com/dns-query?dns=$query", budget), domain)
                },
                "Google DNS" to { budget ->
                    json("https://dns.google/resolve?name=$domain&type=TXT", budget)
                }
            )
            for ((index, lookup) in lookups.withIndex()) {
                if (Thread.currentThread().isInterrupted) throw DiscoveryCancelledException()
                val remaining = timeoutMs - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)
                if (remaining <= 0) throw SocketTimeoutException()
                // Reserve time for the other fixed resolver instead of spending the whole
                // refresh budget on one provider. No renderer/response can choose a resolver.
                val budget = (remaining / (lookups.size - index)).coerceAtLeast(1).toInt()
                try {
                    val records = lookup.second(budget)
                    if (decodeRecords(records).routes.isEmpty()) throw IllegalArgumentException("未返回有效线路")
                    return records
                } catch (failure: Exception) {
                    if (Thread.currentThread().isInterrupted) throw DiscoveryCancelledException()
                    failures += "${lookup.first}：${safeError(failure)}"
                }
            }
            throw TxtLookupException(failures.joinToString("；"))
        }

        override fun json(url: String, timeoutMs: Int): List<List<String>> = parseDohJson(jsonLookup(url, timeoutMs))
    }

    private class TxtLookupException(val diagnostic: String) : java.io.IOException()

    private data class Job(val source: String, val run: () -> List<List<String>>)
    private data class JobResult(
        val source: String,
        val records: List<List<String>> = emptyList(),
        val error: String? = null
    )

    private class DiscoveryCancelledException : InterruptedIOException("线路发现已取消")

    private fun checkCancelled(isCancelled: () -> Boolean) {
        if (isCancelled()) throw DiscoveryCancelledException()
    }

    /** Public native bridge entry point: explicit refresh only, with caller-owned cancellation. */
    fun discover(
        timeoutMs: Int = 10_000,
        isCancelled: () -> Boolean = { Thread.currentThread().isInterrupted }
    ): RouteDiscoveryResult = discoverDyxiaRoutes(timeoutMs, DohTransport(), isCancelled)

    /** Run only on explicit user refresh. The caller owns any source/revision freshness check. */
    internal fun discoverDyxiaRoutes(
        timeoutMs: Int = 10_000,
        transport: Transport = DohTransport(),
        isCancelled: () -> Boolean = { Thread.currentThread().isInterrupted }
    ): RouteDiscoveryResult {
        val budget = timeoutMs.coerceIn(1, 15_000)
        val jobs = TXT_DOMAINS.map { domain -> Job(domain) {
            checkCancelled(isCancelled)
            transport.txt(domain, budget).also { checkCancelled(isCancelled) }
        } } +
            HTTP_BOOTSTRAPS.map { url -> Job(url) {
                checkCancelled(isCancelled)
                transport.json(url, budget).also { checkCancelled(isCancelled) }
            } }
        val executor = Executors.newFixedThreadPool(jobs.size.coerceAtMost(5)) { task ->
            Thread(task, "dyxia-discovery").apply { isDaemon = true }
        }
        val futures = mutableListOf<Future<JobResult>>()
        val started = System.nanoTime()
        try {
            jobs.forEach { job ->
                futures += executor.submit(Callable {
                    try {
                        JobResult(job.source, job.run())
                    } catch (cancelled: DiscoveryCancelledException) {
                        throw cancelled
                    } catch (failure: Throwable) {
                        JobResult(job.source, error = safeError(failure))
                    }
                })
            }
            val results = arrayOfNulls<JobResult>(futures.size)
            var deadlineReached = false
            for ((index, future) in futures.withIndex()) {
                checkCancelled(isCancelled)
                if (deadlineReached) break
                val remaining = budget - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)
                if (remaining <= 0L) {
                    deadlineReached = true
                    break
                }
                try {
                    results[index] = future.get(remaining, TimeUnit.MILLISECONDS)
                    checkCancelled(isCancelled)
                } catch (_: java.util.concurrent.TimeoutException) {
                    deadlineReached = true
                } catch (_: InterruptedException) {
                    futures.forEach { it.cancel(true) }
                    Thread.currentThread().interrupt()
                    throw InterruptedIOException("线路发现已取消")
                } catch (failure: java.util.concurrent.ExecutionException) {
                    val cause = failure.cause
                    if (cause is DiscoveryCancelledException) throw cause
                    results[index] = JobResult(jobs[index].source, error = safeError(cause))
                }
            }
            if (deadlineReached) {
                for ((index, future) in futures.withIndex()) {
                    if (results[index] != null) continue
                    if (future.isDone) {
                        try {
                            results[index] = future.get(0L, TimeUnit.MILLISECONDS)
                        } catch (failure: java.util.concurrent.ExecutionException) {
                            val cause = failure.cause
                            if (cause is DiscoveryCancelledException) throw cause
                            results[index] = JobResult(jobs[index].source, error = safeError(cause))
                        } catch (_: Exception) {
                            results[index] = JobResult(jobs[index].source, error = "引导请求超时")
                        }
                    } else {
                        future.cancel(true)
                        results[index] = JobResult(jobs[index].source, error = "引导请求超时")
                    }
                }
            }
            checkCancelled(isCancelled)
            return merge(results.filterNotNull())
        } finally {
            futures.forEach { if (!it.isDone) it.cancel(true) }
            executor.shutdownNow()
        }
    }

    private fun merge(results: List<JobResult>): RouteDiscoveryResult {
        val routes = LinkedHashMap<String, DiscoveredRoute>()
        val errors = mutableListOf<RouteDiscoveryError>()
        for (result in results) {
            result.error?.let { errors += RouteDiscoveryError(result.source, it) }
            if (result.error == null) {
                val decoded = try {
                    decodeRecords(result.records)
                } catch (failure: Exception) {
                    errors += RouteDiscoveryError(result.source, safeError(failure))
                    null
                }
                if (decoded != null) {
                    if (decoded.rejected > 0) {
                        errors += RouteDiscoveryError(result.source, "${decoded.rejected} 条线路记录校验失败")
                    }
                    if (decoded.routes.isEmpty() && decoded.rejected == 0) {
                        errors += RouteDiscoveryError(result.source, "未返回线路")
                    }
                    for (route in decoded.routes) {
                        val previous = routes[route.id]
                        if (previous != null && previous != route) {
                            throw IllegalArgumentException("引导源返回同 ID 的冲突线路，请稍后重新获取")
                        }
                        routes[route.id] = route
                        if (routes.size > MAX_DISCOVERED_ROUTES) {
                            throw IllegalArgumentException("发现线路数量超限")
                        }
                    }
                }
            }
        }
        return RouteDiscoveryResult(routes.values.toList(), System.currentTimeMillis(), errors)
    }

    internal data class DecodedRecords(val routes: List<DiscoveredRoute>, val rejected: Int)

    /** Pure record decoder, kept injectable for offline tests. */
    internal fun decodeRecords(records: List<List<String>>): DecodedRecords {
        if (records.size > MAX_RECORDS) throw IllegalArgumentException("TXT 记录过多")
        val routes = mutableListOf<DiscoveredRoute>()
        var rejected = 0
        var totalBytes = 0
        var recordCount = 0
        for (chunks in records) {
            if (chunks.size > MAX_TXT_CHUNKS) throw IllegalArgumentException("TXT 片段过多")
            var recordBytes = 0
            for (chunk in chunks) recordBytes += chunk.toByteArray(Charsets.UTF_8).size
            totalBytes += recordBytes
            if (totalBytes > MAX_BOOTSTRAP_BYTES) throw IllegalArgumentException("TXT 响应超限")
            val before = routes.size
            val pieces = chunks.flatMap { chunk ->
                if (chunk.isBlank()) emptyList() else chunk.trim().split(Regex("\\s+"))
            }
            recordCount += pieces.size
            if (recordCount > MAX_RECORDS) throw IllegalArgumentException("TXT 响应超限")
            for (piece in pieces) {
                try { routes += decodeRouteRecord(piece) } catch (_: Exception) { rejected++ }
            }
            // Resolvers may split one ciphertext into character-strings, or wrap it with spaces.
            // Joining is only attempted when no independent ciphertext in this TXT value worked.
            if (routes.size == before && pieces.isNotEmpty() &&
                (chunks.size > 1 || chunks.any { it.any(Char::isWhitespace) })) {
                try {
                    routes += decodeRouteRecord(chunks.joinToString(""))
                    rejected -= pieces.size
                } catch (_: Exception) { /* malformed data stays rejected */ }
            }
        }
        return DecodedRecords(routes, rejected)
    }

    internal fun decodeRouteRecord(token: String): DiscoveredRoute {
        if (token.length > 4096) throw IllegalArgumentException("线路密文过长")
        val encoded = token.replace(Regex("\\s+"), "")
        if (encoded.isEmpty() || encoded.length % 4 != 0 ||
            !Regex("^[A-Za-z0-9+/]+={0,2}$").matches(encoded)) {
            throw IllegalArgumentException("线路密文不是有效 Base64")
        }
        val bytes = decodeBase64(encoded)
        if (bytes.isEmpty() || bytes.size % 16 != 0 || encodeBase64(bytes) != encoded) {
            throw IllegalArgumentException("线路密文长度无效")
        }
        val decoded = try {
            val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(KEY, "AES"), IvParameterSpec(IV))
            cipher.doFinal(bytes)
        } catch (failure: GeneralSecurityException) {
            throw IllegalArgumentException("线路密文无效", failure)
        }
        val text = try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(decoded)).toString()
        } catch (failure: Exception) {
            throw IllegalArgumentException("线路文本无效", failure)
        }
        return parseDiscoveredRoute(text)
    }

    internal fun parseDiscoveredRoute(value: String): DiscoveredRoute {
        if (value.length > 2048 || value.any { it.code in 0..31 || it.code == 127 }) {
            throw IllegalArgumentException("线路记录无效")
        }
        val fields = value.split(",")
        if (fields.size != 4 || !isValidRouteId(fields[0]) || fields[1].isEmpty() ||
            fields[1].length > 120 || fields[1] != fields[1].trim()) {
            throw IllegalArgumentException("线路字段无效")
        }
        return DiscoveredRoute(fields[0], fields[1], routeOrigin(fields[2]), routeOrigin(fields[3]))
    }

    internal fun isValidRouteId(value: String): Boolean = Regex("^[A-Za-z0-9_-]{1,64}$").matches(value)

    internal fun parseTxtData(value: Any?): List<String> {
        if (value !is String || value.length > MAX_TXT_VALUE_LENGTH) {
            throw IllegalArgumentException("TXT 内容无效")
        }
        val text = value.trim()
        if (text.isEmpty()) return emptyList()
        if (!text.startsWith('"')) return text.split(Regex("\\s+")).filter { it.isNotEmpty() }
        val chunks = mutableListOf<String>()
        var rest = text
        while (rest.isNotEmpty()) {
            if (!rest.startsWith('"')) throw IllegalArgumentException("TXT 引号格式无效")
            var index = 1
            var escaped = false
            while (index < rest.length) {
                val ch = rest[index]
                if (!escaped && ch == '"') break
                if (!escaped && ch == '\\') escaped = true else escaped = false
                index++
            }
            if (index >= rest.length) throw IllegalArgumentException("TXT 引号格式无效")
            val literal = rest.substring(0, index + 1)
            val parsed = try { JSONArray("[$literal]").getString(0) } catch (_: Exception) {
                throw IllegalArgumentException("TXT 引号格式无效")
            }
            chunks += parsed
            if (chunks.size > MAX_TXT_CHUNKS) throw IllegalArgumentException("TXT 片段过多")
            rest = rest.substring(index + 1).trim()
        }
        return chunks
    }

    internal fun parseDohJson(text: String): List<List<String>> {
        val root = try { JSONObject(text) } catch (failure: Exception) {
            throw IllegalArgumentException("引导响应无效", failure)
        }
        val status = root.opt("Status") as? Number
        val answers = root.optJSONArray("Answer")
        if (status?.toInt() != 0 || answers == null || answers.length() > MAX_RECORDS) {
            throw IllegalArgumentException("引导响应状态或记录数量无效")
        }
        val records = mutableListOf<List<String>>()
        for (index in 0 until answers.length()) {
            val record = answers.optJSONObject(index) ?: continue
            if ((record.opt("type") as? Number)?.toInt() != 16) continue
            records += parseTxtData(record.opt("data"))
        }
        return records
    }

    private fun routeOrigin(value: String): String {
        if (value.isEmpty() || value.length > 512 || value.any { it.isWhitespace() || it in "\\%@?#" }) {
            throw IllegalArgumentException("线路地址无效")
        }
        val raw = if (value.startsWith("https://")) value.substring(8) else value
        val match = Regex("^([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?$").matchEntire(raw)
            ?: throw IllegalArgumentException("线路必须是 HTTPS 主机地址")
        val host = match.groupValues[1].lowercase()
        val portText = match.groupValues[2]
        if (!host.contains('.') || host.length > 253 || host.endsWith(".localhost") ||
            host.endsWith(".local") || host.endsWith(".internal")) {
            throw IllegalArgumentException("线路主机无效")
        }
        if (host.all { it.isDigit() || it == '.' }) {
            val parts = host.split('.')
            if (parts.size != 4 || parts.any { it.isEmpty() || (it.length > 1 && it[0] == '0') ||
                        it.toIntOrNull() !in 0..255 }) throw IllegalArgumentException("线路地址必须为公共主机")
            val ip = parts.map { it.toInt() }
            if (ip[0] == 0 || ip[0] == 10 || ip[0] == 127 || ip[0] >= 224 ||
                (ip[0] == 100 && ip[1] in 64..127) || (ip[0] == 169 && ip[1] == 254) ||
                (ip[0] == 172 && ip[1] in 16..31) ||
                (ip[0] == 192 && (ip[1] == 0 || ip[1] == 168 || (ip[1] == 88 && ip[2] == 99))) ||
                (ip[0] == 198 && (ip[1] in 18..19 || (ip[1] == 51 && ip[2] == 100))) ||
                (ip[0] == 203 && ip[1] == 0 && ip[2] == 113)) {
                throw IllegalArgumentException("线路地址必须为公共主机")
            }
        } else if (host.split('.').any { label ->
                label.isEmpty() || label.length > 63 || !Regex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$").matches(label)
            }) {
            throw IllegalArgumentException("线路域名无效")
        }
        val port = portText.toIntOrNull()
        if (port != null && port == 0) throw IllegalArgumentException("线路端口无效")
        if (port != null && port > 65535) throw IllegalArgumentException("线路端口无效")
        return "https://$host${if (port != null && port != 443) ":$port" else ""}"
    }

    private fun safeError(failure: Throwable?): String {
        if (failure is TxtLookupException) return "TXT 查询失败（${failure.diagnostic}）"
        if (failure is InterruptedIOException || failure is SocketTimeoutException ||
            failure?.message?.contains("timeout", true) == true || failure?.message?.contains("超时") == true) {
            return "引导请求超时"
        }
        return when (failure) {
            is UnknownHostException -> "引导域名解析失败"
            is SSLException -> "引导 HTTPS 证书或握手失败"
            is NetworkPolicyException -> "引导地址被网络策略拒绝"
            is ConnectException -> "无法连接引导服务"
            is Http.HttpError -> "引导服务 HTTP 响应异常"
            is IllegalArgumentException -> "引导响应格式无效或没有有效线路"
            else -> "引导请求失败（网络或响应错误）"
        }
    }

    private fun hex(value: String): ByteArray {
        require(value.length % 2 == 0)
        return ByteArray(value.length / 2) { index -> value.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
    }

    private fun decodeBase64(value: String): ByteArray {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        val padding = value.count { it == '=' }
        val output = ByteArray(value.length / 4 * 3 - padding)
        var out = 0
        var index = 0
        while (index < value.length) {
            val a = alphabet.indexOf(value[index])
            val b = alphabet.indexOf(value[index + 1])
            val c = if (value[index + 2] == '=') 0 else alphabet.indexOf(value[index + 2])
            val d = if (value[index + 3] == '=') 0 else alphabet.indexOf(value[index + 3])
            if (a < 0 || b < 0 || c < 0 || d < 0 ||
                (value[index + 2] == '=' && value[index + 3] != '=') ||
                (index + 4 < value.length && (value[index + 2] == '=' || value[index + 3] == '='))) {
                throw IllegalArgumentException("线路密文不是有效 Base64")
            }
            val bits = (a shl 18) or (b shl 12) or (c shl 6) or d
            if (out < output.size) output[out++] = (bits ushr 16).toByte()
            if (out < output.size) output[out++] = (bits ushr 8).toByte()
            if (out < output.size) output[out++] = bits.toByte()
            index += 4
        }
        return output
    }

    private fun encodeBase64(value: ByteArray): String {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        val out = StringBuilder((value.size + 2) / 3 * 4)
        var index = 0
        while (index < value.size) {
            val a = value[index++].toInt() and 255
            val hasB = index < value.size
            val b = if (hasB) value[index++].toInt() and 255 else 0
            val hasC = index < value.size
            val c = if (hasC) value[index++].toInt() and 255 else 0
            out.append(alphabet[a ushr 2])
            out.append(alphabet[((a and 3) shl 4) or (b ushr 4)])
            out.append(if (hasB) alphabet[((b and 15) shl 2) or (c ushr 6)] else '=')
            out.append(if (hasC) alphabet[c and 63] else '=')
        }
        return out.toString()
    }
}
