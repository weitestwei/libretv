package com.libretv.mobile

import android.annotation.SuppressLint
import android.Manifest
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.core.content.ContextCompat
import com.libretv.mobile.net.ImageFetcher
import com.libretv.mobile.net.WebViewHttp

/**
 * 主界面：WebView 加载打包进 assets 的 React 界面。
 * JS 桥（Bridge）挂载在 window.libretv，方法名与桌面端 preload 完全一致。
 *
 * 资源通过 WebViewAssetLoader 以 https://appassets.androidplatform.net 提供：
 * file:// 下 ES module 会被 CORS 拦截（页面空白），虚拟 https 源同时让
 * localStorage/sessionStorage 拥有正常 origin。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var bridge: Bridge
    private lateinit var assetLoader: WebViewAssetLoader
    private lateinit var rootView: FrameLayout
    private var messageBridgeInstalled = false
    private val externalRequests = WebViewHttp()
    /** Android TV / 盒子：WebView 没有鼠标，渲染层据此自动开启遥控焦点导航。 */
    private val isTelevision: Boolean by lazy {
        (resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK) ==
            Configuration.UI_MODE_TYPE_TELEVISION
    }

    private fun isTrustedPage(url: Uri): Boolean = BridgePageSessions.isTrustedPage(url.toString())

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null

    /** React 首帧提交后由 JS 桥置位；原生 splash 等它变 true 再撤 */
    @Volatile
    private var appReady = false

    /** WebView 的 <input type="file"> 需要宿主实现文件选择器 */
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val audioPicker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        filePathCallback?.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        filePathCallback = null
    }

    /** Android 13+ 通知权限：后台播放的前台服务通知必须可见，否则系统不展示播放控制 */
    private val notificationPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* 拒绝也不阻断播放，仅没有可见通知；用户可稍后在系统设置里开启 */ }

    private fun ensureNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        // 必须在 super.onCreate 之前安装；否则启动窗口会先闪一下空 WebView
        val splashScreen = installSplashScreen()
        splashScreen.setKeepOnScreenCondition { !appReady }
        super.onCreate(savedInstanceState)

        // 边到边（沉浸式）布局 + 深色状态栏
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        // debug 包开启 WebView 远程调试（adb forward 后用 CDP 自动化 E2E）
        if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView = WebView(this)
        // WebView 默认白底：先铺成应用背景色，避免 CSS 生效前闪白
        webView.setBackgroundColor(Color.parseColor("#07090F"))
        rootView = FrameLayout(this)
        rootView.addView(webView, FrameLayout.LayoutParams(-1, -1))
        setContentView(rootView)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.apply {
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = true
                allowContentAccess = true
                mediaPlaybackRequiresUserGesture = false
                // 公共 HTTP 资源仍受 WebView 混合内容门禁；图片代理不会改变这一运行时限制。
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = true
                builtInZoomControls = false
                displayZoomControls = false
                // 保留默认 UA（含 WebView 版本）；电视设备追加标记，渲染层自动启用 D-pad 导航。
                userAgentString = userAgentString.let { base ->
                    if (isTelevision) "$base LibreTVTV/1.0" else base
                }
            }
            webViewClient = object : WebViewClientCompat() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    // 内置资源优先；所有外部 HTTP(S) 请求都由原生策略执行。
                    val local = assetLoader.shouldInterceptRequest(request.url)
                    if (local != null) return local
                    val url = request.url.toString()
                    if (request.url.scheme !in listOf("http", "https")) return null
                    val headers = request.requestHeaders
                    val accept = headers.entries.firstOrNull { it.key.equals("Accept", ignoreCase = true) }?.value
                    if (request.method == "GET" && ImageFetcher.isCacheableImage(url, accept)) {
                        val referer = headers.entries.firstOrNull { it.key.equals("Referer", ignoreCase = true) }?.value
                        return ImageFetcher.fetch(url, referer)
                    }
                    return externalRequests.intercept(request)
                }

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val url = request.url
                    if (isTrustedPage(url)) {
                        if (request.isForMainFrame) {
                            // A same-URL reload and a changed URL both retire the document.
                            // Fragment-only HashRouter changes do not create a new document.
                            if (!BridgePageSessions.isSameDocumentNavigation(view.url, url.toString())) {
                                bridge.onPageStarted(url.toString())
                            }
                        }
                        return false
                    }
                    if (request.isForMainFrame && (url.scheme == "http" || url.scheme == "https")) {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                    }
                    return true
                }

                override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                    super.onPageStarted(view, url, favicon)
                    // Also covers native loadUrl, reload, back/forward and POST navigation.
                    bridge.onPageStarted(url)
                }

                override fun onPageCommitVisible(view: WebView, url: String) {
                    super.onPageCommitVisible(view, url)
                    bridge.onPageCommitted(url)
                }

                override fun onPageFinished(view: WebView, url: String) {
                    super.onPageFinished(view, url)
                    applySafeAreaInsets()
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view == null || callback == null) return
                    if (customView != null) {
                        callback.onCustomViewHidden()
                        return
                    }
                    customView = view
                    customViewCallback = callback
                    this@MainActivity.rootView.addView(view, FrameLayout.LayoutParams(-1, -1))
                    webView.visibility = View.INVISIBLE
                    WindowInsetsControllerCompat(window, window.decorView).apply {
                        hide(WindowInsetsCompat.Type.systemBars())
                        systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    }
                }

                override fun onHideCustomView() {
                    exitWebFullscreen()
                }

                override fun onShowFileChooser(
                    webView: WebView?,
                    callback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    return try {
                        // 本地音乐导入：系统文件选择器（支持多选）
                        audioPicker.launch(arrayOf("audio/*"))
                        true
                    } catch (e: Exception) {
                        filePathCallback = null
                        false
                    }
                }
            }
        }

        bridge = Bridge(this, webView)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                webView,
                "NativeBridge",
                setOf(BridgePageSessions.TRUSTED_ORIGIN)
            ) { _, message, sourceOrigin, isMainFrame, reply ->
                bridge.onMessage(message, sourceOrigin.toString(), isMainFrame, reply)
            }
            messageBridgeInstalled = true
        } else {
            // The legacy interface cannot authenticate its calling frame. Fail explicitly instead
            // of granting every iframe native access on an outdated WebView provider.
            appReady = true
            Toast.makeText(this, "请更新 Android System WebView 后重新打开 LibreTV", Toast.LENGTH_LONG).show()
        }

        // 虚拟 https 源（WebViewAssetLoader 内部拦截，不经过网络）
        bridge.onPageStarted(BridgePageSessions.ENTRY_URL)
        webView.loadUrl(BridgePageSessions.ENTRY_URL)

        // 后台播放前台服务的通知需要通知权限（Android 13+ 需运行时申请）
        ensureNotificationPermission()

        // JS 异常/白屏时不能永远卡在 splash；慢设备上 React 挂载可能超过 10s
        webView.postDelayed({ appReady = true }, 20000)

        // 安卓返回键：先通知 WebView（页面内返回），否则退回上一页/结束
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (exitWebFullscreen()) return
                webView.evaluateJavascript(
                    "(function(){ if (window.__androidBack && window.__androidBack()) return true; return false; })()"
                ) { result ->
                    if (result != "true") {
                        if (webView.canGoBack()) webView.goBack() else finish()
                    }
                }
            }
        })
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        applySafeAreaInsets()
        // 从原生播放器返回：通知前端刷新历史，并允许再次拉起播放器
        webView.post {
            webView.evaluateJavascript(
                "(function(){ try { sessionStorage.removeItem('android-launched'); } catch(e){} " +
                    "window.dispatchEvent(new CustomEvent('native:history-changed')); })()",
                null
            )
        }
    }

    override fun onPause() {
        // 音乐播放中保留 WebView 运行；暂停/退出音乐后恢复系统默认行为
        if (!(application as App).keepWebViewRunning) webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        bridge.close()
        externalRequests.close()
        if (messageBridgeInstalled) WebViewCompat.removeWebMessageListener(webView, "NativeBridge")
        webView.destroy()
        super.onDestroy()
    }

    /** 将原生安全区注入 CSS 变量（WebView 的 env(safe-area-inset-*) 在部分机型为 0） */
    private fun applySafeAreaInsets() {
        val insets = ViewCompat.getRootWindowInsets(webView) ?: return
        val top = maxOf(
            insets.getInsets(WindowInsetsCompat.Type.statusBars()).top,
            insets.getInsets(WindowInsetsCompat.Type.displayCutout()).top
        )
        val bottom = maxOf(
            insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom,
            insets.getInsets(WindowInsetsCompat.Type.systemGestures()).bottom
        )
        // 原生 inset 是物理像素，WebView 里的 CSS px 已按 density 缩放
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        val topCss = (top / density).toInt()
        val bottomCss = (bottom / density).toInt()
        webView.post {
            webView.evaluateJavascript(
                "document.documentElement.style.setProperty('--safe-top','${topCss}px');" +
                    "document.documentElement.style.setProperty('--safe-bottom','${bottomCss}px');",
                null
            )
        }
    }

    /** 供 Bridge 调用：React 首帧已提交，可以撤掉原生 splash */
    fun markReady() {
        appReady = true
    }

    /** 退出 WebView 视频全屏；返回是否确实处于全屏 */
    private fun exitWebFullscreen(): Boolean {
        val view = customView ?: return false
        rootView.removeView(view)
        customView = null
        webView.visibility = View.VISIBLE
        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
        WindowInsetsControllerCompat(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        return true
    }

    /** 供 PlayerActivity 回写进度后通知前端刷新 */
    fun notifyHistoryChanged() {
        webView.post {
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('native:history-changed'))", null
            )
        }
    }
}
