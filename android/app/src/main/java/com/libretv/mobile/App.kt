package com.libretv.mobile

import android.app.Application
import android.webkit.WebView
import com.libretv.mobile.logic.Catalog
import com.libretv.mobile.logic.Store
import com.libretv.mobile.net.Http

class App : Application() {
    lateinit var store: Store
        private set

    /** 音乐播放中：MainActivity.onPause 不暂停 WebView，保证后台继续出声 */
    @Volatile
    var keepWebViewRunning: Boolean = false

    /** 主界面 WebView 引用，供音乐前台服务把播放命令回送到 JS 播放器 */
    @Volatile
    var musicWebView: WebView? = null

    /** 在主线程执行一段 JS，把播放命令回送给 WebView 里的音乐播放器 */
    fun dispatchMusicCommand(command: String, positionMs: Long = 0) {
        val webView = musicWebView ?: return
        val script = when (command) {
            "seek" -> "window.__nativePlaybackCmd && window.__nativePlaybackCmd('seek',$positionMs)"
            else -> "window.__nativePlaybackCmd && window.__nativePlaybackCmd('$command')"
        }
        webView.post { webView.evaluateJavascript(script, null) }
    }

    override fun onCreate() {
        super.onCreate()
        store = Store(this)
        // 初始化 OkHttp 磁盘缓存（图片/CMS 响应按 Cache-Control 复用，减少重复回源）
        Http.initCache(this)
        warmHomeCache()
    }

    /**
     * 启动预热：和 WebView 初始化/JS 解析并行拉一次首页。
     * 渲染层随后调用 vod.home 时，要么直接命中刚写入的快照，要么合并到这次请求。
     */
    private fun warmHomeCache() {
        Thread({
            try {
                val db = store.get()
                val sources = db.sources.filter { it.enabled && it.isCatalogSource() }
                if (sources.isNotEmpty()) {
                    val cached = store.loadHomeCache(sources)
                    if (cached == null || cached.optBoolean("stale", false)) {
                        val data = Catalog.home(sources, db.settings, true)
                        store.saveHomeCache(sources, data)
                    }
                }
            } catch (_: Exception) {
                /* 预热失败不影响正常加载 */
            }
        }, "home-warmup").apply { isDaemon = true }.start()
    }
}
