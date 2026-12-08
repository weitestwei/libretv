package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.libretv.mobile.model.VodItem
import org.json.JSONObject

/** 与桌面端 src/shared 逻辑逐项对照的单元测试 */
class VodTest {

    private fun vod(playFrom: String, playUrl: String): VodItem {
        val o = JSONObject()
        o.put("vod_id", 1)
        o.put("vod_name", "测试")
        o.put("vod_play_from", playFrom)
        o.put("vod_play_url", playUrl)
        return VodItem.fromJson(o)
    }

    @Test
    fun `baseApi 去掉 ac wd pg ids 参数并去除尾部斜杠`() {
        assertEquals(
            "https://x.com/api.php/provide/vod",
            Vod.baseApi("https://x.com/api.php/provide/vod?ac=detail&wd=abc&pg=1")
        )
        assertEquals(
            "https://x.com/api.php/provide/vod",
            Vod.baseApi("https://x.com/api.php/provide/vod/")
        )
    }

    @Test
    fun `refererFromApi 返回 origin`() {
        assertEquals("https://x.com/", Vod.refererFromApi("https://x.com/api.php/provide/vod"))
        assertNull(Vod.refererFromApi("not a url"))
    }

    @Test
    fun `normalizePlayUrl 处理协议相对地址`() {
        assertEquals("https://cdn.x.com/a.m3u8", Vod.normalizePlayUrl("//cdn.x.com/a.m3u8", "https://api.x.com"))
        assertEquals("http://cdn.x.com/a.m3u8", Vod.normalizePlayUrl("//cdn.x.com/a.m3u8", "http://api.x.com"))
        assertEquals(" https://a.com/b ", Vod.normalizePlayUrl(" https://a.com/b ", "").let { " $it " })
    }

    private val SEP = "\$\$\$"

    @Test
    fun `parsePlaySources 解析多线路与剧集`() {
        val v = vod(
            "line1$SEP" + "line2",
            "第1集\$https://a.com/1.m3u8#第2集\$https://a.com/2.m3u8$SEP" + "EP1\$https://b.com/1.m3u8"
        )
        val lines = Vod.parsePlaySources(v)
        assertEquals(2, lines.size)
        assertEquals("line1", lines[0].name)
        assertEquals(2, lines[0].episodes.size)
        assertEquals("第1集", lines[0].episodes[0].name)
        assertEquals("https://a.com/2.m3u8", lines[0].episodes[1].url)
        assertEquals("line2", lines[1].name)
        assertEquals("EP1", lines[1].episodes[0].name)
    }

    @Test
    fun `parsePlaySources 空线路跳过、无集名自动编号`() {
        val v = vod("a$SEP" + "b", "https://a.com/1.m3u8#https://a.com/2.m3u8")
        val lines = Vod.parsePlaySources(v)
        assertEquals(1, lines.size)
        assertEquals("第1集", lines[0].episodes[0].name)
        assertEquals("第2集", lines[0].episodes[1].name)
    }

    @Test
    fun `liveKind 判断地址类型`() {
        assertEquals("flv", Vod.liveKind("http://a.com/live.flv?x=1"))
        assertEquals("hls", Vod.liveKind("https://a.com/index.m3u8"))
        assertEquals("other", Vod.liveKind("https://a.com/movie.mp4"))
    }
}
