package com.libretv.mobile.net

import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.model.VodItem
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * 电影侠内容接口（APK 3.5.0 已验证）。
 *
 * 基址只来自已选择的线路 routeLogic；首页、搜索和详情走带 X-CDN 的签名请求，
 * 响应头 encrypted=1 时先做 AES-256-CBC 解密，再解析 {code,message,data} 外壳。
 * 搜索还要求服务端匿名会话：首次搜索会调用一次无字段 POST user/anonymous，
 * 从响应头 X-Token 取得短期令牌，之后带 userId/X-Token 请求搜索接口。
 * 令牌只保存在内存，不落盘、不外发。
 */
object DyxiaApi {

    const val ROUTE_REQUIRED_MESSAGE = "请先刷新线路并选择一条线路"
    const val UNSUPPORTED_MESSAGE = "此源不是苹果 CMS 源，不能以 CMS 方式请求"

    private const val MAX_BYTES = 16 * 1024 * 1024
    private const val SEARCH_PAGE_SIZE = 21
    private const val PACKAGE = "com.libretv.mobile"
    private const val APP_VERSION = "3.5.0"
    private const val SIGN_KEY = "ksggsr4tp6difdo1c3im8fqd3g"
    private const val KEY = "ayt5wy5afwmwrpb19k9s3psx3dymyd0n"
    private const val IV = "b3t069ijy7pirw0j"
    private val KEY_BYTES = KEY.toByteArray(Charsets.US_ASCII)
    private val IV_BYTES = IV.toByteArray(Charsets.US_ASCII)

    class DyxiaError(
        message: String,
        val code: Int? = null,
        val status: Int? = null
    ) : Exception(message)

    data class Row(val key: String, val title: String, val items: List<VodItem>)

    data class Home(val rows: List<Row>, val items: List<VodItem>)

    data class SearchPage(
        val items: List<VodItem>,
        val page: Int,
        val pageCount: Int,
        val total: Int,
        val classes: List<CmsClient.CmsClass>
    )

    private data class Auth(val userId: String, val token: String)

    /** In-memory only: the anonymous token is never persisted or sent anywhere but routeLogic. */
    private val sessions = HashMap<String, Auth>()

    /** Drop cached anonymous tokens after the selected route changes. */
    fun clearSessions() {
        synchronized(sessions) { sessions.clear() }
    }

    private fun sessionKey(source: SourceConfig): String =
        "${source.id}\u0000${source.routeLogic?.trim()?.trimEnd('/') ?: ""}"

    fun home(source: SourceConfig, timeoutMs: Int = 10_000): Home {
        val data = requestObject(source, "/v6/vod/home.capi", emptyList(), cdn = true, timeoutMs = timeoutMs)
        return parseHome(source.id, data)
    }

    fun detail(source: SourceConfig, vodId: String, timeoutMs: Int = 10_000): VodItem {
        val data = requestObject(
            source,
            "/v2/vod/detail.capi",
            listOf("vodId" to vodId),
            cdn = true,
            timeoutMs = timeoutMs
        )
        return parseDetail(vodId, data)
    }

    /**
     * Keyword search. The first call creates the app-level anonymous session required by the
     * server (one empty POST), caches X-Token in memory, then signs with userId. A 40401/401
     * response invalidates the token and retries once.
     */
    fun search(source: SourceConfig, keyword: String, page: Int = 1, timeoutMs: Int = 10_000): SearchPage {
        val k = keyword.trim()
        val safePage = page.coerceAtLeast(1)
        if (k.isEmpty()) return SearchPage(emptyList(), safePage, 0, 0, emptyList())
        // Anonymous init and the search call share one budget instead of each getting a full timeout.
        val deadline = System.currentTimeMillis() + timeoutMs.coerceAtLeast(1)
        fun remaining(): Int = (deadline - System.currentTimeMillis()).coerceIn(1L, Int.MAX_VALUE.toLong()).toInt()
        val params = listOf(
            "channelId" to "0",
            "k" to k,
            "next" to if (safePage > 1) "page=$safePage" else ""
        )
        var auth = ensureSession(source, remaining())
        val data = try {
            requestObject(source, "/vod/search/query", params, cdn = true, timeoutMs = remaining(), auth = auth)
        } catch (e: DyxiaError) {
            if (e.code != 40401 && e.status != 401) throw e
            synchronized(sessions) { sessions.remove(sessionKey(source)) }
            auth = ensureSession(source, remaining())
            requestObject(source, "/vod/search/query", params, cdn = true, timeoutMs = remaining(), auth = auth)
        }
        return parseSearchPage(data, safePage)
    }

