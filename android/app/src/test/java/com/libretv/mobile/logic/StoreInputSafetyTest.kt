package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.FavoriteItem
import com.libretv.mobile.model.HistoryItem
import com.libretv.mobile.model.LiveChannel
import com.libretv.mobile.model.SourceConfig
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.TimeUnit

/** Store-only regressions use an isolated temporary directory, never a running app. */
class StoreInputSafetyTest {
    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private fun history(key: String) = HistoryItem(
        key = key,
        title = "Title",
        pic = null,
        sourceId = "source",
        sourceName = "Source",
        vodId = "vod",
        episodeIndex = 0,
        episodeName = "Episode 1",
        position = 12.5,
        duration = 0.0,
        updatedAt = 123L
    )

    private fun flush(store: Store) {
        val saved = store.save()
        assertNotNull(saved)
        saved!!.get(10, TimeUnit.SECONDS)
    }

    @Test
    fun `invalid native history is rejected before replacement insertion reordering or trimming`() {
        val originals = (0 until 200).map { history("item-$it") }
        val db = Store.Db(history = originals.toMutableList())
        for (key in listOf("item-100", "new")) {
            val valid = history(key)
            val invalid = listOf(
                valid.copy(position = Double.NaN),
                valid.copy(position = Double.POSITIVE_INFINITY),
                valid.copy(position = Double.NEGATIVE_INFINITY),
                valid.copy(position = -0.1),
                valid.copy(duration = Double.NaN),
                valid.copy(duration = Double.POSITIVE_INFINITY),
                valid.copy(duration = Double.NEGATIVE_INFINITY),
                valid.copy(duration = -0.1),
                valid.copy(episodeIndex = -1),
                valid.copy(lineIndex = -1),
                valid.copy(key = " \t")
            )
            for (item in invalid) {
                assertFalse(Store.upsertHistory(db, item))
                assertEquals(originals, db.history)
                assertFalse(Store.saveProgress(db, item))
                assertEquals(originals, db.history)
            }
        }
        // The unchanged history remains safe to serialize after every rejected write.
        assertEquals(200, JSONArray().apply { db.history.forEach { put(it.toJson()) } }.length())
    }

    @Test
    fun `valid Activity history accepts unknown duration empty metadata and late position`() {
        val db = Store.Db()
        val native = history("native").copy(
            sourceId = "", sourceName = "", vodId = "", lineIndex = 0, position = 1.0, duration = 0.0
        )
        assertTrue(Store.saveProgress(db, native))
        assertEquals(listOf(native), db.history)
        val later = native.copy(position = 42.5, duration = 40.0)
        assertTrue(Store.saveProgress(db, later))
        assertEquals(listOf(later), db.history)
        val bridgeStart = history("bridge-start").copy(position = 0.0)
        assertTrue(Store.upsertHistory(db, bridgeStart))
        assertEquals(bridgeStart, db.history.first())
    }

    @Test
    fun `rejected history and settings leave persisted Store usable for later valid updates`() {
        val directory = temporaryFolder.newFolder("reject-without-mutation")
        val store = Store(directory)
        val original = history("existing")
        store.transaction { assertTrue(Store.upsertHistory(it, original)) }
        flush(store)
        val oldSettings = store.read { it.settings }
        for (field in listOf("position", "duration")) {
            val args = original.toJson().put(field, "NaN")
            assertThrows(IllegalArgumentException::class.java) {
                val item = StoreInputs.history(args, 456L)
                store.transaction { Store.upsertHistory(it, item) }
            }
        }
        store.transaction { assertFalse(Store.upsertHistory(it, original.copy(duration = Double.POSITIVE_INFINITY))) }
        assertThrows(IllegalArgumentException::class.java) {
            store.transactionAndPersist { db ->
                StoreInputs.settingsUpdate(
                    JSONObject().put("autoNext", false).put("defaultUserAgent", "bad\r\nvalue"), db.settings
                ).also { db.settings = it }
            }
        }
        assertEquals(listOf(original), store.read { it.history.toList() })
        assertEquals(oldSettings, store.read { it.settings })
        flush(store)
        val persisted = JSONObject(File(directory, "libretv-data.json").readText())
        assertEquals(original.toJson().toString(), persisted.getJSONArray("history").getJSONObject(0).toString())
        assertEquals(oldSettings.toJson().toString(), persisted.getJSONObject("settings").toString())

        val later = original.copy(position = 30.0, updatedAt = 789L)
        store.transactionAndPersist { db ->
            assertTrue(Store.upsertHistory(db, later))
            db.settings = StoreInputs.settingsUpdate(JSONObject().put("searchConcurrency", 20), db.settings)
        }
        flush(store)
        val reopened = Store(directory)
        assertEquals(listOf(later), reopened.read { it.history.toList() })
        assertEquals(20, reopened.read { it.settings.searchConcurrency })
        flush(reopened)
    }

