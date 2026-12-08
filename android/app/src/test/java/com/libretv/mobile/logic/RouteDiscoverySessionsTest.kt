package com.libretv.mobile.logic

import com.libretv.mobile.model.DiscoveredRoute
import com.libretv.mobile.model.RouteDiscoveryResult
import com.libretv.mobile.model.SourceConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.concurrent.ExecutionException

/**
 * 原生线路发现会话：并发刷新合并、结果只对当前源实例有效、选择必须来自本次发现且十分钟内。
 */
class RouteDiscoverySessionsTest {

    private fun source(id: String = "dyxia-1", enabled: Boolean = true, provider: String? = "dyxia") =
        SourceConfig(id = id, name = "线路发现", api = "", enabled = enabled, provider = provider)

    private fun result(fetchedAt: Long = System.currentTimeMillis(), routeId: String = "route-1") =
        RouteDiscoveryResult(
            routes = listOf(DiscoveredRoute(routeId, "测试线路", "https://logic.example.com", "https://cache.example.com")),
            fetchedAt = fetchedAt,
            errors = emptyList()
        )

    @Test
    fun `并发刷新共享一个请求且只允许三个源同时发现`() {
        val sessions = RouteDiscoverySessions()
        val first = source()
        val a = sessions.begin(first)
        val b = sessions.begin(first)
        assertTrue(a.owner)
        assertFalse(b.owner)
        assertSame(a.request, b.request)
        sessions.begin(source("dyxia-2"))
        sessions.begin(source("dyxia-3"))
        try {
            sessions.begin(source("dyxia-4"))
            fail("第四个并发发现应被拒绝")
        } catch (error: IllegalStateException) {
            assertEquals("线路发现任务过多，请稍后重试", error.message)
        }

        val cms = source("cms-1", provider = "cms")
        try {
            sessions.begin(cms)
            fail("CMS 源不能进行线路发现")
        } catch (error: IllegalArgumentException) {
            assertEquals("请启用已保存的线路发现源", error.message)
        }
        sessions.clear()
    }

    @Test
    fun `结果绑定发起时的源实例，变更后不能写入或选择`() {
        val sessions = RouteDiscoverySessions()
        val original = source()
        val lease = sessions.begin(original)
        // 同一个 ID 的新实例（例如只改了名称）不能被当成本次发现的目标。
        val changed = original.copy(name = "改名")
        try {
            sessions.complete(lease.request, changed, result())
            fail("源实例已变更时完成发现应被拒绝")
        } catch (error: IllegalStateException) {
            assertEquals("源配置已变更，请重新获取线路", error.message)
        }
        sessions.fail(lease.request, IllegalStateException("放弃"))
        try {
            sessions.select(changed, "route-1")
            fail("失败的结果不能被选择")
        } catch (error: IllegalStateException) {
            assertEquals("请先刷新线路，再从本次发现结果中选择", error.message)
        }
    }

    @Test
    fun `选择线路只接受本次结果中的 ID 且十分钟内有效`() {
        val sessions = RouteDiscoverySessions()
        val foundAt = System.currentTimeMillis()
        val source = source()
        val lease = sessions.begin(source)
        sessions.complete(lease.request, source, result(foundAt))

        try {
            sessions.select(source, "unknown", foundAt)
            fail("未在本次结果中的线路 ID 应被拒绝")
        } catch (error: IllegalStateException) {
            assertEquals("请先刷新线路，再从本次发现结果中选择", error.message)
        }
        try {
            sessions.select(source, "route-1", foundAt + 10 * 60 * 1000L + 1)
            fail("超过十分钟的结果应被拒绝")
        } catch (error: IllegalStateException) {
            assertEquals("请先刷新线路，再从本次发现结果中选择", error.message)
        }
        try {
            sessions.select(source, "bad route!")
            fail("非法线路 ID 应被拒绝")
        } catch (error: IllegalArgumentException) {
            assertEquals("线路选择参数无效", error.message)
        }

        val updated = sessions.select(source, "route-1", foundAt + 1000L)
        assertEquals("route-1", updated.preferredRouteId)
        try {
            sessions.select(source.copy(name = "同样内容新实例"), "route-1", foundAt + 2000L)
            fail("副本实例不是当前保存的源，应被拒绝")
        } catch (error: IllegalStateException) {
            assertEquals("请先刷新线路，再从本次发现结果中选择", error.message)
        }
    }

    @Test
    fun `选择成功返回带线路 ID 的新源并可重复选择`() {
        val sessions = RouteDiscoverySessions()
        val foundAt = System.currentTimeMillis()
        val source = source()
        sessions.complete(sessions.begin(source).request, source, result(foundAt))
        val saved = sessions.select(source, "route-1", foundAt + 1000L)
        assertEquals("route-1", saved.preferredRouteId)
        assertEquals("https://logic.example.com", saved.routeLogic)
        assertEquals("https://cache.example.com", saved.routeCache)
        assertEquals("测试线路", saved.routeName)
        assertEquals("dyxia", saved.provider)
        // 保存后的实例成为新的当前源，再次选择同一线路仍可通过。
        val again = sessions.select(saved, "route-1", foundAt + 2000L)
        assertEquals("route-1", again.preferredRouteId)
        assertEquals("https://logic.example.com", again.routeLogic)
    }

    @Test
    fun `停用删除或离开页面会终结在途请求并清空可选结果`() {
        val sessions = RouteDiscoverySessions()
        val source = source()
        val lease = sessions.begin(source)
        sessions.retire(source.id)
        try {
            lease.request.result.get()
            fail("retire 应终结在途请求")
        } catch (error: ExecutionException) {
            assertEquals("源配置已变更，请重新获取线路", (error.cause as IllegalStateException).message)
        }
        try {
            sessions.select(source, "route-1")
            fail("retire 后不能选择")
        } catch (error: IllegalStateException) {
            assertEquals("请先刷新线路，再从本次发现结果中选择", error.message)
        }

        val second = source("dyxia-2")
        val again = sessions.begin(second)
        sessions.complete(again.request, second, result())
        sessions.clear()
        try {
            sessions.select(second, "route-1")
            fail("clear 后不能选择")
        } catch (error: IllegalStateException) {
            assertEquals("请先刷新线路，再从本次发现结果中选择", error.message)
        }
    }
}
