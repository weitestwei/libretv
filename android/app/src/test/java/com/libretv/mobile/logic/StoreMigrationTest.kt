package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.HistoryItem
import com.libretv.mobile.model.LiveChannel
import com.libretv.mobile.model.LiveFavorite
import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.model.SourceHeaders
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 默认源/内嵌频道迁移、进度策略与串行存储测试，不依赖 Android Context。
 */
class StoreMigrationTest {

    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private fun liveSource(id: String, url: String = "", enabled: Boolean = true) =
        LiveSourceConfig(id = id, name = "源-$id", url = url, enabled = enabled, createdAt = 1)

    private fun channel(id: String) = LiveChannel(
        id = id,
        name = "频道-$id",
        url = "https://example.com/$id.m3u8",
        group = "测试",
        nested = true,
        headers = SourceHeaders("https://example.com/", "test-agent")
    )

    private fun history(key: String, position: Double = 12.5) = HistoryItem(
        key = key,
        title = "测试剧集",
        pic = "https://example.com/poster.jpg",
        sourceId = "source-1",
        sourceName = "测试源",
        vodId = "vod-1",
        episodeIndex = 2,
        episodeName = "第三集",
        lineIndex = 1,
        lineName = "线路二",
        position = position,
        duration = 120.0,
        updatedAt = 100L
    )

    private fun flush(store: Store) {
        val saved = store.save()
        assertNotNull(saved)
        saved!!.get(10, TimeUnit.SECONDS)
    }

    private fun source(id: String, name: String, api: String, enabled: Boolean = true) =
        SourceConfig(id = id, name = name, api = api, enabled = enabled, createdAt = 1)

    private val quantum = "https://cj.lziapi.com/api.php/provide/vod"
    private val feifan = "https://bfzyapi.com/api.php/provide/vod"
    private val feifanApi = "https://cj.ffzyapi.com/api.php/provide/vod"
    private val guangsu = "https://api.guangsuapi.com/api.php/provide/vod"
    private val modu = "https://www.mdzyapi.com/api.php/provide/vod"
    private val redbull = "https://www.hongniuzy2.com/api.php/provide/vod"
    private val ikun = "https://ikunzyapi.com/api.php/provide/vod"
    private val chuangxiang = "https://ys.cxkjg.cn/api/provide/vod"
    private val subo = "https://subocaiji.com/api.php/provide/vod"
    private val xinlang = "https://api.xinlangapi.com/xinlangapi.php/provide/vod"

    @Test
    fun `视频缓存设置默认开启且旧位置参数构造保持兼容`() {
        for (settings in listOf(AppSettings(), AppSettings.fromJson(null), AppSettings.fromJson(JSONObject()))) {
            assertTrue(settings.videoCacheContinuous)
            assertEquals(4096, settings.videoCacheMaxMb)
        }
        val legacy = AppSettings(12_345, false, false, true, "Saved/1.0", 7)
        assertEquals(12_345, legacy.requestTimeoutMs)
        assertFalse(legacy.autoNext)
        assertFalse(legacy.rememberProgress)
        assertTrue(legacy.adFilter)
        assertEquals("Saved/1.0", legacy.defaultUserAgent)
        assertEquals(7, legacy.searchConcurrency)
        assertTrue(legacy.videoCacheContinuous)
        assertEquals(4096, legacy.videoCacheMaxMb)
    }

    @Test
    fun `旧视频缓存设置严格读取布尔及范围内整数且非法数据回默认值`() {
        val invalidQuotas = listOf(
            "null", "false", "true", "\"4096\"", "\"NaN\"", "-1", "0", "255", "16385", "256.5",
            "2147483648", "9223372036854775807", "1e309", "-1e309", "{}", "[]"
        )
        for (quota in invalidQuotas) {
            val settings = AppSettings.fromJson(JSONObject(
                """{"autoNext":false,"videoCacheContinuous":false,"videoCacheMaxMb":$quota}"""
            ))
            assertFalse(settings.autoNext)
            assertFalse(settings.videoCacheContinuous)
            assertEquals("quota=$quota", 4096, settings.videoCacheMaxMb)
        }
        for (value in listOf(JSONObject.NULL, "false", "true", 0, 1, JSONObject(), JSONArray())) {
            val settings = AppSettings.fromJson(JSONObject().put("videoCacheContinuous", value).put("videoCacheMaxMb", 512))
            assertTrue("continuous=$value", settings.videoCacheContinuous)
            assertEquals(512, settings.videoCacheMaxMb)
        }
    }

