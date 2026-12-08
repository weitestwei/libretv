package com.libretv.mobile.net

import okhttp3.Call
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.atomic.AtomicBoolean

/** The authorization that survived the entire redirect chain, never a claim made by a server. */
class NetworkAccess internal constructor(
    val localNetworkOrigin: String?,
    internal val grant: NetworkPolicy.LocalNetworkGrant? = null
)

class NetworkPolicyException(message: String) : IOException(message)

/** HTTP(S) destinations are public unless an exact, source-issued origin was authorized. */
object NetworkPolicy {
    const val MAX_URL_LENGTH = 8192
    internal const val MAX_HEADER_COUNT = 100
    internal const val MAX_HEADER_VALUE_BYTES = 8192
    internal const val MAX_HEADER_BYTES = 32 * 1024
    internal const val MAX_REDIRECTS = 5
    private val sourceGrants = mutableMapOf<String, LocalNetworkGrant>()

    /** Caller checks the saved source revision before issuing; revoke on every scope mutation. */
    fun sourceGrant(key: String, origin: String): LocalNetworkGrant {
        val canonical = originOf(origin) ?: throw IllegalArgumentException("无效的局域网授权 origin")
        return synchronized(sourceGrants) {
            val existing = sourceGrants[key]
            if (existing != null && !existing.isRevoked && existing.origin == canonical) existing
            else {
                existing?.revoke()
                LocalNetworkGrant(canonical).also { sourceGrants[key] = it }
            }
        }
    }

    fun revokeSource(key: String) {
        synchronized(sourceGrants) { sourceGrants.remove(key)?.revoke() }
    }

    fun revokeAllSources() {
        synchronized(sourceGrants) {
            sourceGrants.values.forEach { it.revoke() }
            sourceGrants.clear()
        }
    }

    /** Parsing only; does not perform DNS or grant access to the returned origin. */
    fun originOf(url: String): String? = try {
        origin(checkedUrl(url))
    } catch (_: NetworkPolicyException) {
        null
    }

    /** Origin-change callbacks run synchronously before validating or attempting a redirect hop. */
    fun callFactory(
        client: OkHttpClient,
        localNetworkOrigin: String? = null,
        onOriginChange: ((from: String, to: String) -> Unit)? = null
    ): Call.Factory = PolicyCallFactory(client, localNetworkOrigin?.let(::LocalNetworkGrant), onOriginChange)

    fun callFactory(
        client: OkHttpClient,
        grant: LocalNetworkGrant,
        onOriginChange: ((from: String, to: String) -> Unit)? = null
    ): Call.Factory = PolicyCallFactory(client, grant, onOriginChange)

    /** Null after any origin change, including a public detour followed by a return to the source. */
    fun responseLocalNetworkOrigin(response: Response): String? {
        val access = response.request.tag(NetworkAccess::class.java) ?: return null
        return access.localNetworkOrigin.takeUnless { access.grant?.isRevoked == true }
    }

    /**
     * Issue one context per source revision and revoke it on disable/edit/delete. A bare origin
     * string cannot distinguish two sources at the same origin or revoke previously issued calls.
     * Revocation cancels registered calls, including response bodies still being consumed.
     */
    class LocalNetworkGrant(origin: String) {
        val origin: String = originOf(origin)
            ?: throw IllegalArgumentException("无效的局域网授权 origin")
        private val revoked = AtomicBoolean()
        private val calls = LinkedHashSet<Call>()
        val isRevoked: Boolean get() = revoked.get()

        fun revoke() {
            synchronized(calls) {
                revoked.set(true)
                // Cancellation and detach share a lock: a detached public redirect cannot be
                // cancelled later by a stale revocation snapshot.
                calls.toList().forEach { it.cancel() }
                calls.clear()
            }
        }

        internal fun register(call: Call) {
            synchronized(calls) {
                if (isRevoked) call.cancel() else calls.add(call)
            }
        }

        internal fun unregister(call: Call) {
            synchronized(calls) { calls.remove(call) }
        }
    }

