package com.libretv.mobile.logic

/**
 * 起播前预热：抢在 ExoPlayer 创建/切换节目前拉取播放列表并解析。
 *
 * 只做数据准备，不直接登记；调用方需在持有播放代次锁时提交
 * [SegmentPrefetcher.register] + [SegmentPrefetcher.warmForTime]，
 * 避免旧播放列表晚到后清掉新播放已经建立的缓存。
 */
class PlaylistPrewarmer(
    private val fetch: (String, SegmentPrefetcher.Context, SegmentPrefetcher.Task) -> HttpSegmentFetcher.Fetched?
) {
    data class Playlist(
        val url: String,
        val segments: List<String>,
        val durations: List<Double>,
        val auxiliary: List<SegmentPrefetcher.Auxiliary>
    )

    /** 返回最终播放列表地址及其分片；主列表只跟随第一个 variant。失败或取消返回 null。 */
    fun load(url: String, ctx: SegmentPrefetcher.Context, task: SegmentPrefetcher.Task): Playlist? {
        if (task.cancelled) return null
        val first = fetch(url, ctx, task) ?: return null
        if (task.cancelled) return null
        var playlistUrl = first.finalUrl
        var text = first.body.toString(Charsets.UTF_8)
        if (HlsPlaylist.isMaster(text)) {
            val variant = HlsPlaylist.firstVariant(text, playlistUrl) ?: return null
            val media = fetch(variant, ctx, task) ?: return null
            if (task.cancelled) return null
            playlistUrl = media.finalUrl
            text = media.body.toString(Charsets.UTF_8)
        }
        val parsed = HlsPlaylist.parse(text, playlistUrl) ?: return null
        if (task.cancelled) return null
        return Playlist(playlistUrl, parsed.segments, parsed.durations, parsed.auxiliary)
    }
}
