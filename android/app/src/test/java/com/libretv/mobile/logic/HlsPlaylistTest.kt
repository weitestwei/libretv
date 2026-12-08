package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HlsPlaylistTest {

    @Test
    fun `解析点播列表并补全相对地址`() {
        val text = """
            #EXTM3U
            #EXT-X-VERSION:3
            #EXT-X-TARGETDURATION:4
            #EXTINF:4.000,
            seg0.ts
            #EXTINF:4.000,
            sub/seg1.ts
            #EXT-X-ENDLIST
        """.trimIndent()
        val parsed = HlsPlaylist.parse(text, "https://cdn.example.com/v/a/index.m3u8")
        assertEquals(
            listOf(
                "https://cdn.example.com/v/a/seg0.ts",
                "https://cdn.example.com/v/a/sub/seg1.ts"
            ),
            parsed?.segments
        )
        // EXTINF 的冒号前缀必须剥离，否则预热按秒定位会全部落到最后一片
        assertEquals(listOf(4.0, 4.0), parsed?.durations)
    }

    @Test
    fun `主列表不参与预取`() {
        val text = """
            #EXTM3U
            #EXT-X-STREAM-INF:BANDWIDTH=2000000
            720p/index.m3u8
        """.trimIndent()
        assertNull(HlsPlaylist.parse(text, "https://cdn.example.com/v/a/master.m3u8"))
    }

    @Test
    fun `直播列表不参与预取`() {
        val text = """
            #EXTM3U
            #EXT-X-TARGETDURATION:4
            #EXTINF:4.000,
            live0.ts
            #EXTINF:4.000,
            live1.ts
        """.trimIndent()
        assertNull(HlsPlaylist.parse(text, "https://cdn.example.com/live/index.m3u8"))
    }

    @Test
    fun `BYTERANGE 列表不参与预取`() {
        val text = """
            #EXTM3U
            #EXT-X-VERSION:4
            #EXTINF:4.000,
            #EXT-X-BYTERANGE:1000@0
            all.ts
            #EXT-X-ENDLIST
        """.trimIndent()
        assertNull(HlsPlaylist.parse(text, "https://cdn.example.com/v/a/index.m3u8"))
    }

    @Test
    fun `解析 KEY 和 MAP 属性地址但不当作分片`() {
        val text = """
            #EXTM3U
            #EXT-X-KEY:METHOD=AES-128,URI="key.bin"
            #EXT-X-KEY:METHOD=AES-128,URI="key.bin"
            #EXT-X-KEY:METHOD=NONE
            #EXT-X-MAP:URI="init.mp4"
            #EXTINF:4.0,
            seg0.ts
            #EXT-X-ENDLIST
        """.trimIndent()
        val parsed = HlsPlaylist.parse(text, "https://cdn.example.com/v/a/index.m3u8")
        assertEquals(listOf("https://cdn.example.com/v/a/seg0.ts"), parsed?.segments)
        assertEquals(
            listOf(
                SegmentPrefetcher.Auxiliary("https://cdn.example.com/v/a/key.bin", true),
                SegmentPrefetcher.Auxiliary("https://cdn.example.com/v/a/init.mp4", false)
            ),
            parsed?.auxiliary
        )
    }

    @Test
    fun `rotated encryption and init retain exact per segment dependencies`() {
        val parsed = HlsPlaylist.parse("""
            #EXTM3U
            #EXT-X-KEY:METHOD=AES-128,URI="first.key"
            #EXT-X-MAP:URI="init.mp4"
            #EXTINF:4,
            first.m4s
            #EXT-X-KEY:METHOD=AES-128,URI="second.key"
            #EXTINF:4,
            second.m4s
            #EXT-X-KEY:METHOD=NONE
            #EXTINF:4,
            clear.m4s
            #EXT-X-ENDLIST
        """.trimIndent(), "https://cdn.test/v/index.m3u8")!!
        assertEquals(listOf(
            listOf("https://cdn.test/v/first.key", "https://cdn.test/v/init.mp4"),
            listOf("https://cdn.test/v/second.key", "https://cdn.test/v/init.mp4", "https://cdn.test/v/first.key"),
            listOf("https://cdn.test/v/init.mp4", "https://cdn.test/v/first.key")
        ), parsed.dependencies)
        assertEquals(true, parsed.hasEndList)
    }

    @Test
    fun `unsupported structures never enter URL keyed caching`() {
        val base = "https://cdn.test/v/index.m3u8"
        val bodies = listOf(
            "#EXT-X-MAP:URI=\"all.mp4\",BYTERANGE=\"100@0\"\n#EXTINF:4,\nseg.m4s",
            "#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"key\"\n#EXTINF:4,\nseg.ts",
            "#EXT-X-KEY:METHOD=AES-128,KEYFORMAT=\"other\",URI=\"key\"\n#EXTINF:4,\nseg.ts",
            "#EXT-X-GAP\n#EXTINF:4,\nseg.ts",
            "#EXTINF:4,\nchild.m3u8",
            "#EXTINF:4,\nseg.ts\n#EXTINF:4,\nseg.ts",
            "#EXTINF:NaN,\nseg.ts",
            "#EXTINF:4,\nfile:///private.ts",
            "#EXTINF:4,\n{\$host}/seg.ts"
        )
        bodies.forEach { body -> assertNull(body, HlsPlaylist.parse("#EXTM3U\n$body\n#EXT-X-ENDLIST", base)) }
    }

    @Test
    fun `declared VOD without ENDLIST cannot claim a complete finite tail`() {
        val parsed = HlsPlaylist.parse("#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:4,\nseg.ts", "https://cdn.test/index.m3u8")!!
        assertEquals(false, parsed.hasEndList)
    }

    @Test
    fun `主列表选择第一个 variant`() {
        val text = """
            #EXTM3U
            #EXT-X-STREAM-INF:BANDWIDTH=800000
            720p/index.m3u8
            #EXT-X-STREAM-INF:BANDWIDTH=2000000
            1080p/index.m3u8
        """.trimIndent()
        assertEquals(
            "https://cdn.example.com/v/a/720p/index.m3u8",
            HlsPlaylist.firstVariant(text, "https://cdn.example.com/v/a/master.m3u8")
        )
        assertNull(HlsPlaylist.firstVariant("not a master", "https://cdn.example.com/v/a/x.m3u8"))
    }
}
