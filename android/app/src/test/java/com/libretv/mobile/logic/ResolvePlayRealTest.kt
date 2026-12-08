package com.libretv.mobile.logic

import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.net.CmsClient
import com.libretv.mobile.net.Http
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

/**
 * 真实链路：搜索剧集 → resolvePlay 的"网页解析型"分支（HTML → m3u8 提取）。
 * 验证光速资源这类源在安卓端能拿到最终 HLS 地址。
 * 源站不可用时跳过（真实源会波动，不应让单测失败）。
 */
class ResolvePlayRealTest {

    private val gs = SourceConfig("gs", "光速资源", "https://api.guangsuapi.com/api.php/provide/vod")

    @Test
    fun `光速资源 HTML 播放页可提取 m3u8`() {
        assumeTrue(
            "网络集成测试默认关闭；使用 -PincludeNetworkTests=true 显式启用",
            System.getProperty("includeNetworkTests") == "true"
        )
        val settings = AppSettings(requestTimeoutMs = 20000)
        val items = try {
            CmsClient.search(gs, "仙逆", settings)
        } catch (e: Exception) {
            println("[resolve-test] 光速资源当前不可用，跳过：${e.message}")
            assumeTrue(false)
            return
        }
        assumeTrue("光速资源应能搜到结果", items.isNotEmpty())
        val detail = CmsClient.detail(gs, items[0].vodId, settings)
        assertTrue(detail.isNotEmpty())

        val lines = Vod.parsePlaySources(detail[0])
        assertTrue("应有播放线路", lines.isNotEmpty())
        // 选 gsm3u8 线路（直链 m3u8 的那条）
        val line = lines.firstOrNull { it.name.contains("m3u8") } ?: lines.last()
        val ep = line.episodes.last()
        println("[resolve-test] 剧集地址: ${ep.url}")

        val headers = mapOf(
            "User-Agent" to AppSettings.DEFAULT_UA,
            "Referer" to (Vod.refererFromApi(gs.api) ?: "")
        )

        var resolved: String? = null
        val kind = Vod.liveKind(ep.url)
        if (kind == "hls") {
            resolved = ep.url
        } else {
            val body = Http.getBytes(ep.url, headers, timeoutMs = 20000)
            val text = String(body, Charsets.UTF_8)
            println("[resolve-test] HTML 长度=${text.length}")
            resolved = M3U8Extractor.extract(text, ep.url)
        }
        println("[resolve-test] 解析结果: $resolved")
        assertTrue("应能解析出播放地址", !resolved.isNullOrBlank())
        assertTrue("应为 http(s) 地址", resolved!!.startsWith("http"))

        // 拉取解析后的地址，确认是 m3u8 或可播放媒体
        if (resolved.contains(".m3u8")) {
            val pl = Http.getText(resolved, headers, timeoutMs = 20000)
            println("[resolve-test] 播放列表前 80 字符: ${pl.take(80).replace("\n", " ⏎ ")}")
            assertTrue("应为 m3u8 播放列表", pl.trimStart().startsWith("#EXTM3U"))
        }
    }
}