    private fun ensureSession(source: SourceConfig, timeoutMs: Int): Auth {
        val key = sessionKey(source)
        synchronized(sessions) { sessions[key] }?.let { return it }
        val (data, headers) = requestEnvelope(
            source,
            "/user/anonymous",
            emptyList(),
            cdn = false,
            timeoutMs = timeoutMs,
            method = "POST"
        )
        val userId = idToString(data.opt("id"))
        val token = headers.entries.firstOrNull { it.key.equals("x-token", ignoreCase = true) }?.value
            ?: data.optString("token")
        if (userId.isNullOrEmpty() || token.isNullOrEmpty()) {
            throw DyxiaError("电影侠线路搜索初始化失败：未取得匿名会话")
        }
        val auth = Auth(userId, token)
        synchronized(sessions) { sessions[key] = auth }
        return auth
    }

    private fun requestObject(
        source: SourceConfig,
        path: String,
        params: List<Pair<String, String>>,
        cdn: Boolean,
        timeoutMs: Int,
        method: String = "GET",
        auth: Auth? = null
    ): JSONObject = requestEnvelope(source, path, params, cdn, timeoutMs, method, auth).first

    private fun requestEnvelope(
        source: SourceConfig,
        path: String,
        params: List<Pair<String, String>>,
        cdn: Boolean,
        timeoutMs: Int,
        method: String = "GET",
        auth: Auth? = null
    ): Pair<JSONObject, Map<String, String>> {
        val base = baseOf(source)
        // Sign the raw (unencoded) query, but send the URLEncoder-encoded form.
        val rawQuery = params.joinToString("&") { (key, value) -> "$key=$value" }
        val encodedQuery = params.joinToString("&") { (key, value) -> "${encode(key)}=${encode(value)}" }
        val url = buildString {
            append(base)
            append(path)
            if (encodedQuery.isNotEmpty()) append('?').append(encodedQuery)
        }
        val headers = signedHeaders(source, path, rawQuery, cdn, method, auth)
        val response = if (method == "POST") {
            Http.postBinaryResponse(
                url = url,
                headers = headers,
                timeoutMs = timeoutMs.coerceAtLeast(1),
                maxBytes = MAX_BYTES,
                allowedStatuses = setOf(400, 401)
            )
        } else {
            Http.getBinaryResponse(
                url = url,
                headers = headers,
                timeoutMs = timeoutMs.coerceAtLeast(1),
                maxBytes = MAX_BYTES,
                allowedStatuses = setOf(400, 401)
            )
        }
        val text = decodeBody(response.bytes, response.header("encrypted") == "1")
        val parsed = try {
            JSONObject(text)
        } catch (_: Exception) {
            throw DyxiaError("线路返回了非 JSON 数据")
        }
        val code = parsed.opt("code")
        if (code is Number && code.toInt() != 200) {
            val message = parsed.opt("message") as? String
            throw DyxiaError(
                if (!message.isNullOrBlank()) "线路返回：$message" else "线路返回错误 ${code.toInt()}",
                code.toInt(),
                response.code
            )
        }
        val data = if (parsed.has("data")) {
            val value = parsed.opt("data")
            if (value is JSONObject) value else throw DyxiaError("线路返回数据无效")
        } else {
            parsed
        }
        return data to response.headers
    }

    private fun baseOf(source: SourceConfig): String {
        val base = source.routeLogic?.trim()?.trimEnd('/') ?: ""
        if (!base.startsWith("https://")) throw DyxiaError(ROUTE_REQUIRED_MESSAGE)
        return base
    }

    internal fun deviceId(source: SourceConfig): String = sha256Hex("dyxia:${source.id}").take(16)

