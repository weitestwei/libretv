package com.libretv.mobile.update

import com.libretv.mobile.net.NetworkPolicy
import okhttp3.HttpUrl
import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

internal data class UpdateArtifact(
    val platform: String,
    val arch: String,
    val kind: String,
    val url: String,
    val sha256: String,
    val size: Long,
    val versionCode: Long?
)

internal data class UpdateManifest(
    val version: String,
    val publishedAt: String,
    val notes: String,
    val artifacts: List<UpdateArtifact>
)

internal data class AndroidUpdate(val manifest: UpdateManifest, val artifact: UpdateArtifact)

/** Same stable version grammar and safe integer range as src/shared/updates.ts. */
internal object UpdateVersions {
    private const val MAX_SAFE_INTEGER = 9007199254740991L
    private val stable = Regex("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$")

    fun compare(left: String, right: String): Int {
        val a = parse(left)
        val b = parse(right)
        for (index in 0..2) if (a[index] != b[index]) return a[index].compareTo(b[index])
        return 0
    }

    private fun parse(value: String): List<Long> {
        require(stable.matches(value)) { "更新版本号必须为正式的 major.minor.patch 版本" }
        return value.split('.').map {
            val number = it.toLongOrNull()
            require(number != null && number <= MAX_SAFE_INTEGER) { "更新版本号超出范围" }
            number
        }
    }
}

internal object UpdateUrls {
    fun checked(value: String): HttpUrl {
        val url = NetworkPolicy.checkedUrl(value)
        require(url.scheme == "https" && url.fragment == null) {
            "更新地址必须为不含凭据和片段的 HTTPS 地址"
        }
        return url
    }
}

/** This parser consumes bounded, strict JSON; Android's permissive JSONTokener is not used. */
internal object UpdateManifestParser {
    const val MAX_MANIFEST_BYTES = 256 * 1024
    const val MAX_ARTIFACT_BYTES = 2L * 1024 * 1024 * 1024
    private val hash = Regex("^[a-fA-F0-9]{64}$")
    private val timestamp = Regex(
        "^(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2})(?::(\\d{2})(?:\\.(\\d{1,9}))?)?(Z|[+-]\\d{2}:\\d{2})?$"
    )

    fun parse(bytes: ByteArray): UpdateManifest {
        require(bytes.size <= MAX_MANIFEST_BYTES) { "更新清单超过 256 KiB 限制" }
        val text = try {
            Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: Exception) {
            throw IllegalArgumentException("更新清单必须为有效 UTF-8 JSON")
        }
        val input = StrictUpdateJson(text).parse() as? JSONObject
            ?: throw IllegalArgumentException("更新清单格式无效")
        fields(input, setOf("schemaVersion", "version", "publishedAt", "notes", "artifacts"))
        require(integer(input.opt("schemaVersion"), "更新清单版本无效") == 1L) { "不支持的更新清单版本" }
        val version = string(input, "version", "更新清单版本无效")
        UpdateVersions.compare(version, version)
        val publishedAt = string(input, "publishedAt", "更新发布时间无效")
        require(validTimestamp(publishedAt)) { "更新发布时间无效" }
        val notes = string(input, "notes", "更新说明格式无效")
        require(notes.length <= 20000) { "更新说明超过限制" }
        val entries = input.opt("artifacts") as? JSONArray
            ?: throw IllegalArgumentException("更新安装包列表无效")
        require(entries.length() in 1..16) { "更新安装包列表必须包含 1 至 16 件安装包" }
        val seen = HashSet<String>()
        val artifacts = (0 until entries.length()).map { index ->
            val entry = entries.opt(index) as? JSONObject
                ?: throw IllegalArgumentException("更新安装包格式无效")
            fields(entry, setOf("platform", "arch", "kind", "url", "sha256", "size", "versionCode"))
            val platform = string(entry, "platform", "更新安装包平台无效")
            val arch = string(entry, "arch", "更新安装包架构无效")
            val kind = string(entry, "kind", "更新安装包类型无效")
            require((platform == "windows" && arch == "x64" && kind in setOf("installer", "portable")) ||
                (platform == "android" && arch == "universal" && kind == "apk")) {
                "未知的更新安装包平台、架构或类型"
            }
            require(seen.add("$platform:$arch:$kind")) { "更新清单包含重复安装包" }
            val size = integer(entry.opt("size"), "更新安装包大小无效")
            require(size in 1..MAX_ARTIFACT_BYTES) { "更新安装包大小必须在 1 字节至 2 GiB 之间" }
            val sha256 = string(entry, "sha256", "更新安装包 SHA-256 无效")
            require(hash.matches(sha256)) { "更新安装包 SHA-256 无效" }
            val code = if (platform == "android") {
                integer(entry.opt("versionCode"), "Android 更新版本代码无效").also {
                    require(it in 1..Int.MAX_VALUE.toLong()) { "Android 更新版本代码无效" }
                }
            } else null
            UpdateArtifact(platform, arch, kind,
                UpdateUrls.checked(string(entry, "url", "更新安装包地址无效")).toString(),
                sha256.lowercase(Locale.ROOT), size, code)
        }
        return UpdateManifest(version, publishedAt, notes, artifacts)
    }

    fun selectAndroid(manifest: UpdateManifest, currentVersion: String, currentCode: Long): AndroidUpdate? {
        val artifact = manifest.artifacts.singleOrNull { it.platform == "android" }
            ?: throw IllegalArgumentException("更新清单未提供 Android universal APK")
        if (UpdateVersions.compare(manifest.version, currentVersion) <= 0) return null
        require(artifact.versionCode != null && artifact.versionCode > currentCode) {
            "Android 更新版本代码必须大于当前已安装版本，不能降级或重复使用"
        }
        return AndroidUpdate(manifest, artifact)
    }

