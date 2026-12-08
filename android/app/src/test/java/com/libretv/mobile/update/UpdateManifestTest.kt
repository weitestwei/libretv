package com.libretv.mobile.update

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

internal fun updateFixture(version: String = "0.6.5", code: Long = 17): JSONObject = JSONObject()
    .put("schemaVersion", 1).put("version", version).put("publishedAt", "2026-12-07T12:30:00Z")
    .put("notes", "修复播放并改进更新")
    .put("artifacts", JSONArray().put(JSONObject()
        .put("platform", "android").put("arch", "universal").put("kind", "apk")
        .put("url", "https://updates.example.test/LibreTV.apk")
        .put("sha256", "a".repeat(64)).put("size", 12345).put("versionCode", code)))

internal fun parseUpdateFixture(value: JSONObject = updateFixture()): UpdateManifest =
    UpdateManifestParser.parse(value.toString().toByteArray(Charsets.UTF_8))

internal fun selectedUpdateFixture(): AndroidUpdate =
    UpdateManifestParser.selectAndroid(parseUpdateFixture(), "0.6.4", 16)!!

class UpdateManifestTest {
    @Test fun `shared contract parses Android and Windows artifacts without field coercion`() {
        val json = updateFixture()
        json.getJSONArray("artifacts").getJSONObject(0).put("sha256", "A".repeat(64))
        json.getJSONArray("artifacts").put(JSONObject()
            .put("platform", "windows").put("arch", "x64").put("kind", "portable")
            .put("url", "https://updates.example.test/LibreTV.zip")
            .put("sha256", "b".repeat(64)).put("size", 98765))
        val result = parseUpdateFixture(json)
        assertEquals("0.6.5", result.version)
        assertEquals("修复播放并改进更新", result.notes)
        assertEquals("a".repeat(64), result.artifacts.first().sha256)
        assertEquals(17L, result.artifacts.first().versionCode)
        assertEquals(2, result.artifacts.size)
        assertNull(result.artifacts.last().versionCode)
        assertEquals("android", UpdateManifestParser.selectAndroid(result, "0.6.4", 16)!!.artifact.platform)
    }

    @Test fun `stable versions compare numerically and reject prerelease prefixes leading zeros and overflow`() {
        assertTrue(UpdateVersions.compare("0.6.10", "0.6.9") > 0)
        assertTrue(UpdateVersions.compare("1.0.0", "0.99.99") > 0)
        assertEquals(0, UpdateVersions.compare("9007199254740991.0.0", "9007199254740991.0.0"))
        for (version in listOf("v0.6.5", "0.6", "0.6.5-beta", "0.6.5+build", "00.6.5", "0.06.5", "0.6.-1", "9007199254740992.0.0")) {
            val error = assertThrows(IllegalArgumentException::class.java) { parseUpdateFixture(updateFixture(version)) }
            assertTrue(error.message!!.contains("版本"))
        }
    }

    @Test fun `selection requires a newer stable version and strictly greater installed Android code`() {
        assertNull(UpdateManifestParser.selectAndroid(parseUpdateFixture(updateFixture("0.6.4", 16)), "0.6.4", 16))
        assertNull(UpdateManifestParser.selectAndroid(parseUpdateFixture(updateFixture("0.6.3", 15)), "0.6.4", 16))
        assertNull(UpdateManifestParser.selectAndroid(parseUpdateFixture(updateFixture("0.6.4", 17)), "0.6.4", 16))
        for (code in listOf(15L, 16L)) {
            val error = assertThrows(IllegalArgumentException::class.java) {
                UpdateManifestParser.selectAndroid(parseUpdateFixture(updateFixture(code = code)), "0.6.4", 16)
            }
            assertTrue(error.message!!.contains("必须大于当前"))
        }
        val windowsOnly = updateFixture()
        windowsOnly.getJSONArray("artifacts").getJSONObject(0)
            .put("platform", "windows").put("arch", "x64").put("kind", "installer")
        assertThrows(IllegalArgumentException::class.java) {
            UpdateManifestParser.selectAndroid(parseUpdateFixture(windowsOnly), "0.6.4", 16)
        }
    }

    @Test fun `schema unknown fields missing values artifact combinations duplicates and hashes have clear failures`() {
        expectFailure("版本") { it.put("schemaVersion", 2) }
        expectFailure("未知字段") { it.put("downloadUrl", "https://example.test/file") }
        expectFailure("未知字段") { it.getJSONArray("artifacts").getJSONObject(0).put("allowLan", true) }
        expectFailure("格式") { it.remove("notes") }
        expectFailure("平台") { it.getJSONArray("artifacts").getJSONObject(0).put("platform", "linux") }
        expectFailure("架构") { it.getJSONArray("artifacts").getJSONObject(0).put("arch", "x64") }
        expectFailure("类型") { it.getJSONArray("artifacts").getJSONObject(0).put("kind", "portable") }
        expectFailure("重复") { it.getJSONArray("artifacts").put(it.getJSONArray("artifacts").getJSONObject(0)) }
        for (bad in listOf("a".repeat(63), "g".repeat(64), "sha256:" + "a".repeat(64), " a".repeat(32))) {
            expectFailure("SHA-256") { it.getJSONArray("artifacts").getJSONObject(0).put("sha256", bad) }
        }
    }