    private fun signedHeaders(
        source: SourceConfig,
        path: String,
        rawQuery: String,
        cdn: Boolean,
        method: String,
        auth: Auth?
    ): Map<String, String> {
        val ts = System.currentTimeMillis().toString()
        val device = deviceId(source)
        val createdAt = (if (source.createdAt > 0) source.createdAt else System.currentTimeMillis()).toString()
        val headers = mutableMapOf(
            "appId" to "dyxia",
            "os" to "android",
            "appVersion" to APP_VERSION,
            "package" to PACKAGE,
            "channelId" to "v1",
            "deviceId" to device,
            "deviceCreatedAt" to createdAt,
            "opId" to "vod",
            "st" to "2",
            "x-d-video" to "1",
            "User-Agent" to "okhttp/4.12.0",
            "Accept" to "application/json",
            "ts" to ts,
            "sign" to signature(source, path, rawQuery, ts, createdAt, device, method, auth?.userId)
        )
        if (auth != null) {
            headers["X-Token"] = auth.token
            headers["userId"] = auth.userId
        }
        if (cdn) {
            headers["X-CDN"] = "1"
            headers["apiVer"] = "v2"
        }
        return headers
    }

    private fun signature(
        source: SourceConfig,
        path: String,
        rawQuery: String,
        ts: String,
        createdAt: String = (if (source.createdAt > 0) source.createdAt else System.currentTimeMillis()).toString(),
        device: String = deviceId(source),
        method: String = "GET",
        userId: String? = null
    ): String {
        val signedParams = buildString {
            append("appId=dyxia&deviceCreatedAt=$createdAt&deviceId=$device&st=2")
            if (!userId.isNullOrEmpty()) append("&userId=$userId")
        }
        val message = listOf(method.lowercase(), path, rawQuery, ts, signedParams, "").joinToString("|")
        val mac = Mac.getInstance("HmacSHA1")
        mac.init(SecretKeySpec(SIGN_KEY.toByteArray(Charsets.US_ASCII), "HmacSHA1"))
        return mac.doFinal(message.toByteArray(Charsets.UTF_8)).toHex()
    }

    internal fun signatureForTest(
        source: SourceConfig,
        path: String,
        rawQuery: String,
        ts: String,
        userId: String? = null
    ): String =
        signature(
            source,
            path,
            rawQuery,
            ts,
            (if (source.createdAt > 0) source.createdAt else 0L).toString(),
            deviceId(source),
            "GET",
            userId
        )