    @Test
    fun `旧设置补齐或清理的视频缓存默认值落盘且保留历史和其他设置`() {
        val settingsVariants = listOf(
            JSONObject().put("autoNext", false),
            JSONObject().put("autoNext", false).put("videoCacheContinuous", "false").put("videoCacheMaxMb", 2_147_483_648L)
        )
        for ((index, settings) in settingsVariants.withIndex()) {
            val directory = temporaryFolder.newFolder("legacy-video-settings-$index")
            val file = File(directory, "libretv-data.json")
            val savedHistory = history("kept-history")
            file.writeText(JSONObject().apply {
                put("sources", JSONArray())
                put("liveSources", JSONArray())
                put("history", JSONArray().put(savedHistory.toJson()))
                put("settings", settings)
                put("defaultsVersion", 4)
                put("liveDefaultsVersion", 1)
            }.toString())
            val store = Store(directory)
            assertFalse(store.read { it.settings.autoNext })
            assertTrue(store.read { it.settings.videoCacheContinuous })
            assertEquals(4096, store.read { it.settings.videoCacheMaxMb })
            assertEquals(listOf(savedHistory), store.read { it.history.toList() })
            flush(store)
            val persisted = JSONObject(file.readText()).getJSONObject("settings")
            assertEquals(true, persisted.get("videoCacheContinuous"))
            assertTrue(persisted.get("videoCacheMaxMb") is Int)
            assertEquals(4096, persisted.getInt("videoCacheMaxMb"))
        }
    }

    @Test
    fun `视频缓存有效额度和关闭开关写入磁盘可重新加载`() {
        for (quota in listOf(256, 300, 512, 1024, 2048, 4096, 8192, 16384)) {
            val directory = temporaryFolder.newFolder("video-quota-$quota")
            val store = Store(directory)
            val expected = store.transactionAndPersist { db ->
                StoreInputs.settingsUpdate(
                    JSONObject().put("videoCacheContinuous", false).put("videoCacheMaxMb", quota), db.settings
                ).also { db.settings = it }
            }
            flush(store)
            val persisted = JSONObject(File(directory, "libretv-data.json").readText()).getJSONObject("settings")
            assertEquals(false, persisted.get("videoCacheContinuous"))
            assertTrue(persisted.get("videoCacheMaxMb") is Int)
            assertEquals(quota, persisted.getInt("videoCacheMaxMb"))
            val reloaded = Store(directory)
            assertEquals(expected, reloaded.read { it.settings })
            flush(reloaded)
        }
    }

    @Test
    fun `原有位置参数构造和旧 JSON 源默认不授权局域网`() {
        val headers = SourceHeaders("https://example.com/", "test-agent")
        val vod = SourceConfig("vod", "点播", "http://192.168.1.20/api.php/provide/vod", false, headers, 123L)
        val live = LiveSourceConfig("live", "直播", "http://[fd12::20]/live.m3u", false, headers, 456L)
        assertFalse(vod.allowLocalNetwork)
        assertFalse(live.allowLocalNetwork)
        assertEquals(0L, vod.authorizationRevision)
        assertEquals(0L, live.authorizationRevision)
        assertEquals(123L, vod.createdAt)
        assertEquals(456L, live.createdAt)
        assertEquals(headers, vod.headers)
        assertEquals(headers, live.headers)

        val legacyVod = vod.toJson().apply {
            remove("allowLocalNetwork")
            remove("authorizationRevision")
        }
        val legacyLive = live.toJson().apply {
            remove("allowLocalNetwork")
            remove("authorizationRevision")
        }
        assertEquals(vod, SourceConfig.fromJson(legacyVod))
        assertEquals(live, LiveSourceConfig.fromJson(legacyLive))
    }

