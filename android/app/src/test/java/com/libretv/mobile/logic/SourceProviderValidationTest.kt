package com.libretv.mobile.logic

import com.libretv.mobile.model.SourceConfig
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.concurrent.TimeUnit

/**
 * 线路发现源的持久化边界：未知类型、越权字段和非法线路 ID 只能丢弃单条记录，
 * 不能污染同文件里的 CMS 源，也不能把未发现过的线路写回。
 */
class SourceProviderValidationTest {

    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private fun cmsJson(id: String) = JSONObject().apply {
        put("id", id)
        put("name", "CMS-$id")
        put("api", "https://example.com/api.php/provide/vod")
        put("enabled", true)
        put("createdAt", 1L)
    }

    private fun dyxiaJson(
        id: String,
        routeId: String = "route-1",
        routeLogic: String? = null,
        routeCache: String? = null,
        routeName: String? = null
    ) = JSONObject().apply {
        put("id", id)
        put("name", "线路发现")
        put("api", "")
        put("enabled", true)
        put("createdAt", 2L)
        put("provider", "dyxia")
        if (routeId.isNotEmpty()) put("preferredRouteId", routeId)
        routeLogic?.let { put("routeLogic", it) }
        routeCache?.let { put("routeCache", it) }
        routeName?.let { put("routeName", it) }
    }

    @Test
    fun `合法 CMS 与线路发现源均可读取且默认源类型保持兼容`() {
        val cms = Store.readSource(cmsJson("cms-1"))
        assertNotNull(cms)
        assertEquals(null, cms!!.provider)
        assertTrue(cms.isCatalogSource())

        val dyxia = Store.readSource(dyxiaJson("dyxia-1"))
        assertNotNull(dyxia)
        assertEquals("dyxia", dyxia!!.provider)
        assertEquals("route-1", dyxia.preferredRouteId)
        assertTrue(dyxia.isCatalogSource())
        assertTrue(dyxia.isDyxiaSource())
        assertEquals(dyxia, SourceConfig.fromJson(dyxia.toJson()))
    }

    @Test
    fun `未知类型和越权字段只丢弃单条记录`() {
        val bad = listOf(
            dyxiaJson("unknown").put("provider", "other"),
            cmsJson("unknown-null-provider").put("provider", JSONObject.NULL),
            dyxiaJson("with-api").put("api", "https://api.example.com"),
            dyxiaJson("with-lan").put("allowLocalNetwork", true),
            dyxiaJson("with-headers").put("headers", JSONObject().put("referer", "https://example.com/")),
            cmsJson("cms-route").put("preferredRouteId", "route-1"),
            cmsJson("cms-route-logic").put("routeLogic", "https://logic.example.com"),
            cmsJson("cms-route-cache").put("routeCache", "https://cache.example.com"),
            cmsJson("cms-route-name").put("routeName", "线路一"),
            dyxiaJson("numeric-route").put("preferredRouteId", 7),
            dyxiaJson("bad-route").put("preferredRouteId", "bad route!"),
            dyxiaJson("blank-route", routeLogic = ""),
            dyxiaJson("http-route", routeLogic = "http://logic.example.com"),
            dyxiaJson("loop-route", routeLogic = "https://127.0.0.1"),
            dyxiaJson("private-route", routeLogic = "https://10.1.2.3"),
            dyxiaJson("lan-route", routeLogic = "https://192.168.1.20"),
            dyxiaJson("path-route", routeLogic = "https://logic.example.com/api"),
            dyxiaJson("userinfo-route", routeLogic = "https://user@logic.example.com"),
            dyxiaJson("bad-cache", routeCache = "https://cache.example.com/path"),
            dyxiaJson("long-route-name", routeName = "x".repeat(121)),
            dyxiaJson("newline-route-name", routeName = "a\nb")
        )
        bad.forEach { assertNull(it.optString("id"), Store.readSource(it)) }

        val list = JSONArray().apply {
            put(dyxiaJson("keep-dyxia"))
            bad.forEach { put(it) }
            put(cmsJson("keep-cms"))
        }
        val kept = (0 until list.length()).mapNotNull { Store.readSource(list.getJSONObject(it)) }
        assertEquals(listOf("keep-dyxia", "keep-cms"), kept.map { it.id })
        assertEquals("route-1", kept[0].preferredRouteId)
    }