    internal fun checkedUrl(value: String): HttpUrl {
        checkUrlText(value)
        if (!value.startsWith("http://", ignoreCase = true) &&
            !value.startsWith("https://", ignoreCase = true)) {
            throw NetworkPolicyException("仅支持 http/https 地址")
        }
        checkAuthority(value)
        val url = value.toHttpUrlOrNull() ?: throw NetworkPolicyException("URL 无效")
        checkParsedUrl(url)
        return url
    }

    internal fun redirectUrl(
        base: HttpUrl,
        location: String,
        onResolved: (HttpUrl) -> Unit = {}
    ): HttpUrl {
        checkUrlLength(location)
        val next = base.resolve(location) ?: throw NetworkPolicyException("重定向 URL 无效")
        // Notify even if strict validation rejects this known destination. No request is sent here.
        onResolved(next)
        checkUrlText(location)
        checkAuthority(location)
        checkParsedUrl(next)
        return next
    }

    private fun checkUrlLength(value: String) {
        if (value.isEmpty() || value.length > MAX_URL_LENGTH) {
            throw NetworkPolicyException("URL 无效或超过 8192 字符限制")
        }
    }

    private fun checkUrlText(value: String) {
        checkUrlLength(value)
        // OkHttp accepts browser-style whitespace/backslashes. Reject even if normalization hides them.
        if (value.any { it <= ' ' || it == '\u007f' || it == '\\' }) {
            throw NetworkPolicyException("URL 包含非法空白、控制字符或反斜杠")
        }
    }

    private fun checkAuthority(value: String) {
        val start = when {
            value.startsWith("//") -> 2
            value.startsWith("http://", ignoreCase = true) -> 7
            value.startsWith("https://", ignoreCase = true) -> 8
            else -> return
        }
        val authority = value.substring(start).takeWhile { it != '/' && it != '?' && it != '#' }
        if (authority.isEmpty()) throw NetworkPolicyException("URL 缺少主机")
        if ('@' in authority) throw NetworkPolicyException("不允许 URL 内嵌凭据")
        if (authority.startsWith("[")) {
            val literal = authority.substringAfter('[').substringBefore(']')
            if ('%' in literal || ':' !in literal || literal.any { it !in "0123456789abcdefABCDEF:." }) {
                throw NetworkPolicyException("不允许 IPv6 区域标识或无效 IPv6 地址")
            }
            // Java and OkHttp can collapse IPv4-mapped literals into Inet4Address. Check first.
            val address = try { InetAddress.getByName(literal) } catch (_: Exception) { null }
            if (address == null || address.address.size != 16) {
                throw NetworkPolicyException("不允许 IPv4 映射 IPv6 或无效 IPv6 地址")
            }
        }
    }

    internal fun checkParsedUrl(url: HttpUrl) {
        if (url.toString().length > MAX_URL_LENGTH || (url.scheme != "http" && url.scheme != "https")) {
            throw NetworkPolicyException("URL 无效或超过 8192 字符限制")
        }
        if (url.username.isNotEmpty() || url.password.isNotEmpty()) {
            throw NetworkPolicyException("不允许 URL 内嵌凭据")
        }
        if ('%' in url.host) throw NetworkPolicyException("不允许 IPv6 区域标识")
        if (url.host.all { it in '0'..'9' || it == '.' } && ipv4Literal(url.host) == null) {
            throw NetworkPolicyException("不允许非标准 IPv4 地址")
        }
    }

    internal fun checkRequest(request: Request) {
        checkParsedUrl(request.url)
        val headers = request.headers
        if (headers.size > MAX_HEADER_COUNT) throw NetworkPolicyException("请求头数量超过限制")
        var total = 0L
        for (i in 0 until headers.size) {
            val name = headers.name(i)
            val value = headers.value(i)
            val valueBytes = value.toByteArray(Charsets.UTF_8).size
            if (name.length > 256 || valueBytes > MAX_HEADER_VALUE_BYTES ||
                name.any { it <= ' ' || it >= '\u007f' } ||
                value.any { (it < ' ' && it != '\t') || it == '\u007f' }) {
                throw NetworkPolicyException("请求头无效或超过长度限制")
            }
            total += name.toByteArray(Charsets.UTF_8).size + valueBytes + 4L
        }
        if (total > MAX_HEADER_BYTES) throw NetworkPolicyException("请求头总长度超过限制")
    }