    @Test
    fun `点播和直播源只接受显式 JSON 布尔 true 授权`() {
        val values = listOf<Any>(true, false, "true", "TRUE", "false", "1", 1, 1.0, 0, JSONObject.NULL, JSONObject(), JSONArray())
        for (value in values) {
            val json = JSONObject().put("allowLocalNetwork", value)
            val expected = value is Boolean && value
            assertEquals("VOD permission value: $value", expected, SourceConfig.fromJson(json).allowLocalNetwork)
            assertEquals("Live permission value: $value", expected, LiveSourceConfig.fromJson(json).allowLocalNetwork)
        }
    }

    @Test
    fun `授权版本只读取非负 JSON 整数且拒绝类型转换和溢出`() {
        for (revision in listOf(0L, 1L, Int.MAX_VALUE.toLong() + 1L, 9_007_199_254_740_993L, Long.MAX_VALUE)) {
            val json = JSONObject("""{"authorizationRevision":$revision}""")
            assertEquals(revision, SourceConfig.fromJson(json).authorizationRevision)
            assertEquals(revision, LiveSourceConfig.fromJson(json).authorizationRevision)
        }

        val invalidValues = listOf(
            "null", "true", "false", "\"1\"", "\"9223372036854775807\"",
            "-1", "-9223372036854775808", "1.5", "1.0", "1e3",
            "9223372036854775808", "{}", "[]"
        )
        for (value in invalidValues) {
            val json = JSONObject("""{"authorizationRevision":$value}""")
            assertEquals("VOD revision value: $value", 0L, SourceConfig.fromJson(json).authorizationRevision)
            assertEquals("Live revision value: $value", 0L, LiveSourceConfig.fromJson(json).authorizationRevision)
        }
        assertEquals(0L, SourceConfig.fromJson(JSONObject()).authorizationRevision)
        assertEquals(0L, LiveSourceConfig.fromJson(JSONObject()).authorizationRevision)
    }

    @Test
    fun `授权版本独立于权限开关并以整数往返保存`() {
        for (allowed in listOf(false, true)) {
            for (revision in listOf(0L, 17L, 9_007_199_254_740_993L, Long.MAX_VALUE)) {
                val vod = SourceConfig("vod", "点播", "http://192.168.1.20/api.php/provide/vod", allowLocalNetwork = allowed, authorizationRevision = revision)
                val live = LiveSourceConfig("live", "直播", "http://[fd12::20]/live.m3u", allowLocalNetwork = allowed, authorizationRevision = revision)
                val vodJson = JSONObject(vod.toJson().toString())
                val liveJson = JSONObject(live.toJson().toString())
                assertTrue(vod.toJson().get("authorizationRevision") is Long)
                assertTrue(live.toJson().get("authorizationRevision") is Long)
                assertEquals(revision, vodJson.getLong("authorizationRevision"))
                assertEquals(revision, liveJson.getLong("authorizationRevision"))
                assertEquals(vod, SourceConfig.fromJson(vodJson))
                assertEquals(live, LiveSourceConfig.fromJson(liveJson))
            }
        }
    }

    @Test
    fun `源权限以布尔字段保存且往返保留其他字段`() {
        val headers = SourceHeaders("https://example.com/", "test-agent")
        for (allowed in listOf(false, true)) {
            val vod = SourceConfig("vod", "点播", "http://192.168.1.20/api.php/provide/vod", false, headers, 123L, allowed)
            val live = LiveSourceConfig("live", "直播", "http://[fd12::20]/live.m3u", false, headers, 456L, allowed)
            val vodJson = JSONObject(vod.toJson().toString())
            val liveJson = JSONObject(live.toJson().toString())
            assertEquals(allowed, vodJson.get("allowLocalNetwork"))
            assertEquals(allowed, liveJson.get("allowLocalNetwork"))
            assertEquals(vod, SourceConfig.fromJson(vodJson))
            assertEquals(live, LiveSourceConfig.fromJson(liveJson))
        }
    }

