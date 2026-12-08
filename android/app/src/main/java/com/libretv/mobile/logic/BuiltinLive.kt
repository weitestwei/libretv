package com.libretv.mobile.logic

import com.libretv.mobile.model.LiveChannel

/**
 * 内置直播源：随 APK 分发，不依赖在线订阅地址。
 * 地址与桌面端 src/main/builtinLive.ts 保持一致（2026-10 逐条验证）。
 */
object BuiltinLive {
    const val URL = "builtin:default"
    const val NAME = "内置直播（央视/卫视）"

    private const val CCTV_BASE = "http://173.208.212.130:8181"

    private data class Seed(
        val name: String,
        val group: String,
        val url: String,
        val nested: Boolean = false
    )

    private val seeds: List<Seed> = buildList {
        for (index in 1..15) {
            add(Seed("CCTV$index", "央视", "$CCTV_BASE/3m1080p/cctv$index.m3u8", nested = true))
        }
        add(Seed("CCTV16", "央视", "$CCTV_BASE/1080p/cctv16.m3u8", nested = true))
        add(Seed("CCTV17", "央视", "$CCTV_BASE/1080p/cctv17.m3u8", nested = true))
        add(Seed("CCTV5+", "央视", "http://223.78.65.165:9901/tsfile/live/0006_1.m3u8?key=txiptv&playlive=1&authid=0"))

        add(Seed("东方卫视", "卫视", "https://bp-resource-dfl.bestv.cn/155/3/video.m3u8"))
        add(Seed("东方卫视4K", "卫视", "https://bp-resource-dfl.bestv.cn/148/3/video.m3u8"))
        add(Seed("浙江卫视", "卫视", "https://ali-m-l.cztv.com/channels/lantian/channel001/1080p.m3u8"))
        add(Seed("北京卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000083.m3u8"))
        add(Seed("广东卫视", "卫视", "https://h5cul1yar48um3t.wcetv.com/hls/gdsatellite.m3u8"))
        add(Seed("深圳卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000100.m3u8"))
        add(Seed("山东卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000099.m3u8"))
        add(Seed("湖北卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000102.m3u8"))
        add(Seed("黑龙江卫视", "卫视", "https://idclive.hljtv.com:4430/live/hljws_own.m3u8"))
        add(Seed("河北卫视", "卫视", "https://event.pull.hebtv.com/live/live101.m3u8"))
        add(Seed("青海卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000111.m3u8"))
        add(Seed("广西卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000116.m3u8"))
        add(Seed("甘肃卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000119.m3u8"))
        add(Seed("西藏卫视", "卫视", "http://112.27.5.218:9901/tsfile/live/0111_1.m3u8?key=txiptv&playlive=1&authid=0"))
        add(Seed("海南卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000473.m3u8"))
        add(Seed("云南卫视", "卫视", "http://120.76.248.139/live/bfgd/4200000482.m3u8"))
        add(Seed("东南卫视", "卫视", "http://live.zohi.tv/video/s10001-fztv-3/index.m3u8"))
        add(Seed("河南卫视", "卫视", "http://111.59.139.82:11888/tsfile/live/0139_1.m3u8?key=txiptv&playlive=1&authid=0"))
        add(Seed("辽宁卫视", "卫视", "http://61.136.172.236:9901/tsfile/live/0121_1.m3u8?key=txiptv&playlive=1&authid=0"))
        add(Seed("江西卫视", "卫视", "http://112.27.5.218:9901/tsfile/live/faacts/0138_1.m3u8?key=txiptv&playlive=1&authid=0"))
        add(Seed("山西卫视", "卫视", "http://119.39.9.8:9901/tsfile/live/0118_1.m3u8"))

        add(Seed("凤凰中文", "凤凰", "https://7612-5516-affc-d88b.kylintv.tv/live/pxinhd_iphone.m3u8"))
    }

    fun channels(sourceId: String): List<LiveChannel> =
        seeds.mapIndexed { index, seed ->
            LiveChannel(
                id = "$sourceId-$index",
                name = seed.name,
                url = seed.url,
                group = seed.group,
                nested = seed.nested
            )
        }
}