    private fun fields(input: JSONObject, allowed: Set<String>) {
        val keys = input.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            require(key in allowed) { "更新清单包含未知字段：${key.take(80)}" }
        }
    }

    private fun string(input: JSONObject, key: String, error: String): String =
        input.opt(key) as? String ?: throw IllegalArgumentException(error)

    private fun integer(value: Any?, error: String): Long {
        require(value is Number) { error }
        return try { BigDecimal(value.toString()).longValueExact() }
        catch (_: ArithmeticException) { throw IllegalArgumentException(error) }
        catch (_: NumberFormatException) { throw IllegalArgumentException(error) }
    }

    private fun validTimestamp(value: String): Boolean {
        if (value.length > 40) return false
        val match = timestamp.matchEntire(value) ?: return false
        val seconds = match.groupValues[2].ifEmpty { "00" }
        val millis = match.groupValues[3].padEnd(3, '0').take(3)
        val zone = match.groupValues[4].ifEmpty { "Z" }.let { if (it == "Z") "+0000" else it.replace(":", "") }
        val normalized = "${match.groupValues[1]}:$seconds.$millis$zone"
        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.US).apply {
            isLenient = false
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val position = ParsePosition(0)
        return format.parse(normalized, position) != null && position.index == normalized.length
    }
}

/** Reject duplicate keys, comments, trailing input, coercion and excessive nesting on every SDK. */
private class StrictUpdateJson(private val text: String) {
    private var index = 0

    fun parse(): Any {
        val result = value(0)
        whitespace()
        require(index == text.length) { "更新清单 JSON 含多余内容" }
        return result
    }

    private fun value(depth: Int): Any {
        require(depth <= 12) { "更新清单 JSON 嵌套过深" }
        whitespace()
        require(index < text.length) { "更新清单 JSON 不完整" }
        return when (text[index]) {
            '{' -> objectValue(depth)
            '[' -> arrayValue(depth)
            '"' -> stringValue()
            't' -> literal("true", true)
            'f' -> literal("false", false)
            'n' -> literal("null", JSONObject.NULL)
            '-', in '0'..'9' -> number()
            else -> throw IllegalArgumentException("更新清单 JSON 格式无效")
        }
    }

    private fun objectValue(depth: Int): JSONObject {
        index++
        val result = JSONObject()
        whitespace()
        if (take('}')) return result
        while (true) {
            whitespace()
            val key = stringValue()
            require(!result.has(key)) { "更新清单 JSON 包含重复字段：${key.take(80)}" }
            whitespace()
            require(take(':')) { "更新清单 JSON 缺少冒号" }
            result.put(key, value(depth + 1))
            whitespace()
            if (take('}')) return result
            require(take(',')) { "更新清单 JSON 缺少逗号" }
        }
    }

    private fun arrayValue(depth: Int): JSONArray {
        index++
        val result = JSONArray()
        whitespace()
        if (take(']')) return result
        while (true) {
            result.put(value(depth + 1))
            whitespace()
            if (take(']')) return result
            require(take(',')) { "更新清单 JSON 数组格式无效" }
        }
    }

    private fun stringValue(): String {
        require(take('"')) { "更新清单 JSON 字段必须为字符串" }
        val result = StringBuilder()
        while (index < text.length) {
            val char = text[index++]
            if (char == '"') return result.toString()
            require(char >= ' ') { "更新清单 JSON 字符串含控制字符" }
            if (char != '\\') {
                result.append(char)
                continue
            }
            require(index < text.length) { "更新清单 JSON 转义不完整" }
            when (val escaped = text[index++]) {
                '"', '\\', '/' -> result.append(escaped)
                'b' -> result.append('\b')
                'f' -> result.append('\u000c')
                'n' -> result.append('\n')
                'r' -> result.append('\r')
                't' -> result.append('\t')
                'u' -> {
                    require(index + 4 <= text.length) { "更新清单 JSON Unicode 转义无效" }
                    val digits = text.substring(index, index + 4)
                    require(digits.all { it in "0123456789abcdefABCDEF" }) { "更新清单 JSON Unicode 转义无效" }
                    result.append(digits.toInt(16).toChar())
                    index += 4
                }
                else -> throw IllegalArgumentException("更新清单 JSON 转义无效")
            }
        }
        throw IllegalArgumentException("更新清单 JSON 字符串不完整")
    }

    private fun number(): BigDecimal {
        val start = index
        take('-')
        if (!take('0')) {
            require(index < text.length && text[index] in '1'..'9') { "更新清单 JSON 数字无效" }
            digits()
        }
        if (take('.')) require(digits()) { "更新清单 JSON 数字无效" }
        if (take('e') || take('E')) {
            if (!take('+')) take('-')
            require(digits()) { "更新清单 JSON 数字无效" }
        }
        require(index - start <= 128) { "更新清单 JSON 数字超出范围" }
        return try {
            BigDecimal(text.substring(start, index)).also {
                // Reject extreme exponents before JSONObject or exact-integer conversion can expand them.
                require(it.scale() in -128..128) { "更新清单 JSON 数字超出范围" }
            }
        } catch (_: NumberFormatException) { throw IllegalArgumentException("更新清单 JSON 数字无效") }
    }

    private fun digits(): Boolean {
        val start = index
        while (index < text.length && text[index] in '0'..'9') index++
        return start != index
    }

    private fun literal(expected: String, result: Any): Any {
        require(text.startsWith(expected, index)) { "更新清单 JSON 格式无效" }
        index += expected.length
        return result
    }

    private fun take(char: Char): Boolean =
        if (index < text.length && text[index] == char) { index++; true } else false

    private fun whitespace() {
        while (index < text.length && text[index] in " \t\r\n") index++
    }
}