    private fun decodeBody(bytes: ByteArray, encrypted: Boolean): String {
        if (!encrypted) return String(bytes, Charsets.UTF_8)
        return try {
            val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(KEY_BYTES, "AES"), IvParameterSpec(IV_BYTES))
            String(cipher.doFinal(bytes), Charsets.UTF_8)
        } catch (_: Exception) {
            throw DyxiaError("线路返回了无法解密的响应")
        }
    }

    internal fun decryptForTest(bytes: ByteArray): String = decodeBody(bytes, encrypted = true)

    internal fun parseHome(sourceId: String, data: JSONObject): Home {
        val blocks = data.optJSONArray("blocks")
        val rows = mutableListOf<Row>()
        val all = mutableListOf<VodItem>()
        if (blocks != null) {
            for (index in 0 until blocks.length()) {
                val block = blocks.optJSONObject(index) ?: continue
                val kind = block.optString("_vod", "")
                if (!kind.startsWith("section") && !kind.startsWith("vod")) continue
                val list = block.optJSONArray("data") ?: continue
                val items = mutableListOf<VodItem>()
                for (itemIndex in 0 until list.length()) {
                    val raw = list.optJSONObject(itemIndex) ?: continue
                    val channelName = (raw.opt("channelName") as? String)?.trim()?.takeIf { it.isNotEmpty() }
                    homeItem(raw, channelName)?.let { items.add(it) }
                }
                if (items.isEmpty()) continue
                val header = block.optJSONObject("header")
                val headerTitle = (header?.opt("title") as? String)?.trim()?.takeIf { it.isNotEmpty() }
                val title = headerTitle
                    ?: if (kind == "section2") "实时观看" else "电影侠 ${rows.size + 1}"
                rows.add(Row("$sourceId:$kind:${rows.size}", title, items.take(24)))
                all.addAll(items)
            }
        }
        return Home(rows.take(10), all)
    }

    private fun homeItem(raw: JSONObject, channelName: String?): VodItem? {
        // Blocks mix articles and real vods; only vod/detail links may supply a VodItem,
        // otherwise an articleId can collide with a vod id and open the wrong detail.
        val detailUrl = raw.opt("url") as? String ?: return null
        if (!detailUrl.startsWith("vod/detail?vodId=")) return null
        val id = idToString(raw.opt("id")) ?: return null
        val rawTitle = raw.opt("title")
        val title = when {
            rawTitle == null || rawTitle === JSONObject.NULL -> raw.opt("name")
            else -> rawTitle
        }
        if (title !is String || title.trim().isEmpty()) return null
        val labels = (raw.opt("labels") as? JSONArray)?.let { array ->
            (0 until array.length()).mapNotNull {
                nameString(array.optJSONObject(it)?.opt("name"))
            }.joinToString(" / ")
        }.orEmpty()
        val image = (raw.opt("imagePath") as? String)
            ?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
            .orEmpty()
        val json = JSONObject().apply {
            put("vod_id", id)
            put("vod_name", title.trim())
            put("vod_pic", image)
            (raw.opt("bottomLabel") as? String)?.let { put("vod_remarks", it) }
            (raw.opt("year") as? String)?.let { put("vod_year", it) }
            (channelName ?: labels.ifEmpty { null })?.let { put("type_name", it) }
            (raw.opt("summary") as? String)?.let { put("vod_content", it) }
            if (labels.isNotEmpty()) put("vod_tag", labels)
        }
        return VodItem.fromJson(json)
    }

    internal fun parseSearchPage(data: JSONObject, page: Int): SearchPage {
        val classes = mutableListOf<CmsClient.CmsClass>()
        val channelNames = HashMap<String, String>()
        val tabs = data.optJSONArray("tabs")
        if (tabs != null) {
            for (index in 0 until tabs.length()) {
                val tab = tabs.optJSONObject(index) ?: continue
                val id = idToString(tab.opt("channelId")) ?: continue
                val name = (tab.opt("text") as? String)?.trim().orEmpty()
                if (name.isEmpty()) continue
                classes.add(CmsClient.CmsClass(id, name))
                channelNames[id] = name
            }
        }
        val items = mutableListOf<VodItem>()
        val list = data.optJSONArray("items")
        if (list != null) {
            for (index in 0 until list.length()) {
                val raw = list.optJSONObject(index) ?: continue
                val channelName = idToString(raw.opt("channelId"))?.let { channelNames[it] }
                searchItem(raw, channelName)?.let { items.add(it) }
            }
        }
        val total = data.optInt("total", items.size).coerceAtLeast(0)
        val pageCount = if (total > 0 && items.isNotEmpty()) (total + SEARCH_PAGE_SIZE - 1) / SEARCH_PAGE_SIZE else 0
        return SearchPage(items, page, pageCount, total, classes)
    }

    private fun searchItem(raw: JSONObject, channelName: String?): VodItem? {
        // Search payloads may also contain articles; only vod detail links are real movies.
        val detailUrl = raw.opt("url") as? String ?: return null
        if (!detailUrl.startsWith("vod/detail?vodId=")) return null
        val id = idToString(raw.opt("id")) ?: return null
        val rawTitle = (raw.opt("title") as? String) ?: (raw.opt("name") as? String) ?: return null
        val title = stripMarkup(rawTitle)
        if (title.isEmpty()) return null
        val labels = (raw.opt("labels") as? JSONArray)?.let { array ->
            (0 until array.length()).mapNotNull {
                nameString(array.optJSONObject(it)?.opt("name"))
            }
        }.orEmpty()
        val image = (raw.opt("imagePath") as? String)
            ?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
            .orEmpty()
        val remarks = nameString(raw.opt("bottomLabel")) ?: nameString(raw.opt("topRightLabel"))
        val json = JSONObject().apply {
            put("vod_id", id)
            put("vod_name", title)
            put("vod_pic", image)
            remarks?.let { put("vod_remarks", it) }
            nameStringOf(raw.opt("year"))?.let { put("vod_year", it) }
            (channelName ?: labels.firstOrNull())?.let { put("type_name", it) }
            (raw.opt("summary") as? String)?.let { put("vod_content", it) }
            people(raw.optJSONArray("actors"))?.let { put("vod_actor", it) }
            people(raw.optJSONArray("directors"))?.let { put("vod_director", it) }
            if (labels.isNotEmpty()) put("vod_tag", labels.joinToString(" / "))
        }
        return VodItem.fromJson(json)
    }

    private val entityPattern = Regex("&(#x?[0-9a-fA-F]+|[a-zA-Z]+);")

    /** Search titles arrive as `<font color="#FF7700">keyword</font>` fragments. */
    internal fun stripMarkup(value: String): String =
        value
            .replace(Regex("<[^>]*>"), "")
            .replace(entityPattern) { match ->
                val code = match.groupValues[1]
                if (code.startsWith("#")) {
                    val hex = code.length > 1 && (code[1] == 'x' || code[1] == 'X')
                    val point = (if (hex) code.substring(2) else code.substring(1)).toIntOrNull(if (hex) 16 else 10)
                    if (point != null && point > 0 && point <= 0x10FFFF) String(Character.toChars(point)) else match.value
                } else {
                    when (code.lowercase()) {
                        "amp" -> "&"
                        "lt" -> "<"
                        "gt" -> ">"
                        "quot" -> "\""
                        "apos" -> "'"
                        "nbsp" -> " "
                        else -> match.value
                    }
                }
            }
            .replace(Regex("\\s+"), " ")
            .trim()

    private fun nameStringOf(value: Any?): String? = when (value) {
        null, JSONObject.NULL -> null
        is String -> value.trim().takeIf { it.isNotEmpty() }
        is JSONObject -> nameString(value.opt("name"))
        else -> null
    }

    internal fun parseDetail(vodId: String, data: JSONObject): VodItem {
        val froms = mutableListOf<String>()
        val urls = mutableListOf<String>()
        val playSources = data.optJSONArray("playSources")
        if (playSources != null) {
            for (index in 0 until playSources.length()) {
                val sourceEntry = playSources.optJSONObject(index) ?: continue
                val list = sourceEntry.optJSONArray("list") ?: continue
                val episodes = mutableListOf<String>()
                for (episodeIndex in 0 until list.length()) {
                    val episode = list.optJSONObject(episodeIndex) ?: continue
                    val playUrls = episode.optJSONArray("playUrls")
                    var url: String? = null
                    if (playUrls != null) {
                        for (urlIndex in 0 until playUrls.length()) {
                            val candidate = playUrls.optJSONObject(urlIndex)?.opt("url") as? String
                            if (candidate != null &&
                                (candidate.startsWith("http://") || candidate.startsWith("https://"))
                            ) {
                                url = candidate
                                break
                            }
                        }
                    }
                    if (url == null) continue
                    val title = (episode.opt("title") as? String)?.trim()?.takeIf { it.isNotEmpty() }
                        ?: "第${episodes.size + 1}集"
                    episodes.add("$title\$$url")
                }
                if (episodes.isEmpty()) continue
                val name = (sourceEntry.opt("name") as? String)?.trim()?.takeIf { it.isNotEmpty() }
                    ?: "线路${froms.size + 1}"
                froms.add(name.replace("$", "＄"))
                urls.add(episodes.joinToString("#"))
            }
        }
        val json = JSONObject().apply {
            put("vod_id", idToString(data.opt("id")) ?: vodId)
            put("vod_name", (data.opt("title") as? String) ?: vodId)
            (data.opt("imagePath") as? String)
                ?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
                ?.let { put("vod_pic", it) }
            (data.opt("topLeftLabel") as? String)?.let { put("vod_remarks", it) }
            (data.opt("year") as? String)?.let { put("vod_year", it) }
            (data.opt("channelName") as? String)?.let { put("type_name", it) }
            (data.opt("summary") as? String)?.let { put("vod_content", it) }
            people(data.optJSONArray("actors"))?.let { put("vod_actor", it) }
            people(data.optJSONArray("directors"))?.let { put("vod_director", it) }
            put("vod_play_from", froms.joinToString("$$$"))
            put("vod_play_url", urls.joinToString("$$$"))
        }
        return VodItem.fromJson(json)
    }

    private fun people(array: JSONArray?): String? {
        if (array == null) return null
        return (0 until array.length())
            .mapNotNull { nameString(array.optJSONObject(it)?.opt("name")) }
            .joinToString(",")
    }

    private fun nameString(value: Any?): String? = when (value) {
        null, JSONObject.NULL -> null
        else -> value.toString().takeIf { it.isNotEmpty() }
    }

    private fun idToString(value: Any?): String? = when (value) {
        null, JSONObject.NULL -> null
        is Number -> if (value is Double && value % 1.0 == 0.0) value.toLong().toString() else value.toString()
        else -> value.toString()
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun sha256Hex(value: String): String =
        MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8)).toHex()

    private fun ByteArray.toHex(): String {
        val alphabet = "0123456789abcdef"
        val out = StringBuilder(size * 2)
        for (byte in this) {
            val value = byte.toInt() and 0xff
            out.append(alphabet[value ushr 4]).append(alphabet[value and 0x0f])
        }
        return out.toString()
    }
}
