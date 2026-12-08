package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BuiltinLiveTest {

    @Test
    fun `内置直播包含央视卫视与凤凰频道`() {
        val channels = BuiltinLive.channels("builtin-live")
        assertEquals(40, channels.size)
        assertEquals("CCTV1", channels.first().name)
        assertTrue(channels.all { it.url.startsWith("http") })
        assertTrue(channels.any { it.name == "CCTV17" })
        assertTrue(channels.any { it.name == "浙江卫视" })
        assertTrue(channels.any { it.name == "凤凰中文" })
        assertEquals(40, channels.map { it.name }.distinct().size)
        assertTrue(channels.all { it.id.startsWith("builtin-live-") })
        // 央视 1-17 使用嵌套播放列表源，安卓端需要展平后才能交给 ExoPlayer
        assertTrue(
            channels
                .filter { it.name.startsWith("CCTV") && it.name != "CCTV5+" }
                .all { it.nested }
        )
        assertTrue(channels.first { it.name == "CCTV5+" }.nested.not())
    }
}