    @Test
    fun `点播和直播源局域网授权保存到磁盘并可重载`() {
        val directory = temporaryFolder.newFolder("source-consent")
        val vodSources = listOf(false, true).map { allowed ->
            SourceConfig(
                "vod-$allowed", "点播", "http://192.168.1.20/api.php/provide/vod",
                createdAt = 123L, allowLocalNetwork = allowed, authorizationRevision = if (allowed) 18L else 17L
            )
        }
        val liveSources = listOf(false, true).map { allowed ->
            LiveSourceConfig(
                "live-$allowed", "直播", "http://[fd12::20]/live.m3u",
                createdAt = 456L, allowLocalNetwork = allowed, authorizationRevision = if (allowed) 28L else 27L
            )
        }
        val store = Store(directory)
        store.transactionAndPersist { db ->
            db.sources = vodSources.toMutableList()
            db.liveSources = liveSources.toMutableList()
        }
        flush(store)

        val reloaded = Store(directory)
        assertEquals(vodSources, reloaded.read { it.sources.toList() })
        assertEquals(liveSources, reloaded.read { it.liveSources.toList() })
        flush(reloaded)
    }

    @Test
    fun `v2 升级到 v4：补创享 速播 新浪，停用量子`() {
        val sources = mutableListOf(source("g1", "光速资源", guangsu), source("q1", "量子资源", quantum))
        val version = Store.migrateDefaults(sources, 2)
        val apis = sources.map { it.api }
        assertEquals(4, version)
        assertEquals(5, sources.size) // 光速 + 量子 + 创享 + 速播 + 新浪
        assertTrue(apis.contains(chuangxiang))
        assertTrue(apis.contains(subo))
        assertTrue(apis.contains(xinlang))
        assertFalse(sources.first { it.api == quantum }.enabled)
        assertTrue(sources.first { it.api == guangsu }.enabled)
    }

    @Test
    fun `v1 升级：补 v2 v3 v4 全部源，并停用两个失效源`() {
        val sources = mutableListOf(source("q1", "量子资源", quantum), source("f1", "非凡资源", feifan))
        val version = Store.migrateDefaults(sources, 1)
        val apis = sources.map { it.api }
        assertEquals(4, version)
        assertTrue(apis.contains(guangsu))
        assertTrue(apis.contains(modu))
        assertTrue(apis.contains(chuangxiang))
        assertTrue(apis.contains(subo))
        assertTrue(apis.contains(xinlang))
        assertFalse(sources.first { it.api == quantum }.enabled)
        assertFalse(sources.first { it.api == feifan }.enabled)
    }

    @Test
    fun `v3 升级到 v4：停用红牛 ikun，补入速播 新浪`() {
        val sources = mutableListOf(
            source("g1", "光速资源", guangsu),
            source("r1", "红牛资源", redbull),
            source("i1", "ikun资源", ikun),
            source("c1", "创享资源", chuangxiang)
        )
        val version = Store.migrateDefaults(sources, 3)
        val apis = sources.map { it.api }
        assertEquals(4, version)
        // 已失效的 v3 源被停用但保留
        assertFalse(sources.first { it.api == redbull }.enabled)
        assertFalse(sources.first { it.api == ikun }.enabled)
        // 仍然可用的源保持启用
        assertTrue(sources.first { it.api == guangsu }.enabled)
        assertTrue(sources.first { it.api == chuangxiang }.enabled)
        // v4 新源补入
        assertTrue(apis.contains(subo))
        assertTrue(apis.contains(xinlang))
    }

    @Test
    fun `用户自己的源不会被停用`() {
        val own = "https://my.example.com/api.php/provide/vod"
        val sources = mutableListOf(source("mine", "我的源", own))
        Store.migrateDefaults(sources, 2)
        assertTrue(sources.first { it.api == own }.enabled)
    }

    @Test
    fun `已是 v4 不重复补源`() {
        val sources = mutableListOf(source("g1", "光速资源", guangsu))
        val version = Store.migrateDefaults(sources, 4)
        assertEquals(4, version)
        assertEquals(1, sources.size)
    }

    @Test
    fun `内置直播源只补一次，删除后不回补`() {
        val liveSources = mutableListOf<LiveSourceConfig>()
        assertEquals(1, Store.migrateLiveDefaults(liveSources, 0))
        assertEquals(1, liveSources.size)
        assertEquals(BuiltinLive.URL, liveSources[0].url)
        assertTrue(liveSources[0].enabled)

        liveSources.clear()
        assertEquals(1, Store.migrateLiveDefaults(liveSources, 1))
        assertEquals(0, liveSources.size)
    }

