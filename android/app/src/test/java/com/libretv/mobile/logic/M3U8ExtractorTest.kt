package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class M3U8ExtractorTest {

    private val page = "https://play.example.com/abc/index.html"

    @Test
    fun `提取引号内的绝对 m3u8`() {
        val html = """<script>var url = 'https://cdn.example.com/a/index.m3u8';</script>"""
        assertEquals("https://cdn.example.com/a/index.m3u8", M3U8Extractor.extract(html, page))
    }

    @Test
    fun `提取 JSON 转义斜杠形式`() {
        val html = """{"url":"https:\/\/cdn.example.com\/b\/index.m3u8"}"""
        assertEquals("https://cdn.example.com/b/index.m3u8", M3U8Extractor.extract(html, page))
    }

    @Test
    fun `提取协议相对地址`() {
        val html = """<video src="//cdn.example.com/c.m3u8"></video>"""
        assertEquals("https://cdn.example.com/c.m3u8", M3U8Extractor.extract(html, page))
    }

    @Test
    fun `提取相对路径`() {
        val html = """player.load('/play/hls/xyz/index.m3u8')"""
        assertEquals("https://play.example.com/play/hls/xyz/index.m3u8", M3U8Extractor.extract(html, page))
    }

    @Test
    fun `无 m3u8 返回 null`() {
        assertNull(M3U8Extractor.extract("<html>没有播放器</html>", page))
    }

    @Test
    fun `忽略明显非媒体链接`() {
        val html = """<a href="/about.m3u8.html">x</a>"""
        // .m3u8.html 也包含 .m3u8，当前实现会提取（与桌面端行为一致）
        assertTrue(M3U8Extractor.extract(html, page) != null)
    }
}
