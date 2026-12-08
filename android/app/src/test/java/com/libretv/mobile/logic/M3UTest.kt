package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class M3UTest {

    @Test
    fun `解析基础频道与分组`() {
        val text = """
            #EXTM3U
            #EXTINF:-1 tvg-id="cctv1" tvg-logo="http://x/logo.png" group-title="央视",CCTV-1
            http://x/cctv1.m3u8
            #EXTINF:-1 group-title="卫视",湖南卫视
            http://x/hunan.m3u8
        """.trimIndent()
        val list = M3U.parse(text)
        assertEquals(2, list.size)
        assertEquals("CCTV-1", list[0].name)
        assertEquals("央视", list[0].group)
        assertEquals("cctv1", list[0].tvgId)
        assertEquals("http://x/logo.png", list[0].logo)
        assertEquals("湖南卫视", list[1].name)
    }

    @Test
    fun `解析 EXTGRP 与 EXTVLCOPT 请求头`() {
        val text = """
            #EXTM3U
            #EXTINF:-1,频道A
            #EXTGRP:自定义组
            url=http://x/a
            #EXTGRP:自定义组
            #EXTVLCOPT:http-user-agent=TestUA
            #EXTVLCOPT:http-referrer=http://ref/
            #EXTINF:-1,频道B
            http://x/b.m3u8
        """.trimIndent()
        val list = M3U.parse(text)
        assertTrue(list.isNotEmpty())
        val b = list.first { it.name == "频道B" }
        assertEquals("TestUA", b.userAgent)
        assertEquals("http://ref/", b.referrer)
    }

    @Test
    fun `裸 URL 行作为频道`() {
        val list = M3U.parse("http://x/raw.m3u8")
        assertEquals(1, list.size)
        assertEquals("未分组", list[0].group)
    }
}