    @Test
    fun `补齐时不重复添加已有 API`() {
        val sources = mutableListOf(
            source("f2", "非凡API（手动添加）", feifanApi),
            source("g1", "光速资源", guangsu)
        )
        Store.migrateDefaults(sources, 2)
        assertEquals(1, sources.count { it.api == feifanApi })
        assertEquals(1, sources.count { it.api == guangsu })
    }

    @Test
    fun `旧内嵌缓存迁移保留启用停用源和频道 ID，远程缓存保持独立`() {
        val manual = channel("original-manual-channel")
        val imported = channel("original-imported-channel")
        val remote = channel("remote-channel")
        val db = Store.Db(
            liveSources = mutableListOf(
                liveSource("manual-old"),
                liveSource("import-old", enabled = false),
                liveSource("remote", "https://example.com/list.m3u"),
                liveSource("missing-cache"),
                liveSource("empty-cache")
            ),
            liveCache = mutableMapOf(
                "manual-old" to Store.LiveCacheEntry(listOf(manual), 10),
                "import-old" to Store.LiveCacheEntry(listOf(imported), 20),
                "remote" to Store.LiveCacheEntry(listOf(remote), 30),
                "empty-cache" to Store.LiveCacheEntry(emptyList(), 40)
            )
        )
        val sourcesBefore = db.liveSources.toList()
        Store.migrateInlineChannels(db)
        assertEquals(sourcesBefore, db.liveSources)
        assertEquals(listOf(manual), db.inlineChannels["manual-old"])
        assertEquals(listOf(imported), db.inlineChannels["import-old"])
        assertEquals(emptyList<LiveChannel>(), db.inlineChannels["empty-cache"])
        assertFalse(db.inlineChannels.containsKey("missing-cache"))
        assertEquals(setOf("remote"), db.liveCache.keys)
        assertEquals(listOf(remote), db.liveCache["remote"]?.channels)

        Store.migrateInlineChannels(db)
        assertEquals(3, db.inlineChannels.size)
        assertEquals(sourcesBefore, db.liveSources)
    }

    @Test
    fun `已有内嵌字段优先且空列表不会被旧缓存复活`() {
        val db = Store.Db(
            liveSources = mutableListOf(liveSource("existing"), liveSource("empty")),
            liveCache = mutableMapOf(
                "existing" to Store.LiveCacheEntry(listOf(channel("stale")), 1),
                "empty" to Store.LiveCacheEntry(listOf(channel("deleted")), 1)
            ),
            inlineChannels = mutableMapOf(
                "existing" to listOf(channel("current")),
                "empty" to emptyList()
            )
        )
        Store.migrateInlineChannels(db)
        assertEquals("current", db.inlineChannels["existing"]?.single()?.id)
        assertTrue(db.inlineChannels["empty"]!!.isEmpty())
        assertTrue(db.liveCache.isEmpty())
    }

    @Test
    fun `迁移落盘后停用和清远程缓存仍可重载内嵌频道及原收藏`() {
        val directory = temporaryFolder.newFolder("legacy-inline")
        val manual = channel("kept-channel-id")
        val source = liveSource("kept-source-id")
        val favorite = LiveFavorite(manual.id, manual.name, manual.url, manual.group, source.id, 1)
        val file = File(directory, "libretv-data.json")
        file.writeText(JSONObject().apply {
            put("sources", JSONArray())
            put("liveSources", JSONArray().put(source.toJson()).put(liveSource("remote", "https://example.com/remote.m3u").toJson()))
            put("liveFavorites", JSONArray().put(favorite.toJson()))
            put("defaultsVersion", 4)
            put("liveDefaultsVersion", 1)
            put("liveCache", JSONObject().apply {
                put(source.id, JSONObject().put("channels", JSONArray().put(manual.toJson())).put("updatedAt", 10))
                put("remote", JSONObject().put("channels", JSONArray().put(channel("remote-channel").toJson())).put("updatedAt", 20))
            })
        }.toString())

        val store = Store(directory)
        assertEquals(listOf(manual), store.read { it.inlineChannels[source.id] })
        flush(store)
        val migrated = JSONObject(file.readText())
        assertEquals(manual.id, migrated.getJSONObject("inlineChannels").getJSONArray(source.id).getJSONObject(0).getString("id"))
        assertFalse(migrated.getJSONObject("liveCache").has(source.id))
        assertTrue(migrated.getJSONObject("liveCache").has("remote"))

        store.transactionAndPersist { db ->
            Store.updateLiveSource(db, source.id) { it.copy(enabled = false) }
            db.liveCache.clear()
        }
        flush(store)
        val reloaded = Store(directory)
        assertEquals(listOf(manual), reloaded.read { it.inlineChannels[source.id] })
        assertFalse(reloaded.read { it.liveSources.single { source -> source.id == "kept-source-id" }.enabled })
        assertEquals(listOf(favorite), reloaded.read { it.liveFavorites.toList() })
        assertTrue(reloaded.read { it.liveCache.isEmpty() })
        reloaded.transactionAndPersist { db -> Store.updateLiveSource(db, source.id) { it.copy(enabled = true) } }
        assertEquals(listOf(manual), reloaded.read { it.inlineChannels[source.id] })
        flush(reloaded)
    }

