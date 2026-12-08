package com.libretv.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.libretv.mobile.net.NetworkPolicy
import com.libretv.mobile.net.NetworkPolicyException
import com.libretv.mobile.net.WebViewHttp
import org.json.JSONObject

/** FLV 解码页面；公共 HTTP(S) 流由原生策略读取，不继承 CMS/IPTV 的局域网例外。 */
class FlvPlayerActivity : AppCompatActivity() {
    companion object {
        private const val PLAYER_PAGE = "file:///android_asset/flv-player.html"
        private const val PLAYER_SCRIPT = "file:///android_asset/mpegts.min.js"

        fun start(
            context: Context,
            url: String,
            referer: String?,
            userAgent: String?,
            title: String,
            startAtSec: Long
        ) {
            NetworkPolicy.checkedUrl(url)
            context.startActivity(Intent(context, FlvPlayerActivity::class.java).apply {
                putExtra("url", url)
                putExtra("referer", referer)
                putExtra("userAgent", userAgent)
                putExtra("title", title)
            })
        }
    }

    private var webView: WebView? = null
    private var requests = WebViewHttp()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        loadPlayer(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        requests.close()
        webView?.destroy()
        webView = null
        requests = WebViewHttp()
        setIntent(intent)
        loadPlayer(intent)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun loadPlayer(intent: Intent) {
        val url = try {
            NetworkPolicy.checkedUrl(intent.getStringExtra("url").orEmpty()).toString()
        } catch (failure: NetworkPolicyException) {
            Toast.makeText(this, failure.message ?: "播放地址被网络策略拒绝", Toast.LENGTH_LONG).show()
            finish()
            return
        }
        val headers = buildMap {
            intent.getStringExtra("referer")?.takeIf { it.isNotBlank() }?.let { put("Referer", it) }
            put("User-Agent", intent.getStringExtra("userAgent")?.takeIf { it.isNotBlank() }
                ?: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 LibreTV")
        }
        val startScript = "window.__startFlv(${JSONObject.quote(url)}, " +
            "${JSONObject.quote(headers["Referer"].orEmpty())}, ${JSONObject.quote(headers["User-Agent"].orEmpty())})"
        val transport = requests
        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            // 本地 FLV 模板的公共 HTTP 流统一由 transport 执行策略后返回。
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val target = request.url.toString()
                    if (target == PLAYER_PAGE || target == PLAYER_SCRIPT) return null
                    return transport.intercept(request, headers)
                }

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    request.url.toString() != PLAYER_PAGE

                override fun onPageFinished(view: WebView, pageUrl: String) {
                    if (pageUrl == PLAYER_PAGE && requests === transport && webView === view) {
                        view.evaluateJavascript(startScript, null)
                    }
                }
            }
        }.also { view ->
            setContentView(view)
            view.loadUrl(PLAYER_PAGE)
        }
    }

    override fun onDestroy() {
        requests.close()
        webView?.destroy()
        webView = null
        super.onDestroy()
    }
}
