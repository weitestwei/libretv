package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure parsing regressions; no Bridge, Activity, network or persistent user data. */
class StoreInputsTest {
    private fun history(): JSONObject = JSONObject().apply {
        put("key", "source:vod")
        put("title", "Test title")
        put("sourceId", "source")
        put("sourceName", "Test source")
        put("vodId", "vod")
        put("episodeIndex", 2)
        put("episodeName", "Episode 3")
        put("lineIndex", 1)
        put("lineName", "Line 2")
        put("position", 12.5)
        put("duration", 120.0)
    }

    @Test
    fun `valid history keeps native progress fields and is serializable`() {
        val args = history().put("pic", "poster")
        val before = args.toString()
        val item = StoreInputs.history(args, 123L)
        assertEquals("source:vod", item.key)
        assertEquals("Test title", item.title)
        assertEquals("poster", item.pic)
        assertEquals(2, item.episodeIndex)
        assertEquals(1, item.lineIndex)
        assertEquals("Line 2", item.lineName)
        assertEquals(12.5, item.position, 0.0)
        assertEquals(120.0, item.duration, 0.0)
        assertEquals(123L, item.updatedAt)
        assertEquals(before, args.toString())
        assertEquals(item.key, item.toJson().getString("key"))
    }

    @Test
    fun `history accepts zero progress unknown duration and omitted legacy fields`() {
        val item = StoreInputs.history(JSONObject().put("key", "legacy"), 42L)
        assertEquals(0, item.episodeIndex)
        assertNull(item.lineIndex)
        assertNull(item.pic)
        assertNull(item.lineName)
        assertEquals(0.0, item.position, 0.0)
        assertEquals(0.0, item.duration, 0.0)
        val nullable = StoreInputs.history(
            history().put("lineIndex", JSONObject.NULL).put("lineName", JSONObject.NULL).put("pic", JSONObject.NULL),
            43L
        )
        assertNull(nullable.lineIndex)
        assertNull(nullable.lineName)
        assertNull(nullable.pic)
        // An unknown duration (or a late duration update) need not bound the current position.
        assertEquals(12.5, StoreInputs.history(history().put("duration", 0.0), 44L).position, 0.0)
    }

    @Test
    fun `history rejects non-finite numeric strings bad types and negative progress`() {
        val invalid = listOf(
            JSONObject.NULL, "NaN", "Infinity", "-Infinity", "1e309", "12.5", "bad",
            true, JSONObject(), JSONArray(), -0.1
        )
        for (field in listOf("position", "duration")) {
            for (value in invalid) {
                assertThrows("$field=$value", IllegalArgumentException::class.java) {
                    StoreInputs.history(history().put(field, value), 1L)
                }
            }
            // Overflow is represented differently by Android's and the JVM's JSON parsers.
            val overflow = JSONObject("{\"key\":\"overflow\",\"$field\":1e309}")
            assertThrows(IllegalArgumentException::class.java) { StoreInputs.history(overflow, 1L) }
        }
    }

    @Test
    fun `history indices reject coercion truncation and integer overflow`() {
        val invalid = listOf(-1, 0.5, 1.5, 2_147_483_648L, Long.MAX_VALUE, "1", "NaN", false, JSONObject(), JSONArray())
        for (field in listOf("episodeIndex", "lineIndex")) {
            for (value in invalid) {
                assertThrows("$field=$value", IllegalArgumentException::class.java) {
                    StoreInputs.history(history().put(field, value), 1L)
                }
            }
            val item = StoreInputs.history(history().put(field, Int.MAX_VALUE), 1L)
            assertEquals(Int.MAX_VALUE, if (field == "episodeIndex") item.episodeIndex else item.lineIndex)
        }
        assertThrows(IllegalArgumentException::class.java) {
            StoreInputs.history(history().put("episodeIndex", JSONObject.NULL), 1L)
        }
    }

    @Test
    fun `history requires a nonblank string key and does not stringify metadata objects`() {
        for (value in listOf(JSONObject.NULL, "", " \t", 123, false, JSONObject(), JSONArray())) {
            assertThrows(IllegalArgumentException::class.java) {
                StoreInputs.history(history().put("key", value), 1L)
            }
        }
        assertThrows(IllegalArgumentException::class.java) { StoreInputs.history(JSONObject(), 1L) }
        for (field in listOf("title", "pic", "sourceId", "sourceName", "vodId", "episodeName", "lineName")) {
            assertThrows(field, IllegalArgumentException::class.java) {
                StoreInputs.history(history().put(field, JSONObject()), 1L)
            }
        }
    }