    @Test
    fun `停用和修改远程 URL 只失效远程缓存`() {
        val inline = channel("inline")
        val db = Store.Db(
            liveSources = mutableListOf(liveSource("manual"), liveSource("remote", "https://example.com/old.m3u")),
            liveCache = mutableMapOf("remote" to Store.LiveCacheEntry(listOf(channel("cached")), 1)),
            inlineChannels = mutableMapOf("manual" to listOf(inline))
        )
        Store.updateLiveSource(db, "manual") { it.copy(enabled = false) }
        assertEquals(listOf(inline), db.inlineChannels["manual"])
        Store.updateLiveSource(db, "remote") { it.copy(url = "https://example.com/new.m3u") }
        assertFalse(db.liveCache.containsKey("remote"))
        db.liveCache["remote"] = Store.LiveCacheEntry(listOf(channel("fresh")), 2)
        Store.updateLiveSource(db, "remote") { it.copy(enabled = false) }
        assertFalse(db.liveCache.containsKey("remote"))
        assertEquals(listOf(inline), db.inlineChannels["manual"])
    }

    @Test
    fun `直播缓存保存原生 origin 和授权版本且旧缓存默认无授权`() {
        val directory = temporaryFolder.newFolder("live-provenance")
        val source = liveSource("remote", "http://192.168.1.20:8080/list.m3u")
            .copy(allowLocalNetwork = true, authorizationRevision = 9L)
        val entry = Store.LiveCacheEntry(
            listOf(channel("local")), 123L, "http://192.168.1.20:8080", 9L
        )
        val store = Store(directory)
        store.transactionAndPersist { db ->
            db.liveSources = mutableListOf(source)
            db.liveCache[source.id] = entry
        }
        flush(store)
        val reloaded = Store(directory)
        assertEquals(entry, reloaded.read { it.liveCache[source.id] })
        flush(reloaded)

        val file = File(directory, "libretv-data.json")
        val root = JSONObject(file.readText())
        root.getJSONObject("liveCache").getJSONObject(source.id).apply {
            remove("localNetworkOrigin")
            remove("authorizationRevision")
        }
        file.writeText(root.toString())
        val legacy = Store(directory)
        val cached = legacy.read { it.liveCache[source.id] }!!
        assertEquals(entry.channels, cached.channels)
        assertEquals(null, cached.localNetworkOrigin)
        assertEquals(0L, cached.authorizationRevision)
        flush(legacy)
    }

    @Test
    fun `直播源请求头权限或授权版本变化均清缓存而重命名保留缓存`() {
        val source = liveSource("remote", "http://192.168.1.20:8080/list.m3u")
            .copy(allowLocalNetwork = true, authorizationRevision = 4L)
        val entry = Store.LiveCacheEntry(listOf(channel("cached")), 123L, "http://192.168.1.20:8080", 4L)
        val updates: List<(LiveSourceConfig) -> LiveSourceConfig> = listOf(
            { it.copy(headers = SourceHeaders(userAgent = "New UA")) },
            { it.copy(allowLocalNetwork = false) },
            { it.copy(authorizationRevision = 5L) },
            { it.copy(enabled = false) },
            { it.copy(url = "http://192.168.1.20:8080/new.m3u") }
        )
        for (update in updates) {
            val db = Store.Db(liveSources = mutableListOf(source), liveCache = mutableMapOf(source.id to entry))
            Store.updateLiveSource(db, source.id, update)
            assertFalse(db.liveCache.containsKey(source.id))
        }
        val db = Store.Db(liveSources = mutableListOf(source), liveCache = mutableMapOf(source.id to entry))
        Store.updateLiveSource(db, source.id) { it.copy(name = "Renamed") }
        assertEquals(entry, db.liveCache[source.id])
    }

