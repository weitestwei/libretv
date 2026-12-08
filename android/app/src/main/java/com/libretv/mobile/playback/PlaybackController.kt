package com.libretv.mobile.playback

import java.util.concurrent.CopyOnWriteArrayList

/** fullRefresh=true 表示元数据变化（需重建通知）；false 仅进度变化（只更 PlaybackState） */
typealias PlaybackStateListener = (info: PlaybackController.MediaInfo, fullRefresh: Boolean) -> Unit

/**
 * 播放控制总线 —— 进程内单例，用来解耦「前台服务」和「真正的播放器」。
 *
 * 同一进程里有两套互不持有的播放器：
 *  - 视频：PlayerActivity 里的 ExoPlayer（Kotlin 对象）
 *  - 音乐：WebView 里的 HTMLAudioElement（只能靠 evaluateJavascript 驱动）
 *
 * PlaybackService 不直接持有任何一个，只跟本总线打交道：
 *  - 命令（播放/暂停/切集/seek/停止）经 [delegate] 转发给当前活跃播放器；
 *  - 状态（标题、封面、进度、播放中）经 [publish]/[updatePosition] 上报，
 *    由服务订阅后刷新 MediaSession 与通知。
 *
 * 用 CopyOnWriteArrayList 是因为注册/注销发生在主线程，而回调可能来自任意线程。
 */
object PlaybackController {

    enum class Kind { MUSIC, VIDEO }

    /** 一次播放的元信息；封面为 http(s)/data: URL，可为空 */
    data class MediaInfo(
        val title: String = "",
        val subtitle: String = "",
        val artworkUri: String? = null,
        val durationMs: Long = 0,
        val positionMs: Long = 0,
        val playing: Boolean = false,
        val kind: Kind = Kind.MUSIC
    )

    /** 由当前活跃播放器实现；服务把通知/锁屏/媒体按键命令转发到这里 */
    interface Delegate {
        fun play()
        fun pause()
        fun toggle()
        fun next()
        fun previous()
        fun seekTo(positionMs: Long)
        /** 关闭播放器（视频 finish / 音乐 closePlayer），服务随后停止前台 */
        fun stopPlayback()
        fun currentPositionMs(): Long
        fun durationMs(): Long
        fun isPlaying(): Boolean
    }

    /** 常驻默认代理：音乐播放器（WebView 里的 <audio>），长期存在 */
    @Volatile
    private var defaultDelegate: Delegate? = null

    /** 临时覆盖代理：视频播放器（ExoPlayer），只在 PlayerActivity 存活期间生效 */
    @Volatile
    private var overrideDelegate: Delegate? = null

    private val listeners = CopyOnWriteArrayList<PlaybackStateListener>()

    @Volatile
    private var info = MediaInfo()

    fun current(): MediaInfo = info

    /** 注册音乐（常驻）命令代理 */
    fun attachDefault(newDelegate: Delegate) {
        defaultDelegate = newDelegate
    }

    /** 视频打开时接管命令；视频结束后自动回落到音乐代理 */
    fun attachOverride(newDelegate: Delegate) {
        overrideDelegate = newDelegate
    }

    fun detachOverride(target: Delegate) {
        if (overrideDelegate === target) overrideDelegate = null
    }

    /** 当前生效的代理：视频优先，否则音乐；两者都没注册时命令静默 */
    private fun activeDelegate(): Delegate? = overrideDelegate ?: defaultDelegate

    fun addListener(listener: PlaybackStateListener): () -> Unit {
        listeners.add(listener)
        return { listeners.remove(listener) }
    }

    /** 上报完整元信息（切歌 / 切集 / 播放暂停切换时调用），会重建通知并刷新会话 */
    fun publish(newInfo: MediaInfo) {
        info = newInfo
        notifyListeners(fullRefresh = true)
    }

    /** 在现有元信息基础上合并字段（例如只改 playing），避免调用方重传整包 */
    fun mutate(block: (MediaInfo) -> MediaInfo) {
        info = block(info)
        notifyListeners(fullRefresh = true)
    }

    /** 每秒进度：不重建通知，只让锁屏/通知的进度条与播放状态保持同步 */
    fun updatePosition(positionMs: Long, durationMs: Long, playing: Boolean) {
        info = info.copy(positionMs = positionMs, durationMs = durationMs, playing = playing)
        notifyListeners(fullRefresh = false)
    }

    private fun notifyListeners(fullRefresh: Boolean) {
        val snapshot = info
        for (listener in listeners) {
            try {
                listener(snapshot, fullRefresh)
            } catch (_: Exception) {
                /* 单个订阅者异常不影响其它订阅者 */
            }
        }
    }

    // ---------- 命令转发（找不到 delegate 时静默，避免服务空转崩溃）----------

    fun play() {
        activeDelegate()?.play()
    }

    fun pause() {
        activeDelegate()?.pause()
    }

    fun toggle() {
        activeDelegate()?.toggle()
    }

    fun next() {
        activeDelegate()?.next()
    }

    fun previous() {
        activeDelegate()?.previous()
    }

    fun seekTo(positionMs: Long) {
        activeDelegate()?.seekTo(positionMs)
    }


    fun stopPlayback() {
        activeDelegate()?.stopPlayback()
    }
}