    @Test
    fun `settings empty patch preserves values and valid partial patch preserves other fields`() {
        val old = AppSettings(
            requestTimeoutMs = 12_345, autoNext = false, defaultUserAgent = "Custom/1.0", searchConcurrency = 7,
            videoCacheContinuous = false, videoCacheMaxMb = 8192
        )
        assertEquals(old, StoreInputs.settingsUpdate(JSONObject(), old))
        assertEquals(
            old.copy(rememberProgress = false, adFilter = true),
            StoreInputs.settingsUpdate(JSONObject().put("rememberProgress", false).put("adFilter", true), old)
        )
        assertEquals(12_345, old.requestTimeoutMs)
        assertTrue(old.rememberProgress)
        assertEquals(
            old.copy(videoCacheContinuous = true, videoCacheMaxMb = 512),
            StoreInputs.settingsUpdate(JSONObject().put("videoCacheContinuous", true).put("videoCacheMaxMb", 512), old)
        )
    }

    @Test
    fun `settings accept inclusive UI limits and integral JSON doubles`() {
        for (concurrency in listOf(1, 20)) {
            for (timeout in listOf(3_000, 60_000)) {
                val next = StoreInputs.settingsUpdate(
                    JSONObject().put("searchConcurrency", concurrency.toDouble()).put("requestTimeoutMs", timeout.toDouble()),
                    AppSettings()
                )
                assertEquals(concurrency, next.searchConcurrency)
                assertEquals(timeout, next.requestTimeoutMs)
            }
        }
    }

    @Test
    fun `video cache settings accept every preset inclusive bounds and non-preset integers`() {
        for (quota in listOf(256, 300, 512, 1024, 2048, 4096, 8192, 16384)) {
            for (continuous in listOf(false, true)) {
                val next = StoreInputs.settingsUpdate(
                    JSONObject().put("videoCacheMaxMb", quota.toDouble()).put("videoCacheContinuous", continuous),
                    AppSettings()
                )
                assertEquals(quota, next.videoCacheMaxMb)
                assertEquals(continuous, next.videoCacheContinuous)
                assertEquals(next, AppSettings.fromJson(JSONObject(next.toJson().toString())))
            }
        }
    }

    @Test
    fun `settings reject bad numeric types fractions ranges and overflow`() {
        val invalid = mapOf(
            "searchConcurrency" to listOf<Any>(JSONObject.NULL, "10", "NaN", true, JSONObject(), JSONArray(), -1, 0, 21, 1.5, Long.MAX_VALUE),
            "requestTimeoutMs" to listOf<Any>(JSONObject.NULL, "10000", "Infinity", false, JSONObject(), JSONArray(), -1, 0, 2_999, 60_001, 3_000.5, Long.MAX_VALUE),
            "videoCacheMaxMb" to listOf<Any>(JSONObject.NULL, "4096", "NaN", "Infinity", false, true, JSONObject(), JSONArray(), -1, 0, 255, 16385, 256.5, 2_147_483_648L, Long.MAX_VALUE)
        )
        val old = AppSettings()
        for ((field, values) in invalid) {
            for (value in values) {
                assertThrows("$field=$value", IllegalArgumentException::class.java) {
                    StoreInputs.settingsUpdate(JSONObject().put(field, value), old)
                }
            }
            assertThrows(IllegalArgumentException::class.java) {
                StoreInputs.settingsUpdate(JSONObject("{\"$field\":1e309}"), old)
            }
        }
    }

    @Test
    fun `settings booleans reject JSON coercion`() {
        for (field in listOf("autoNext", "rememberProgress", "adFilter", "videoCacheContinuous")) {
            for (value in listOf(JSONObject.NULL, "true", "false", 0, 1, JSONObject(), JSONArray())) {
                assertThrows("$field=$value", IllegalArgumentException::class.java) {
                    StoreInputs.settingsUpdate(JSONObject().put(field, value), AppSettings())
                }
            }
        }
    }

    @Test
    fun `default UA is bounded and HTTP header safe while allowing ordinary text editing`() {
        val valid = listOf("", " ", "Custom/1.0 (test; value)", "Agent\t1.0", "a".repeat(1024))
        for (ua in valid) {
            assertEquals(ua, StoreInputs.settingsUpdate(JSONObject().put("defaultUserAgent", ua), AppSettings()).defaultUserAgent)
        }
        val invalid = listOf(
            "a".repeat(1025), "agent\rvalue", "agent\nvalue", "agent\r\nvalue", "agent\u0000", "agent\u001f",
            "agent\u007f", "agent\u0080", "代理", "agent\u2028value", JSONObject.NULL, 123, true, JSONObject(), JSONArray()
        )
        for (ua in invalid) {
            assertThrows(IllegalArgumentException::class.java) {
                StoreInputs.settingsUpdate(JSONObject().put("defaultUserAgent", ua), AppSettings())
            }
        }
    }
}