    @Test
    fun `关闭记忆进度既不新增也不覆盖历史，重新打开后恢复保存`() {
        val original = history("existing", 5.0)
        val db = Store.Db(history = mutableListOf(original), settings = AppSettings(rememberProgress = false))
        assertFalse(Store.saveProgress(db, original.copy(position = 40.0)))
        assertFalse(Store.saveProgress(db, history("new")))
        assertFalse(Store.upsertHistory(db, history("from-bridge")))
        assertEquals(listOf(original), db.history)
        db.settings = db.settings.copy(rememberProgress = true)
        val updated = original.copy(position = 45.5, updatedAt = 200L)
        assertTrue(Store.saveProgress(db, updated))
        assertEquals(listOf(updated), db.history)
    }

    @Test
    fun `进度忽略直播无效位置和空 key 并保留集数线路信息`() {
        val db = Store.Db()
        assertFalse(Store.saveProgress(db, history("live"), live = true))
        for (position in listOf(-1.0, 0.0, 0.99, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertFalse(Store.saveProgress(db, history("invalid", position)))
        }
        assertFalse(Store.saveProgress(db, history("")))
        assertFalse(Store.saveProgress(db, history(" ")))
        assertTrue(db.history.isEmpty())
        val item = history("valid", 1.0)
        assertTrue(Store.saveProgress(db, item))
        assertEquals(item, db.history.single())
        assertEquals(2, db.history.single().episodeIndex)
        assertEquals(1, db.history.single().lineIndex)
        assertEquals("线路二", db.history.single().lineName)
    }

    @Test
    fun `进度 upsert 去重置顶并保留最近两百条`() {
        val db = Store.Db()
        repeat(205) { assertTrue(Store.saveProgress(db, history("history-$it"))) }
        assertEquals(200, db.history.size)
        assertEquals("history-204", db.history.first().key)
        assertEquals("history-5", db.history.last().key)
        val updated = history("history-100", 80.0)
        assertTrue(Store.saveProgress(db, updated))
        assertEquals(updated, db.history.first())
        assertEquals(200, db.history.size)
        assertEquals(1, db.history.count { it.key == updated.key })
    }

    @Test
    fun `并发事务和快照写入不丢更新且最终磁盘快照保持提交顺序`() {
        val directory = temporaryFolder.newFolder("concurrent-store")
        val store = Store(directory)
        store.transactionAndPersist { it.sources.clear() }
        val workers = Executors.newFixedThreadPool(4)
        val start = CountDownLatch(1)
        try {
            val tasks = (0 until 4).map { worker ->
                workers.submit {
                    assertTrue(start.await(5, TimeUnit.SECONDS))
                    repeat(40) { index ->
                        store.transactionAndPersist { db ->
                            db.sources.add(source("$worker-$index", "source", "https://example.com/$worker/$index"))
                            if (index % 10 == 0) store.save()
                        }
                    }
                }
            }
            start.countDown()
            tasks.forEach { it.get(10, TimeUnit.SECONDS) }
            store.transaction { it.settings = it.settings.copy(requestTimeoutMs = 9876) }
            flush(store)
            val persisted = JSONObject(File(directory, "libretv-data.json").readText())
            assertEquals(160, persisted.getJSONArray("sources").length())
            assertEquals(160, store.read { it.sources.map { source -> source.id }.distinct().size })
            assertEquals(9876, persisted.getJSONObject("settings").getInt("requestTimeoutMs"))
            assertFalse(File(directory, "libretv-data.json.tmp").exists())
        } finally {
            workers.shutdownNow()
        }
    }
}
