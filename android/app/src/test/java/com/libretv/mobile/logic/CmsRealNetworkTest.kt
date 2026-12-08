package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.net.CmsClient
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * 真实网络集成测试（需显式启用 `-PincludeNetworkTests=true`）。
 * 目的：验证安卓端 CMS 客户端 + 聚合链路对真实源可用。
 */
class CmsRealNetworkTest {

    private val sources = listOf(
        SourceConfig("lzi", "量子资源", "https://cj.lziapi.com/api.php/provide/vod"),
        SourceConfig("gs", "光速资源", "https://api.guangsuapi.com/api.php/provide/vod")
    )

    @Test
    fun `真实源搜索与聚合`() {
        assumeTrue(
            "网络集成测试默认关闭；使用 -PincludeNetworkTests=true 显式启用",
            System.getProperty("includeNetworkTests") == "true"
        )
        val settings = AppSettings(requestTimeoutMs = 15000)
        var aggregated = 0
        val results = org.json.JSONArray()

        for (source in sources) {
            try {
                val items = CmsClient.search(source, "水饺皇后", settings)
                println("[android-test] ${source.name} 搜索到 ${items.size} 条")
                if (items.isNotEmpty()) {
                    results.put(org.json.JSONObject().apply {
                        put("sourceId", source.id)
                        put("sourceName", source.name)
                        put("api", source.api)
                        put("items", org.json.JSONArray().apply { items.forEach { put(it.toJson()) } })
                        put("tookMs", 0)
                    })
                }
                // 详情 + 播放线路
                if (items.isNotEmpty()) {
                    val detail = CmsClient.detail(source, items[0].vodId, settings)
                    println("[android-test] ${source.name} 详情=${detail.size}，线路=${detail.firstOrNull()?.let { Vod.parsePlaySources(it).size }}")
                    assertTrue("详情应为空", detail.isNotEmpty())
                }
            } catch (e: Exception) {
                println("[android-test] ${source.name} 跳过：${e.message}")
            }
        }

        if (results.length() > 0) {
            val cards = Aggregator.aggregateResults(results)
            println("[android-test] 聚合卡片数=${cards.length()}")
            aggregated = cards.length()
        }
        assertTrue("至少一个真实源应可用（若失败请检查本机网络）", aggregated > 0)
    }
}