    @Test
    fun `invalid video cache patches never mutate settings or overwrite the last valid snapshot`() {
        val directory = temporaryFolder.newFolder("reject-video-settings")
        val file = File(directory, "libretv-data.json")
        val store = Store(directory)
        val original = store.read { it.settings }
        flush(store)
        val snapshot = file.readText()
        val invalidPatches = listOf(
            JSONObject().put("videoCacheContinuous", "false"),
            JSONObject().put("videoCacheContinuous", JSONObject.NULL),
            JSONObject().put("videoCacheMaxMb", "512"),
            JSONObject().put("videoCacheMaxMb", 255),
            JSONObject().put("videoCacheMaxMb", 16385),
            JSONObject().put("videoCacheMaxMb", 256.5),
            JSONObject().put("videoCacheMaxMb", 2_147_483_648L)
        )
        for (patch in invalidPatches) {
            patch.put("autoNext", false)
            assertThrows(IllegalArgumentException::class.java) {
                store.transactionAndPersist { db ->
                    StoreInputs.settingsUpdate(patch, db.settings).also { db.settings = it }
                }
            }
            assertEquals(original, store.read { it.settings })
        }
        flush(store)
        assertEquals(snapshot, file.readText())
        for (quota in listOf(-1, 0, 255, 16385, Int.MAX_VALUE)) {
            store.transaction { it.settings = original.copy(videoCacheMaxMb = quota) }
            assertThrows(IllegalArgumentException::class.java) { store.save() }
            assertEquals(snapshot, file.readText())
            assertFalse(File(directory, "libretv-data.json.tmp").exists())
            store.transaction { it.settings = original }
        }
        store.transactionAndPersist { db -> db.settings = original.copy(videoCacheContinuous = false, videoCacheMaxMb = 512) }
        flush(store)
        val reloaded = Store(directory)
        assertFalse(reloaded.read { it.settings.videoCacheContinuous })
        assertEquals(512, reloaded.read { it.settings.videoCacheMaxMb })
        flush(reloaded)
    }

    @Test
    fun `legacy invalid history records are skipped without discarding unrelated disk data`() {
        val directory = temporaryFolder.newFolder("legacy-history")
        val good = history("good").copy(lineIndex = 1, lineName = "Line 2")
        val legacy = history("legacy").toJson().apply {
            remove("episodeIndex")
            remove("position")
            remove("duration")
            put("lineIndex", JSONObject.NULL)
        }
        val records = JSONArray().apply {
            put(good.toJson())
            for (field in listOf("position", "duration")) {
                for (value in listOf("NaN", "Infinity", "-Infinity", "1e309", "bad", -1)) {
                    put(history("bad-$field-$value").toJson().put(field, value))
                }
                put(JSONObject("{\"key\":\"overflow-$field\",\"$field\":1e309}"))
            }
            for (field in listOf("episodeIndex", "lineIndex")) {
                for (value in listOf(-1, 0.5, 2_147_483_648L, "1")) {
                    put(history("bad-index").toJson().put(field, value))
                }
            }
            put(JSONObject.NULL)
            put("not a record")
            put(legacy)
        }
        val favorite = FavoriteItem("favorite", "Saved favorite", null, "custom", "Custom source", "vod", 7L)
        val source = SourceConfig("custom", "Custom source", "https://example.invalid/api", true, createdAt = 1L)
        val channel = LiveChannel("manual-channel", "Manual channel", "https://example.invalid/live", "Group")
        val settings = AppSettings(autoNext = false, adFilter = true, defaultUserAgent = "Saved/1.0", searchConcurrency = 3)
        val disk = JSONObject().apply {
            put("sources", JSONArray().put(source.toJson()))
            put("liveSources", JSONArray())
            put("favorites", JSONArray().put(favorite.toJson()))
            put("history", records)
            put("settings", settings.toJson())
            put("inlineChannels", JSONObject().put("manual", JSONArray().put(channel.toJson())))
            put("defaultsVersion", 4)
            put("liveDefaultsVersion", 1)
        }
        File(directory, "libretv-data.json").writeText(disk.toString())
        val store = Store(directory)
        assertEquals(listOf(source), store.read { it.sources.toList() })
        assertEquals(listOf(favorite), store.read { it.favorites.toList() })
        assertEquals(settings, store.read { it.settings })
        assertEquals(listOf(channel), store.read { it.inlineChannels["manual"] })
        assertEquals(listOf("good", "legacy"), store.read { it.history.map { item -> item.key } })
        assertEquals(good, store.read { it.history.first() })
        assertEquals(0.0, store.read { it.history.last().duration }, 0.0)
        flush(store)
        val saved = JSONObject(File(directory, "libretv-data.json").readText())
        assertEquals(2, saved.getJSONArray("history").length())
        assertEquals("favorite", saved.getJSONArray("favorites").getJSONObject(0).getString("key"))
        assertEquals(settings.toJson().toString(), saved.getJSONObject("settings").toString())
        assertFalse(File(directory, "libretv-data.json.tmp").exists())
        val reopened = Store(directory)
        assertEquals(listOf("good", "legacy"), reopened.read { it.history.map { item -> item.key } })
        assertEquals(listOf(favorite), reopened.read { it.favorites.toList() })
        flush(reopened)
    }
}