    internal fun origin(url: HttpUrl): String {
        val host = if (':' in url.host) "[${url.host}]" else url.host
        val port = if ((url.scheme == "http" && url.port == 80) ||
            (url.scheme == "https" && url.port == 443)) "" else ":${url.port}"
        return "${url.scheme}://$host$port"
    }

    internal fun hostHeader(url: HttpUrl): String = origin(url).substringAfter("://")

    /** Numeric hosts never go through a configurable/system resolver. */
    internal fun literalAddress(host: String): InetAddress? {
        ipv4Literal(host)?.let { return InetAddress.getByAddress(it) }
        if (':' !in host) return null
        return try {
            InetAddress.getByName(host).also {
                if (it.address.size != 16) throw NetworkPolicyException("不允许 IPv4 映射 IPv6")
            }
        } catch (error: UnknownHostException) {
            throw NetworkPolicyException("无效 IPv6 地址")
        }
    }

    private fun ipv4Literal(host: String): ByteArray? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val bytes = ByteArray(4)
        for ((index, part) in parts.withIndex()) {
            if (part.isEmpty() || part.any { it !in '0'..'9' } || (part.length > 1 && part[0] == '0')) return null
            val number = part.toIntOrNull() ?: return null
            if (number !in 0..255) return null
            bytes[index] = number.toByte()
        }
        return bytes
    }

    internal fun validateAddresses(addresses: List<InetAddress>, allowLocal: Boolean) {
        if (addresses.isEmpty() || addresses.any { !isPublicAddress(it) && !(allowLocal && isLocalAddress(it)) }) {
            throw NetworkPolicyException("目标包含未获授权的私网、回环、链路本地或保留地址")
        }
    }

    internal fun isLocalAddress(address: InetAddress): Boolean {
        val bytes = address.address
        return when (bytes.size) {
            4 -> u(bytes[0]) == 10 ||
                (u(bytes[0]) == 172 && u(bytes[1]) in 16..31) ||
                (u(bytes[0]) == 192 && u(bytes[1]) == 168)
            16 -> u(bytes[0]) and 0xfe == 0xfc
            else -> false
        }
    }

    internal fun isPublicAddress(address: InetAddress): Boolean {
        val b = address.address.map(::u)
        if (b.size == 4) {
            if (isLocalAddress(address)) return false
            return !(b[0] == 0 || b[0] == 127 || b[0] >= 224 ||
                (b[0] == 100 && b[1] in 64..127) ||
                (b[0] == 169 && b[1] == 254) ||
                (b[0] == 192 && b[1] == 0 && (b[2] == 0 || b[2] == 2)) ||
                (b[0] == 192 && b[1] == 88 && b[2] == 99) ||
                (b[0] == 198 && b[1] in 18..19) ||
                (b[0] == 198 && b[1] == 51 && b[2] == 100) ||
                (b[0] == 203 && b[1] == 0 && b[2] == 113))
        }
        if (b.size != 16 || b[0] and 0xe0 != 0x20) return false
        return !((b[0] == 0x20 && b[1] == 0x01 && b[2] < 2) || // 2001::/23
            (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8) ||
            (b[0] == 0x20 && b[1] == 0x02) || // 6to4
            (b[0] == 0x3f && b[1] == 0xff && b[2] and 0xf0 == 0)) // 3fff::/20
    }

    private fun u(byte: Byte): Int = byte.toInt() and 0xff

    /** Equality prevents HTTP/2 coalescing across hosts or across a changed DNS answer set. */
    internal class PinnedDns(private val host: String, addresses: List<InetAddress>) : Dns {
        private val addresses = addresses.toList()
        override fun lookup(hostname: String): List<InetAddress> {
            if (hostname != host) throw UnknownHostException("未验证的 DNS 主机")
            return addresses.toList()
        }
        override fun equals(other: Any?): Boolean =
            other is PinnedDns && host == other.host && addresses == other.addresses
        override fun hashCode(): Int = 31 * host.hashCode() + addresses.hashCode()
    }
}