    @Test
    fun `线路必须是公共 HTTPS origin，名称不超过一百二十字符`() {
        assertTrue(SourceConfig.isValidRouteOrigin("https://logic.example.com"))
        assertTrue(SourceConfig.isValidRouteOrigin("https://logic.example.com:8443"))
        assertTrue(SourceConfig.isValidRouteOrigin("https://8.8.8.8"))
        assertFalse(SourceConfig.isValidRouteOrigin("http://logic.example.com"))
        assertFalse(SourceConfig.isValidRouteOrigin("logic.example.com"))
        assertFalse(SourceConfig.isValidRouteOrigin("https://127.0.0.1"))
        assertFalse(SourceConfig.isValidRouteOrigin("https://169.254.1.1"))
        assertFalse(SourceConfig.isValidRouteOrigin("https://172.16.0.1"))
        assertFalse(SourceConfig.isValidRouteOrigin("https://192.168.0.1"))
        assertFalse(SourceConfig.isValidRouteOrigin("https://logic.example.com/api"))
        assertFalse(SourceConfig.isValidRouteOrigin("https://user@logic.example.com"))
        assertFalse(SourceConfig.isValidRouteOrigin("https://logic.example.com?x=1"))
        assertTrue(SourceConfig.isValidRouteName("线路一"))
        assertTrue(SourceConfig.isValidRouteName("x".repeat(120)))
        assertFalse(SourceConfig.isValidRouteName("x".repeat(121)))
        assertFalse(SourceConfig.isValidRouteName("a\nb"))
    }

    @Test
    fun `合法线路字段可往返并随数据迁移落盘`() {
        val directory = temporaryFolder.newFolder("route-fields")
        val raw = JSONObject().apply {
            put("sources", JSONArray().apply {
                put(dyxiaJson(
                    "dyxia-routed",
                    routeLogic = "https://logic.example.com:8443",
                    routeCache = "https://cache.example.com",
                    routeName = "线路一"
                ))
            })
            put("defaultsVersion", 4)
            put("liveDefaultsVersion", 1)
        }
        java.io.File(directory, "libretv-data.json").writeText(raw.toString(), Charsets.UTF_8)

        val store = Store(directory)
        val source = store.read { it.sources.single() }
        assertEquals("https://logic.example.com:8443", source.routeLogic)
        assertEquals("https://cache.example.com", source.routeCache)
        assertEquals("线路一", source.routeName)
        assertEquals(source, SourceConfig.fromJson(source.toJson()))

        val saved = store.save()
        assertNotNull(saved)
        saved!!.get(10, TimeUnit.SECONDS)
        val reloaded = Store(directory)
        assertEquals(source, reloaded.read { it.sources.single() })
    }

    @Test
    fun `序列化拒绝非法线路地址`() {
        val directory = temporaryFolder.newFolder("route-serialize")
        val store = Store(directory)
        store.transaction { db ->
            db.sources = mutableListOf(
                SourceConfig(
                    id = "dyxia-1", name = "线路发现", api = "", provider = "dyxia",
                    preferredRouteId = "route-1", routeLogic = "http://logic.example.com"
                )
            )
        }
        var failed = false
        try {
            store.save()
        } catch (_: IllegalArgumentException) {
            failed = true
        }
        assertTrue(failed)
    }

    @Test
    fun `损坏记录不影响同文件迁移并落盘保持线路类型`() {
        val directory = temporaryFolder.newFolder("provider-migration")
        val raw = JSONObject().apply {
            put("sources", JSONArray().apply {
                put(cmsJson("cms-1"))
                put(dyxiaJson("dyxia-1"))
                put(dyxiaJson("bad-dyxia").put("api", "https://api.example.com"))
                put(JSONObject().put("id", "bad-provider").put("name", "x").put("api", "")
                    .put("provider", "other"))
            })
            put("defaultsVersion", 4)
            put("liveDefaultsVersion", 1)
        }
        java.io.File(directory, "libretv-data.json").writeText(raw.toString(), Charsets.UTF_8)

        val store = Store(directory)
        val sources = store.read { it.sources.toList() }
        assertEquals(listOf("cms-1", "dyxia-1"), sources.map { it.id })
        assertEquals("dyxia", sources[1].provider)
        assertEquals("route-1", sources[1].preferredRouteId)

        val saved = store.save()
        assertNotNull(saved)
        saved!!.get(10, TimeUnit.SECONDS)

        val reloaded = Store(directory)
        assertEquals(sources, reloaded.read { it.sources.toList() })
    }

    @Test
    fun `序列化拒绝已被其他路径写入的非法线路配置`() {
        val directory = temporaryFolder.newFolder("provider-serialize")
        val store = Store(directory)
        store.transaction { db ->
            db.sources = mutableListOf(
                SourceConfig(id = "dyxia-1", name = "线路发现", api = "", provider = "dyxia"),
                SourceConfig(id = "bad", name = "坏源", api = "https://api.example.com", provider = "dyxia")
            )
        }
        var failed = false
        try {
            store.save()
        } catch (_: IllegalArgumentException) {
            failed = true
        }
        assertTrue(failed)
    }
}
