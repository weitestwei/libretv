package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SubscriptionsTest {

    @Test
    fun `TVBox sites 提取 cms 源`() {
        val json = """
            {"sites":[
              {"name":"量子资源","type":1,"api":"https://cj.lziapi.com/api.php/provide/vod"},
              {"name":"非凡","type":1,"api":"https://bfzyapi.com/api.php/provide/vod?ac=list"},
              {"name":"坏源","type":1,"api":"xx"}
            ]}
        """.trimIndent()
        val p = Subscriptions.parse(json)
        assertEquals(2, p.sources.size)
        assertEquals(1, p.skipped)
        // baseApi 会去掉查询参数
        assertEquals("https://bfzyapi.com/api.php/provide/vod", p.sources[1].second)
    }

    @Test
    fun `纯数组导入`() {
        val p = Subscriptions.parse("""[{"name":"A","api":"https://a.com/api.php/provide/vod"}]""")
        assertEquals(1, p.sources.size)
    }

    @Test
    fun `字符串数组作为源地址`() {
        val p = Subscriptions.parse("""["https://a.com/api.php/provide/vod"]""")
        assertEquals(1, p.sources.size)
    }

    @Test
    fun `m3u 内容导入为频道`() {
        val p = Subscriptions.parse("#EXTM3U\n#EXTINF:-1,CCTV1\nhttp://x/1.m3u8")
        assertEquals(1, p.channels.size)
        assertEquals("CCTV1", p.channels[0].name)
    }

    @Test
    fun `buildImport 按 api 去重`() {
        val parsed = Subscriptions.ParseResult(
            sources = listOf("A" to "https://a.com/api.php/provide/vod"),
            liveUrls = listOf("L" to "http://l.com/a.m3u8"),
            channels = emptyList(),
            skipped = 0
        )
        val existingApis = mutableSetOf("https://a.com/api.php/provide/vod")
        val existingLive = mutableSetOf<String>()
        val r = Subscriptions.buildImport(parsed, existingApis, existingLive)
        assertEquals(0, r.addedSources.size)
        assertEquals(1, r.addedLiveSources.size)
        assertEquals(1, r.skipped)
    }

    @Test
    fun `订阅中的局域网权限字段不会授予点播或直播源权限`() {
        val entries = """
            {"name":"VOD","api":"http://192.168.1.20/api.php/provide/vod","allowLocalNetwork":true,"authorizationRevision":99},
            {"name":"Live","url":"http://[fd12::20]/live.m3u","allowLocalNetwork":true,"authorizationRevision":99}
        """.trimIndent()
        for (text in listOf("[$entries]", """{"sites":[$entries]}""", """{"sources":[$entries]}""")) {
            val result = Subscriptions.buildImport(Subscriptions.parse(text), mutableSetOf(), mutableSetOf())
            assertEquals(0, result.skipped)
            assertEquals(1, result.addedSources.size)
            assertEquals(1, result.addedLiveSources.size)
            assertFalse(result.addedSources.single().allowLocalNetwork)
            assertFalse(result.addedLiveSources.single().allowLocalNetwork)
            assertEquals(0L, result.addedSources.single().authorizationRevision)
            assertEquals(0L, result.addedLiveSources.single().authorizationRevision)
        }
    }

    @Test
    fun `未带权限字段的导入源同样默认不授权`() {
        val parsed = Subscriptions.ParseResult(
            sources = listOf("VOD" to "http://192.168.1.20/api.php/provide/vod"),
            liveUrls = listOf("Live" to "http://[fd12::20]/live.m3u"),
            channels = emptyList(),
            skipped = 0
        )
        val result = Subscriptions.buildImport(parsed, mutableSetOf(), mutableSetOf())
        assertFalse(result.addedSources.single().allowLocalNetwork)
        assertFalse(result.addedLiveSources.single().allowLocalNetwork)
        assertEquals(0L, result.addedSources.single().authorizationRevision)
        assertEquals(0L, result.addedLiveSources.single().authorizationRevision)
    }

    @Test
    fun `looksLikeCmsApi 判定`() {
        assertTrue(Subscriptions.looksLikeCmsApi("https://x.com/api.php/provide/vod"))
        assertTrue(Subscriptions.looksLikeCmsApi("https://x.com/provide/vod"))
        assertFalse(Subscriptions.looksLikeCmsApi("https://x.com/index.html"))
        assertFalse(Subscriptions.looksLikeCmsApi(null))
    }

    @Test
    fun `非法内容抛错`() {
        try {
            Subscriptions.parse("<html>hi</html>")
            assertTrue(false)
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("无法识别"))
        }
    }
}