    @Test fun `manifest numbers are exact positive bounded integers rather than JSON string coercions`() {
        for (size in listOf<Any>("12345", true, 0, -1, 1.5, UpdateManifestParser.MAX_ARTIFACT_BYTES + 1)) {
            expectFailure("大小") { it.getJSONArray("artifacts").getJSONObject(0).put("size", size) }
        }
        for (code in listOf<Any>("17", true, 0, -1, 17.5, 2147483648L)) {
            expectFailure("代码") { it.getJSONArray("artifacts").getJSONObject(0).put("versionCode", code) }
        }
        expectFailure("代码") { it.getJSONArray("artifacts").getJSONObject(0).remove("versionCode") }
        val max = updateFixture(code = 2147483647L)
        max.getJSONArray("artifacts").getJSONObject(0).put("size", UpdateManifestParser.MAX_ARTIFACT_BYTES)
        assertEquals(UpdateManifestParser.MAX_ARTIFACT_BYTES, parseUpdateFixture(max).artifacts.single().size)
    }

    @Test fun `HTTPS URLs reject credentials fragments whitespace backslashes and malformed numeric hosts`() {
        for (url in listOf("http://updates.example.test/a.apk", "file:///a.apk", "https://u:p@updates.example.test/a",
            "https://@updates.example.test/a", "https://updates.example.test/a#fragment", " https://updates.example.test/a",
            "https://updates.example.test/a b", "https://updates.example.test/\\a", "https://127.1/a",
            "https://updates.example.test/" + "a".repeat(8192))) {
            assertThrows("Rejected URL $url", Exception::class.java) {
                val json = updateFixture()
                json.getJSONArray("artifacts").getJSONObject(0).put("url", url)
                parseUpdateFixture(json)
            }
        }
    }

    @Test fun `bounded notes time and artifact list reject malformed and excessive data`() {
        expectFailure("说明") { it.put("notes", "a".repeat(20001)) }
        for (time in listOf("yesterday", "2026-02-30T12:00:00Z", "2026-12-07T25:00:00Z", "2026-12-07T12:00:00+99:00")) {
            expectFailure("时间") { it.put("publishedAt", time) }
        }
        for (time in listOf("2026-12-07T12:00:00.123Z", "2026-12-07T20:00:00+08:00", "2026-12-07T12:00:00")) {
            assertEquals(time, parseUpdateFixture(updateFixture().put("publishedAt", time)).publishedAt)
        }
        expectFailure("安装包") { it.put("artifacts", JSONArray()) }
        expectFailure("安装包") { json ->
            val entries = json.getJSONArray("artifacts")
            repeat(16) { entries.put(entries.getJSONObject(0)) }
        }
        val error = assertThrows(IllegalArgumentException::class.java) {
            UpdateManifestParser.parse(ByteArray(UpdateManifestParser.MAX_MANIFEST_BYTES + 1))
        }
        assertTrue(error.message!!.contains("256 KiB"))
    }

    @Test fun `strict JSON rejects duplicate keys escaped duplicates comments trailing input and invalid UTF8`() {
        val valid = updateFixture().toString()
        for (text in listOf("{\"schemaVersion\":1,$valid", valid + " {}", "/*comment*/$valid",
            "{schemaVersion:1}", "{\"schemaVersion\":01}", "[1,]", "{\"x\":1,\"x\":2}",
            "{\"schemaVersion\":1e2147483647}", "{\"schemaVersion\":1e-2147483647}",
            "{\"x\":1,\"\\u0078\":2}", "{\"x\":1,}", "{\"x\":NaN}", "{\"x\":.1}")) {
            assertThrows(IllegalArgumentException::class.java) { UpdateManifestParser.parse(text.toByteArray()) }
        }
        assertThrows(IllegalArgumentException::class.java) {
            UpdateManifestParser.parse(byteArrayOf(0xc3.toByte(), 0x28))
        }
        assertThrows(IllegalArgumentException::class.java) {
            UpdateManifestParser.parse(("[".repeat(14) + "0" + "]".repeat(14)).toByteArray())
        }
    }

    private fun expectFailure(fragment: String, change: (JSONObject) -> Unit) {
        val json = updateFixture()
        change(json)
        val failure = assertThrows(IllegalArgumentException::class.java) { parseUpdateFixture(json) }
        assertTrue("Expected $fragment in ${failure.message}", failure.message!!.contains(fragment))
    }
}
