package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class PlaylistPrewarmerTest {
    private val context = SegmentPrefetcher.Context(null, "UA")

    private fun fetched(text: String, url: String) =
        HttpSegmentFetcher.Fetched(text.toByteArray(), url)

    @Test
    fun `解析媒体列表并返回最终地址、分片和辅助资源`() {
        val calls = mutableListOf<String>()
        val prewarmer = PlaylistPrewarmer { url, _, _ ->
            calls.add(url)
            fetched(
                """
                #EXTM3U
                #EXT-X-KEY:METHOD=AES-128,URI="key.bin"
                #EXT-X-MAP:URI="init.mp4"
                #EXTINF:4.0,
                seg0.ts
                #EXT-X-ENDLIST
                """.trimIndent(),
                "https://cdn.example.com/v/b/index.m3u8"
            )
        }
        val playlist = prewarmer.load("https://cdn.example.com/v/a/index.m3u8", context, SegmentPrefetcher.Task())
        assertNotNull(playlist)
        assertEquals("https://cdn.example.com/v/b/index.m3u8", playlist?.url)
        assertEquals(listOf("https://cdn.example.com/v/b/seg0.ts"), playlist?.segments)
        assertEquals(listOf(4.0), playlist?.durations)
        assertEquals(
            listOf(
                SegmentPrefetcher.Auxiliary("https://cdn.example.com/v/b/key.bin", true),
                SegmentPrefetcher.Auxiliary("https://cdn.example.com/v/b/init.mp4", false)
            ),
            playlist?.auxiliary
        )
        assertEquals(listOf("https://cdn.example.com/v/a/index.m3u8"), calls)
    }

    @Test
    fun `主列表只跟随第一个 variant`() {
        val calls = mutableListOf<String>()
        val prewarmer = PlaylistPrewarmer { url, _, _ ->
            calls.add(url)
            when (url) {
                "https://cdn.example.com/v/a/master.m3u8" -> fetched(
                    "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n" +
                        "#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh/index.m3u8\n",
                    url
                )
                "https://cdn.example.com/v/a/low/index.m3u8" -> fetched(
                    "#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n",
                    url
                )
                else -> null
            }
        }
        val playlist = prewarmer.load("https://cdn.example.com/v/a/master.m3u8", context, SegmentPrefetcher.Task())
        assertEquals(
            listOf("https://cdn.example.com/v/a/master.m3u8", "https://cdn.example.com/v/a/low/index.m3u8"),
            calls
        )
        assertEquals("https://cdn.example.com/v/a/low/seg0.ts", playlist?.segments?.single())
    }

    @Test
    fun `直播或不合法列表返回 null`() {
        val prewarmer = PlaylistPrewarmer { _, _, _ ->
            fetched("#EXTM3U\n#EXTINF:4.0,\nlive0.ts\n", "https://cdn.example.com/live/index.m3u8")
        }
        assertNull(prewarmer.load("https://cdn.example.com/live/index.m3u8", context, SegmentPrefetcher.Task()))
    }

    @Test
    fun `取消后不返回结果`() {
        val task = SegmentPrefetcher.Task()
        val prewarmer = PlaylistPrewarmer { _, _, _ ->
            task.cancel()
            fetched("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n", "https://cdn.example.com/v/a/index.m3u8")
        }
        assertNull(prewarmer.load("https://cdn.example.com/v/a/index.m3u8", context, task))
    }
}
