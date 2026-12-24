package com.libretv.mobile

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import com.libretv.mobile.logic.Aggregator
import com.libretv.mobile.logic.Catalog
import com.libretv.mobile.logic.PlayResolver
import com.libretv.mobile.logic.RouteDiscoverySessions
import com.libretv.mobile.logic.SourceHealth
import com.libretv.mobile.logic.Store
import com.libretv.mobile.logic.VideoCacheRegistry
import com.libretv.mobile.logic.Subscriptions
import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.Episode
import com.libretv.mobile.model.FavoriteItem
import com.libretv.mobile.model.HistoryItem
import com.libretv.mobile.model.LiveChannel
import com.libretv.mobile.model.LiveFavorite
import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.PlayLine
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.model.SourceHeaders
import com.libretv.mobile.net.CmsClient
import com.libretv.mobile.net.SearchCancellation
import com.libretv.mobile.update.UpdateManager
import com.libretv.mobile.net.DyxiaApi
import com.libretv.mobile.net.DyxiaDiscovery
import com.libretv.mobile.net.Http
import com.libretv.mobile.net.MediaHttp
import com.libretv.mobile.net.NetworkPolicy
import com.libretv.mobile.net.SourceNetworkGrants
import com.libretv.mobile.playback.PlaybackController
import com.libretv.mobile.playback.PlaybackService
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.ByteArrayOutputStream
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * JS 桥：异步回调模型，避免网络请求阻塞 WebView 的 JS 线程。
 *
 * 当前宿主通过限制 origin/main-frame 的 WebMessageListener 接收 session / invoke 消息。
 * 保留 NativeBridge.invoke(method, argsJson, callbackId) 的签名供旧宿主兼容。
 * 所有异步结果经文档专属 reply proxy 回传，页面导航后不会落入新文档。
 * 结果统一为 { ok: true, data } 或 { ok: false, error }。
 */
class Bridge(private val activity: Activity, private val webView: WebView) {

    private val app get() = activity.application as App
    private val store get() = app.store
    private val io = BridgeWorkload(
        postToUi = { task -> webView.post(task) },
        removeFromUi = { task -> webView.removeCallbacks(task); Unit }
    )
    private val pages = BridgePageSessions<JavaScriptReplyProxy>(io)
    private val musicSourceUa =
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "LibreTV/${BuildConfig.VERSION_NAME}"

    /** 在线音乐下载的临时文件（token → 文件信息） */
    private val musicDownloads = ConcurrentHashMap<String, MusicDownload>()

    private data class MusicDownload(
        val file: File,
        val size: Long,
        val contentType: String?,
        val fileName: String
    )

    private data class LocalPlayAuthorization(
        val sourceId: String?,
        val liveSourceId: String?,
        val origin: String,
        val revision: Long,
        val grant: NetworkPolicy.LocalNetworkGrant
    ) {
        val sourceKey: String get() = liveSourceId?.let { "live:$it" } ?: "vod:$sourceId"
    }

    private val playTickets = PlayTickets<LocalPlayAuthorization>()
    private val routeDiscoveries = RouteDiscoverySessions()
    private data class SearchJob(
        val page: BridgePageSessions.Page<JavaScriptReplyProxy>,
        val cancellation: SearchCancellation
    )
    private val searchJobs = ConcurrentHashMap<String, SearchJob>()

    /** 音乐前台服务命令代理：把通知/锁屏/媒体按键回送到 WebView 里的 JS 播放器 */
    private val musicPlaybackDelegate = object : PlaybackController.Delegate {
        override fun play() {
            dispatchMusicCommand("play")
        }

        override fun pause() {
            dispatchMusicCommand("pause")
        }

        override fun toggle() {
            dispatchMusicCommand("toggle")
        }

        override fun next() {
            dispatchMusicCommand("next")
        }

        override fun previous() {
            dispatchMusicCommand("previous")
        }

        override fun seekTo(positionMs: Long) {
            dispatchMusicCommand("seek", positionMs)
        }

        override fun stopPlayback() {
            dispatchMusicCommand("stop")
        }

        // 音乐进度由 JS 主动上报（music.playbackState），服务不反查，这里返回总线里的值即可
        override fun currentPositionMs(): Long = PlaybackController.current().positionMs

        override fun durationMs(): Long = PlaybackController.current().durationMs

        override fun isPlaying(): Boolean = PlaybackController.current().playing
    }

    init {
        // 把 WebView 引用与音乐命令代理登记到 Application，供前台服务使用
        app.musicWebView = webView
        PlaybackController.attachDefault(musicPlaybackDelegate)
    }

    /** UI-thread transport entry. WebView supplies the caller's origin, frame and document proxy. */
    internal fun onMessage(
        message: WebMessageCompat,
        sourceOrigin: String,
        isMainFrame: Boolean,
        reply: JavaScriptReplyProxy
    ) {
        if (io.isClosed || !isMainFrame || !BridgePageSessions.isTrustedOrigin(sourceOrigin)) return
        if (message.type != WebMessageCompat.TYPE_STRING) return
        val text = message.data ?: return
        // JSON escaping can expand the bounded args string; cap the envelope before parsing it.
        if (text.length > 6 * BridgeInputLimits.MAX_ARGS_LENGTH + 4096) return
        val payload = try { JSONObject(text) } catch (_: Exception) { return }
        when (payload.optString("type")) {
            "session" -> {
                val candidate = pages.prepare(payload.optString("prefix"), sourceOrigin, isMainFrame, reply) ?: return
                io.post(candidate.workSession) {
                    if (activity.isFinishing || activity.isDestroyed) return@post
                    // getUrl is defense in depth only: origin and main-frame authorization above
                    // comes from WebView's message listener, not this top-level URL.
                    if (!BridgePageSessions.isTrustedPage(webView.url.orEmpty())) return@post
                    val prefix = JSONObject.quote(candidate.prefix)
                    webView.evaluateJavascript(
                        "(function(){return window.top===window && window.__nativeSessionPrefix===$prefix;})()"
                    ) { matched ->
                        if (matched != "true" || activity.isFinishing || activity.isDestroyed ||
                            !BridgePageSessions.isTrustedPage(webView.url.orEmpty())
                        ) return@evaluateJavascript
                        val page = pages.activate(candidate, candidate.prefix) ?: return@evaluateJavascript
                        io.post(page.workSession) {
                            sendToPage(page, JSONObject().apply {
                                put("type", "ready")
                                put("prefix", page.prefix)
                            })
                        }
                    }
                }
            }
            "invoke" -> {
                val id = payload.opt("id") as? String
                val page = pages.request(id, reply) ?: return
                invoke(page, payload.opt("method") as? String, payload.opt("args") as? String, id!!)
            }
            "pagehide" -> {
                if (pages.hide(payload.optString("prefix"), reply)) clearPageResources()
            }
        }
    }

    /** Kept source/API compatible; the current host exposes only the origin-aware message bridge. */
    @JavascriptInterface
    fun invoke(method: String?, argsJson: String?, callbackId: String?) {
        val page = pages.request(callbackId) ?: return
        invoke(page, method, argsJson, callbackId!!)
    }

    private fun invoke(
        page: BridgePageSessions.Page<JavaScriptReplyProxy>,
        method: String?,
        argsJson: String?,
        callbackId: String
    ) {
        BridgeInputLimits.error(method, argsJson)?.let {
            deliver(page, callbackId, errorJson(it))
            return
        }
        if (method == "updates.install") {
            io.post(page.workSession) {
                val result = try { ok(UpdateManager.get(app).install(activity)) }
                    catch (e: Exception) { errorJson(e.message ?: "无法启动安装程序") }
                evaluateCallback(page, callbackId, result)
            }
            return
        }
        if (method == "vod.cancelSearch") {
            val result = try {
                val requestId = JSONObject(argsJson!!).getString("requestId")
                require(requestId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "搜索请求标识无效" }
                val job = searchJobs[requestId]
                val cancelled = job != null && job.page === page && searchJobs.remove(requestId, job)
                if (cancelled) job!!.cancellation.cancel()
                ok(cancelled)
            } catch (e: Exception) { errorJson(e.message ?: "搜索取消参数无效") }
            deliver(page, callbackId, result)
            return
        }
        var preparedArgs: JSONObject? = null
        var searchJob: SearchJob? = null
        if (method == "vod.searchPage") {
            try {
                val args = if (argsJson!!.isBlank()) JSONObject() else JSONObject(argsJson)
                val requestId = if (args.has("requestId")) args.getString("requestId") else UUID.randomUUID().toString()
                require(requestId.matches(Regex("[A-Za-z0-9_-]{1,128}"))) { "搜索请求标识无效" }
                require(searchJobs.containsKey(requestId) || searchJobs.size < 4) { "搜索任务过多，请稍后重试" }
                args.put("requestId", requestId)
                preparedArgs = args
                searchJob = SearchJob(page, SearchCancellation())
                searchJobs.put(requestId, searchJob)?.cancellation?.cancel()
            } catch (e: Exception) {
                deliver(page, callbackId, errorJson(e.message ?: "搜索参数无效"))
                return
            }
        }
        val queuedArgs = preparedArgs
        val queuedSearch = searchJob
        fun retireSearch() {
            if (queuedArgs != null && queuedSearch != null) {
                searchJobs.remove(queuedArgs.optString("requestId"), queuedSearch)
                queuedSearch.cancellation.cancel()
            }
        }
        io.execute(page.workSession, onOverload = {
            retireSearch()
            evaluateCallback(page, callbackId, errorJson("原生请求过多，请稍后重试"))
        }) {
            val result = try {
                val args = queuedArgs ?: if (argsJson!!.isBlank()) JSONObject() else JSONObject(argsJson)
                if (!io.isCurrentWork) return@execute
                dispatch(page, method!!, args, queuedSearch)
            } catch (e: Exception) {
                errorJson(e.message ?: "原生处理失败")
            } finally {
                retireSearch()
            }
            deliver(page, callbackId, result)
        }
    }

    private fun deliver(page: BridgePageSessions.Page<JavaScriptReplyProxy>, callbackId: String, result: String) {
        io.post(page.workSession) { evaluateCallback(page, callbackId, result) }
    }

    /** Called inside a generation-serialized UI delivery; the proxy targets the originating document. */
    private fun evaluateCallback(page: BridgePageSessions.Page<JavaScriptReplyProxy>, callbackId: String, result: String) {
        sendToPage(page, JSONObject().apply {
            put("type", "callback")
            put("id", callbackId)
            put("result", result)
        })
    }

    private fun sendToPage(page: BridgePageSessions.Page<JavaScriptReplyProxy>, payload: JSONObject) {
        if (activity.isFinishing || activity.isDestroyed) return
        payload.put("prefix", page.prefix)
        page.reply.postMessage(payload.toString())
    }

    private fun dispatchMusicCommand(command: String, positionMs: Long = 0) {
        val page = pages.current() ?: return
        io.post(page.workSession) {
            sendToPage(page, JSONObject().apply {
                put("type", "playback")
                put("command", command)
                put("positionMs", positionMs)
            })
        }
    }

    /** MainActivity calls this before top-level navigation/reload; every old task is retired. */
    internal fun onPageStarted(url: String) {
        pages.navigate(BridgePageSessions.isTrustedPage(url))
        clearPageResources()
    }

    /** Do not authorize the outgoing renderer while a navigation is still provisional. */
    internal fun onPageCommitted(url: String) {
        val session = pages.commit(BridgePageSessions.isTrustedPage(url)) ?: return
        io.post(session) {
            if (activity.isFinishing || activity.isDestroyed) return@post
            webView.evaluateJavascript("window.__nativeSessionConnect && window.__nativeSessionConnect()", null)
        }
    }

    private fun clearPageResources() {
        searchJobs.values.forEach { it.cancellation.cancel() }
        searchJobs.clear()
        routeDiscoveries.clear()
        playTickets.clear()
        musicDownloads.values.forEach { it.file.delete() }
        musicDownloads.clear()
        if (app.musicWebView === webView) app.keepWebViewRunning = false
    }

    /** MainActivity calls this before destroying its WebView. */
    fun close() {
        if (!io.close()) return
        pages.navigate(false)
        clearPageResources()
        if (app.musicWebView === webView) {
            app.musicWebView = null
            // PlaybackController is process-wide; release the delegate that captures this Activity.
            PlaybackController.attachDefault(inactiveMusicPlaybackDelegate)
        }
    }

    private companion object {
        val inactiveMusicPlaybackDelegate = object : PlaybackController.Delegate {
            override fun play() = Unit
            override fun pause() = Unit
            override fun toggle() = Unit
            override fun next() = Unit
            override fun previous() = Unit
            override fun seekTo(positionMs: Long) = Unit
            override fun stopPlayback() = Unit
            override fun currentPositionMs() = 0L
            override fun durationMs() = 0L
            override fun isPlaying() = false
        }
    }

    private fun dispatch(
        page: BridgePageSessions.Page<JavaScriptReplyProxy>,
        method: String,
        args: JSONObject,
        searchJob: SearchJob? = null
    ): String {
        val session = page.workSession
        return when (method) {
            // ---------- 源 ----------
            "sources.list" -> ok(store.read { db -> JSONArray().apply { db.sources.forEach { put(it.toJson()) } } })
            "sources.add" -> sourcesAdd(args)
            "sources.update" -> sourcesUpdate(args)
            "sources.discover" -> sourcesDiscover(session, args)
            "sources.selectRoute" -> sourcesSelectRoute(args)
            "sources.remove" -> {
                val id = args.optString("id")
                store.transactionAndPersist { db ->
                    routeDiscoveries.retire(id)
                    val removed = db.sources.filter { it.id == id }
                    db.sources.removeAll { it.id == id }
                    if (removed.isNotEmpty()) {
                        SourceNetworkGrants.invalidate("vod:$id", removed.maxOf { it.authorizationRevision })
                        MediaHttp.revokeSource("vod:$id")
                        playTickets.revokeSource(sourceId = id)
                    }
                }
                Catalog.clearCache()
                ok(true)
            }
            "sources.test" -> sourcesTest(args)
            "sources.reorder" -> sourcesReorder(args)
            // ---------- 点播 ----------
            "vod.search" -> search(args)
            "vod.searchPage" -> searchPage(page, args, searchJob)
            "vod.home" -> home(args)
            "vod.browse" -> browse(args)
            "vod.detail" -> detail(args)
            "vod.resolvePlay" -> resolvePlay(session, args)
            // ---------- 收藏 / 历史 ----------
            "favorites.list" -> ok(store.read { db -> JSONArray().apply { db.favorites.forEach { put(it.toJson()) } } })
            "favorites.toggle" -> favoritesToggle(args)
            "history.list" -> ok(store.read { db -> JSONArray().apply { db.history.forEach { put(it.toJson()) } } })
            "history.upsert" -> historyUpsert(args)
            "history.remove" -> {
                store.transactionAndPersist { it.history.removeAll { item -> item.key == args.optString("key") } }
                ok(true)
            }
            "history.clear" -> {
                store.transactionAndPersist { it.history.clear() }
                ok(true)
            }
            "history.get" -> {
                val item = store.read { db -> db.history.find { it.key == args.optString("key") } }
                ok(item?.toJson() ?: JSONObject.NULL)
            }
            // ---------- 直播 ----------
            "live.sources.list" -> ok(store.read { db -> JSONArray().apply { db.liveSources.forEach { put(it.toJson()) } } })
            "live.sources.add" -> liveSourcesAdd(args)
            "live.sources.update" -> liveSourcesUpdate(args)
            "live.sources.remove" -> {
                val id = args.optString("id")
                store.transactionAndPersist { db ->
                    val removed = db.liveSources.filter { it.id == id }
                    db.liveSources.removeAll { it.id == id }
                    db.liveCache.remove(id)
                    db.inlineChannels.remove(id)
                    if (removed.isNotEmpty()) {
                        SourceNetworkGrants.invalidate("live:$id", removed.maxOf { it.authorizationRevision })
                        MediaHttp.revokeSource("live:$id")
                        playTickets.revokeSource(liveSourceId = id)
                    }
                }
                ok(true)
            }
            "live.channels" -> liveChannels(session, args)
            "live.favorites.list" -> ok(store.read { db -> JSONArray().apply { db.liveFavorites.forEach { put(it.toJson()) } } })
            "live.favorites.toggle" -> liveFavoritesToggle(args)
            "live.channel.add" -> liveChannelAdd(args)
            // ---------- 订阅 / 设置 ----------
            "subscription.import" -> importSubscription(args)
            "settings.get" -> ok(store.read { it.settings.toJson() })
            "settings.update" -> settingsUpdate(args)
            // ---------- 播放器 ----------
            "player.play" -> playerPlay(session, args)
            // 音乐播放中保持 WebView 运行（后台/锁屏继续播放）
            "music.background" -> {
                val active = args.optBoolean("active", false)
                io.post(session) {
                    if (app.musicWebView === webView) app.keepWebViewRunning = active
                }
                ok(true)
            }
            // ---------- 音乐前台服务：后台/锁屏/通知栏控制 ----------
            "music.playbackStart" -> musicPlaybackStart(session, args)
            "music.playbackState" -> musicPlaybackState(args)
            "music.playbackStop" -> {
                PlaybackService.stop(activity)
                ok(true)
            }
            // 自定义音源清单：原生读取，避免 WebView 的 CORS 限制
            "music.fetchText" -> {
                val url = args.optString("url").trim()
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    errorJson("仅支持 http/https 地址")
                } else {
                    val headers = mapOf(
                        "User-Agent" to musicSourceUa,
                        "Accept" to "application/json, text/plain, */*"
                    )
                    ok(Http.getTextLimited(url, headers, 15000, 5 * 1024 * 1024))
                }
            }
            // 在线音源表单提交：原生请求，避免 WebView 的 CORS 与 Mixed Content 限制
            "music.postForm" -> {
                val url = args.optString("url").trim()
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    errorJson("仅支持 http/https 地址")
                } else {
                    val formObj = args.optJSONObject("form") ?: JSONObject()
                    val formBuilder = okhttp3.FormBody.Builder()
                    val keys = formObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        formBuilder.add(key, formObj.optString(key, ""))
                    }
                    val request = okhttp3.Request.Builder()
                        .url(url)
                        .addHeader("User-Agent", musicSourceUa)
                        .addHeader("Accept", "application/json, text/plain, */*")
                        .post(formBuilder.build())
                        .build()
                    ok(Http.requestText(request, timeoutMs = 15000, maxBytes = 2 * 1024 * 1024))
                }
            }
            // 多音源受控请求与音频文件头预检：与桌面端一致，只走 Http.callFactory 公网策略
            "music.request" -> musicRequest(args)
            "music.probeAudio" -> musicProbeAudio(args)
            // 在线音乐下载：原生拉流，避免音频 CDN 的 CORS 限制
            "music.downloadStart" -> musicDownloadStart(args)
            "music.downloadChunk" -> musicDownloadChunk(args)
            "music.downloadSave" -> musicDownloadSave(args)
            "music.downloadRelease" -> {
                musicDownloads.remove(args.optString("token"))?.file?.delete()
                ok(true)
            }
            // ---------- 系统 ----------
            // React 首帧提交后由 JS 调用，撤掉原生启动页
            "app.ready" -> {
                (activity as? MainActivity)?.markReady()
                ok(true)
            }
            "system.version" -> ok(BuildConfig.VERSION_NAME)
            "updates.status" -> ok(UpdateManager.get(app).status())
            "updates.check" -> ok(UpdateManager.get(app).check())
            "updates.download" -> ok(UpdateManager.get(app).download())
            "updates.cancel" -> ok(UpdateManager.get(app).cancel())
            "system.cacheStats" -> ok(Catalog.cacheStats().apply {
                put("videoBytes", VideoCacheRegistry.stats(app.cacheDir)["bytes"] ?: 0L)
            })
            "system.cacheClear" -> {
                NetworkPolicy.revokeAllSources()
                SourceNetworkGrants.revokeAll()
                MediaHttp.revokeAllSessions()
                VideoCacheRegistry.clearAll(app.cacheDir)
                playTickets.clear()
                Catalog.clearCache()
                Http.clearCache()
                store.clearHomeCache()
                ok(true)
            }
            "system.clearData" -> systemClearData(args)
            "system.openExternal" -> {
                val uri = android.net.Uri.parse(args.optString("url").trim())
                if (uri.scheme?.lowercase() !in listOf("http", "https") || uri.host.isNullOrBlank()) {
                    errorJson("仅支持 http/https 地址")
                } else {
                    try {
                        activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
                        ok(true)
                    } catch (e: Exception) {
                        errorJson(e.message ?: "无法打开链接")
                    }
                }
            }
            else -> errorJson("未知方法: $method")
        }
    }

    // ==================== 源 ====================

    private fun sourcesAdd(args: JSONObject): String {
        val provider = if (args.has("provider")) args.opt("provider").also {
            require(it == "cms" || it == "dyxia") { "源类型无效" }
        } as String else null
        require(listOf("preferredRouteId", "routeLogic", "routeCache", "routeName").none { args.has(it) }) {
            "请从已发现线路中选择"
        }
        val api = args.optString("api").trim()
        val referer = args.optString("referer", "").trim().ifBlank { null }
        val userAgent = args.optString("userAgent", "").trim().ifBlank { null }
        val discoveryOnly = provider == "dyxia"
        if (discoveryOnly) {
            require(args.opt("api") is String && api.isEmpty() &&
                referer == null && userAgent == null &&
                (!args.has("headers") || args.isNull("headers")) &&
                (!args.has("allowLocalNetwork") || args.opt("allowLocalNetwork") == false)) {
                "线路发现源不接受 API 地址、请求头或局域网权限"
            }
        }
        val name = args.optString("name").trim()
        require(name.length <= 120 && !Regex("[\\r\\n\\u0000]").containsMatchIn(name)) { "源名称无效" }
        val source = SourceConfig(
            id = UUID.randomUUID().toString(),
            name = name.ifBlank { if (discoveryOnly) "电影侠线路发现" else hostOf(api) },
            api = if (discoveryOnly) "" else api,
            enabled = true,
            headers = if (referer != null || userAgent != null) SourceHeaders(referer, userAgent) else null,
            createdAt = System.currentTimeMillis(),
            allowLocalNetwork = !discoveryOnly && args.opt("allowLocalNetwork") == true,
            provider = provider
        )
        store.transactionAndPersist { it.sources.add(source) }
        return ok(source.toJson())
    }

    private fun sourcesDiscover(session: BridgeWorkload.Session, args: JSONObject): String {
        val id = args.opt("id") as? String ?: throw IllegalArgumentException("源 ID 无效")
        val (lease, timeoutMs) = store.read { db ->
            val source = db.sources.find { it.id == id } ?: error("请启用已保存的线路发现源")
            routeDiscoveries.begin(source) to db.settings.requestTimeoutMs
        }
        val request = lease.request
        if (lease.owner) {
            try {
                val result = DyxiaDiscovery.discover(timeoutMs = timeoutMs,
                    isCancelled = { request.isCancelled() || !io.isCurrent(session) })
                check(io.isCurrent(session)) { "页面已关闭，请重新获取线路" }
                store.read { db -> routeDiscoveries.complete(request, db.sources.find { it.id == id }, result) }
            } catch (error: Exception) {
                routeDiscoveries.fail(request, error)
            }
        }
        val result = try {
            request.result.get(16, TimeUnit.SECONDS)
        } catch (error: java.util.concurrent.ExecutionException) {
            throw (error.cause as? Exception ?: error)
        }
        return ok(result.toJson())
    }

    private fun sourcesSelectRoute(args: JSONObject): String {
        val id = args.opt("id") as? String ?: throw IllegalArgumentException("线路选择参数无效")
        val routeId = args.opt("routeId") as? String ?: throw IllegalArgumentException("线路选择参数无效")
        val updated = store.transactionAndPersist { db ->
            val index = db.sources.indexOfFirst { it.id == id }
            require(index >= 0) { "请先刷新线路，再从本次发现结果中选择" }
            routeDiscoveries.select(db.sources[index], routeId).also { db.sources[index] = it }
        }
        Catalog.clearCache()
        store.clearHomeCache()
        return ok(updated.toJson())
    }

    private fun sourcesUpdate(args: JSONObject): String {
        val allowedFields = setOf("id", "name", "api", "provider", "enabled", "headers", "allowLocalNetwork")
        require(args.keys().asSequence().all { it in allowedFields }) { "源配置包含未知字段" }
        val id = args.optString("id")
        val change = store.transactionAndPersist { db ->
            val idx = db.sources.indexOfFirst { it.id == id }
            if (idx == -1) return@transactionAndPersist null
            val old = db.sources[idx]
            require(!args.has("provider") || args.opt("provider") == (old.provider ?: "cms")) { "编辑时不能更换源类型" }
            require(!args.has("enabled") || args.opt("enabled") is Boolean) { "源启用状态无效" }
            require(!args.has("allowLocalNetwork") || args.opt("allowLocalNetwork") is Boolean) { "局域网授权状态无效" }
            val api = args.optString("api", old.api).trim()
            if (old.provider == "dyxia") {
                require(api.isEmpty() && (!args.has("api") || args.opt("api") is String) &&
                    (!args.has("headers") || args.isNull("headers")) && args.opt("allowLocalNetwork") != true) {
                    "线路发现源不接受 API 地址、请求头或局域网权限"
                }
            }
            routeDiscoveries.retire(id)
            val originChanged = NetworkPolicy.originOf(api) != NetworkPolicy.originOf(old.api)
            val enabled = args.optBoolean("enabled", old.enabled)
            val headers = if (args.has("headers")) SourceHeaders.fromJson(args.optJSONObject("headers")) else old.headers
            val allowed = if (originChanged) false else if (args.has("allowLocalNetwork"))
                args.opt("allowLocalNetwork") == true else old.allowLocalNetwork
            val scopeChanged = api != old.api || enabled != old.enabled || headers != old.headers ||
                allowed != old.allowLocalNetwork
            val updated = old.copy(
                name = args.optString("name", old.name),
                api = api,
                enabled = enabled,
                headers = headers,
                allowLocalNetwork = allowed,
                authorizationRevision = nextAuthorizationRevision(old.authorizationRevision, scopeChanged)
            )
            db.sources[idx] = updated
            if (scopeChanged) {
                SourceNetworkGrants.advanceRevision("vod:$id", updated.authorizationRevision)
                MediaHttp.revokeSource("vod:$id")
                playTickets.revokeSource(sourceId = id)
            }
            old to updated
        } ?: return ok(JSONObject.NULL)
        val (old, updated) = change
        if (updated.api != old.api) SourceHealth.markUp(id)
        if (updated.authorizationRevision != old.authorizationRevision) Catalog.clearCache()
        return ok(updated.toJson())
    }

    private fun sourcesTest(args: JSONObject): String {
        val id = args.optString("id")
        val (candidate, settings) = store.read { db -> db.sources.find { it.id == id } to db.settings }
        val source = candidate
            ?: return ok(JSONObject().apply { put("sourceId", id); put("ok", false); put("latencyMs", 0); put("error", "源不存在") })
        if (source.isDyxiaSource()) {
            val started = System.currentTimeMillis()
            return try {
                val home = DyxiaApi.home(source, settings.requestTimeoutMs)
                SourceHealth.markUp(id)
                ok(JSONObject().apply {
                    put("sourceId", id)
                    put("ok", true)
                    put("latencyMs", System.currentTimeMillis() - started)
                    if (home.items.isEmpty()) put("error", "连通，但首页暂无内容（可用）")
                })
            } catch (e: Exception) {
                ok(JSONObject().apply {
                    put("sourceId", id)
                    put("ok", false)
                    put("latencyMs", System.currentTimeMillis() - started)
                    put("error", e.message ?: "线路请求失败")
                })
            }
        }
        if (!source.isCatalogSource()) return ok(JSONObject().apply {
            put("sourceId", id); put("ok", false); put("latencyMs", 0); put("error", CmsClient.UNSUPPORTED_MESSAGE)
        })
        val started = System.currentTimeMillis()
        return try {
            val items = CmsClient.search(source, "测试", settings)
            val latency = System.currentTimeMillis() - started
            // 手动测活成功立即解除冷却
            SourceHealth.markUp(id)
            ok(JSONObject().apply {
                put("sourceId", id)
                put("ok", true)
                put("latencyMs", latency)
                if (items.isEmpty()) put("error", "连通，但该关键词无结果（可用）")
            })
        } catch (e: Exception) {
            ok(JSONObject().apply {
                put("sourceId", id)
                put("ok", false)
                put("latencyMs", System.currentTimeMillis() - started)
                put("error", e.message ?: "未知错误")
            })
        }
    }

    private fun sourcesReorder(args: JSONObject): String {
        val idsArr = args.optJSONArray("ids")
            ?: return ok(store.read { db -> JSONArray().apply { db.sources.forEach { put(it.toJson()) } } })
        val ids = (0 until idsArr.length()).map { idsArr.optString(it) }
        val ordered = store.transactionAndPersist { db ->
            val byId = db.sources.associateBy { it.id }
            val reordered = ids.distinct().mapNotNull { byId[it] }.toMutableList()
            for (source in db.sources) {
                if (ids.none { it == source.id }) reordered.add(source)
            }
            db.sources = reordered
            reordered.toList()
        }
        return ok(JSONArray().apply { ordered.forEach { put(it.toJson()) } })
    }

    // ==================== 点播 ====================

    private fun search(args: JSONObject): String {
        val keyword = args.optString("keyword")
        val (sources, settings) = store.read { db -> db.sources.filter { it.enabled && it.isCatalogSource() } to db.settings }
        val raw = CmsClient.aggregateSearch(keyword, sources, settings)
        return ok(Aggregator.aggregateResults(raw))
    }

    private fun searchPage(
        pageSession: BridgePageSessions.Page<JavaScriptReplyProxy>,
        args: JSONObject,
        job: SearchJob?
    ): String {
        val keyword = args.optString("keyword")
        val page = args.optInt("page", 1)
        require(keyword.length <= 200 && page in 1..1000) { "搜索参数无效" }
        val requestId = args.optString("requestId")
        val cancellation = job?.cancellation ?: SearchCancellation()
        val (sources, settings) = store.read { db -> db.sources.filter { it.enabled && it.isCatalogSource() } to db.settings }
        val raw = CmsClient.aggregateSearch(keyword, sources, settings, page, { snapshot, done ->
            if (io.isCurrent(pageSession.workSession) && !cancellation.isCancelled()) {
                val progress = JSONObject().apply {
                    put("requestId", requestId)
                    put("response", CmsClient.searchPageResponse(keyword, page, snapshot))
                    put("completedSources", snapshot.length())
                    put("totalSources", sources.size)
                    put("done", done)
                }
                io.post(pageSession.workSession) {
                    sendToPage(pageSession, JSONObject().put("type", "search-progress").put("progress", progress))
                }
            }
        }, cancellation)
        check(io.isCurrent(pageSession.workSession) && !cancellation.isCancelled()) { "搜索已取消" }
        return ok(CmsClient.searchPageResponse(keyword, page, raw))
    }

    private fun home(args: JSONObject): String {
        val (sources, settings) = store.read { db -> db.sources.filter { it.enabled && it.isCatalogSource() } to db.settings }
        val force = args.optBoolean("force", false)
        if (!force) {
            store.loadHomeCache(sources)?.let { return ok(it) }
        }
        val data = Catalog.home(sources, settings, force)
        store.saveHomeCache(sources, data)
        return ok(data)
    }

    private fun browse(args: JSONObject): String {
        val (sources, settings) = store.read { db -> db.sources.filter { it.enabled && it.isCatalogSource() } to db.settings }
        return ok(
            Catalog.browse(
                categoryId = args.optString("category", "latest"),
                page = args.optInt("page", 1),
                year = args.optString("year", ""),
                sort = args.optString("sort", "new"),
                sources = sources,
                settings = settings
            )
        )
    }

    private fun detail(args: JSONObject): String {
        val sourceId = args.optString("sourceId")
        val vodId = args.optString("vodId")
        val (candidate, settings) = store.read { db -> db.sources.find { it.id == sourceId } to db.settings }
        val source = candidate ?: return errorJson("源不存在")
        if (!source.isCatalogSource()) return errorJson(CmsClient.UNSUPPORTED_MESSAGE)
        return ok(Catalog.getDetail(source, vodId, settings, fresh = args.optBoolean("fresh", false)))
    }

    /** 播放地址解析；只有原生确认的同源授权才会签发一次性票据。 */
    private fun resolvePlay(session: BridgeWorkload.Session, args: JSONObject): String {
        val url = NetworkPolicy.checkedUrl(args.optString("url").trim()).toString()
        val sourceId = args.optString("sourceId").ifBlank { null }
        val liveSourceId = args.optString("liveSourceId").ifBlank { null }
        val (settings, authorization) = store.read { db ->
            require(db.sources.none { it.id == sourceId && !it.isCatalogSource() }) { CmsClient.UNSUPPORTED_MESSAGE }
            val playbackSource = db.sources.find { it.id == sourceId }
            require(playbackSource == null || !playbackSource.isDyxiaSource() ||
                !playbackSource.routeLogic.isNullOrBlank()) { DyxiaApi.ROUTE_REQUIRED_MESSAGE }
            db.settings to localPlayAuthorization(db, url, sourceId, liveSourceId)
        }
        val info = MediaHttp.session(
            authorization?.origin,
            consentValid = { authorization != null && isPlayAuthorizationCurrent(authorization) },
            sourceGrantKey = authorization?.sourceKey
        ).use { network ->
            PlayResolver.resolve(
                url,
                args.optString("referer").ifBlank { null },
                args.optString("userAgent").ifBlank { null },
                settings,
                network
            )
        }
        val result = PlayResolver.toJson(info)
        if (authorization != null && info.localNetworkOrigin == authorization.origin &&
            NetworkPolicy.originOf(info.url) == authorization.origin && io.isCurrent(session)
        ) {
            store.read { db ->
                if (isPlayAuthorizationCurrent(db, authorization)) {
                    result.put("playTicket", playTickets.issue(
                        session, info.url, sourceId, liveSourceId, info.kind, authorization
                    ))
                }
            }
        }
        return ok(result)
    }

    private fun localPlayAuthorization(
        db: Store.Db,
        url: String,
        sourceId: String?,
        liveSourceId: String?
    ): LocalPlayAuthorization? {
        if (sourceId != null && liveSourceId != null) return null
        val targetOrigin = NetworkPolicy.originOf(url) ?: return null
        if (liveSourceId != null) {
            val source = db.liveSources.find {
                it.id == liveSourceId && it.enabled && it.allowLocalNetwork
            } ?: return null
            val origin = NetworkPolicy.originOf(source.url) ?: return null
            val cached = db.liveCache[liveSourceId] ?: return null
            if (origin != targetOrigin || cached.localNetworkOrigin != origin ||
                cached.authorizationRevision != source.authorizationRevision ||
                cached.channels.none { canonicalPlaybackUrl(it.url) == url }
            ) return null
            val grant = SourceNetworkGrants.forLiveSource(source) ?: return null
            return LocalPlayAuthorization(null, liveSourceId, origin, source.authorizationRevision, grant)
        }
        val source = db.sources.find {
            it.id == sourceId && it.enabled && it.allowLocalNetwork
        } ?: return null
        val origin = NetworkPolicy.originOf(source.api) ?: return null
        if (origin != targetOrigin) return null
        val grant = SourceNetworkGrants.forSource(source) ?: return null
        return LocalPlayAuthorization(sourceId, null, origin, source.authorizationRevision, grant)
    }

    private fun isPlayAuthorizationCurrent(authorization: LocalPlayAuthorization): Boolean =
        store.read { isPlayAuthorizationCurrent(it, authorization) }

    private fun isPlayAuthorizationCurrent(db: Store.Db, authorization: LocalPlayAuthorization): Boolean {
        if (authorization.grant.isRevoked) return false
        return if (authorization.liveSourceId != null) {
            db.liveSources.any {
                it.id == authorization.liveSourceId && it.enabled && it.allowLocalNetwork &&
                    it.authorizationRevision == authorization.revision &&
                    NetworkPolicy.originOf(it.url) == authorization.origin
            } && db.liveCache[authorization.liveSourceId]?.let {
                it.authorizationRevision == authorization.revision && it.localNetworkOrigin == authorization.origin
            } == true
        } else {
            db.sources.any {
                it.id == authorization.sourceId && it.enabled && it.allowLocalNetwork &&
                    it.authorizationRevision == authorization.revision &&
                    NetworkPolicy.originOf(it.api) == authorization.origin
            }
        }
    }

    private fun canonicalPlaybackUrl(url: String): String? = try {
        NetworkPolicy.checkedUrl(url).toString()
    } catch (_: Exception) { null }

    private fun nextAuthorizationRevision(revision: Long, changed: Boolean): Long {
        if (!changed) return revision
        check(revision < Long.MAX_VALUE) { "授权版本已达上限，请删除并重新添加此源" }
        return revision + 1L
    }

    // ==================== 收藏 / 历史 ====================

    private fun favoritesToggle(args: JSONObject): String {
        val key = args.optString("key")
        val added = store.transactionAndPersist { db ->
            val idx = db.favorites.indexOfFirst { it.key == key }
            if (idx >= 0) {
                db.favorites.removeAt(idx)
                false
            } else {
                db.favorites.add(
                    0,
                    FavoriteItem(
                        key = key,
                        title = args.optString("title"),
                        pic = args.optString("pic", "").ifBlank { null },
                        sourceId = args.optString("sourceId"),
                        sourceName = args.optString("sourceName"),
                        vodId = args.optString("vodId"),
                        addedAt = System.currentTimeMillis()
                    )
                )
                true
            }
        }
        return ok(added)
    }

    private fun historyUpsert(args: JSONObject): String {
        val item = com.libretv.mobile.logic.StoreInputs.history(args, System.currentTimeMillis())
        store.transaction { db ->
            if (Store.upsertHistory(db, item)) store.persist()
        }
        return ok(item.toJson())
    }

    // ==================== 直播 ====================

    private fun liveSourcesAdd(args: JSONObject): String {
        val url = args.optString("url").trim()
        val item = LiveSourceConfig(
            id = UUID.randomUUID().toString(),
            name = args.optString("name").trim().ifBlank { hostOf(url) },
            url = url,
            enabled = true,
            createdAt = System.currentTimeMillis(),
            allowLocalNetwork = args.opt("allowLocalNetwork") == true
        )
        store.transactionAndPersist { it.liveSources.add(item) }
        return ok(item.toJson())
    }

    private fun liveSourcesUpdate(args: JSONObject): String {
        val id = args.optString("id")
        val updated = store.transactionAndPersist { db ->
            val old = db.liveSources.find { it.id == id } ?: return@transactionAndPersist null
            val url = args.optString("url", old.url).trim()
            val originChanged = NetworkPolicy.originOf(url) != NetworkPolicy.originOf(old.url)
            val enabled = args.optBoolean("enabled", old.enabled)
            val headers = if (args.has("headers")) SourceHeaders.fromJson(args.optJSONObject("headers")) else old.headers
            val allowed = if (originChanged) false else if (args.has("allowLocalNetwork"))
                args.opt("allowLocalNetwork") == true else old.allowLocalNetwork
            val scopeChanged = url != old.url || enabled != old.enabled || headers != old.headers ||
                allowed != old.allowLocalNetwork
            val revision = nextAuthorizationRevision(old.authorizationRevision, scopeChanged)
            val current = Store.updateLiveSource(db, id) {
                it.copy(
                    name = args.optString("name", old.name), url = url, enabled = enabled,
                    headers = headers, allowLocalNetwork = allowed, authorizationRevision = revision
                )
            }
            if (scopeChanged) {
                SourceNetworkGrants.advanceRevision("live:$id", revision)
                MediaHttp.revokeSource("live:$id")
                playTickets.revokeSource(liveSourceId = id)
            }
            current
        }
        return ok(updated?.toJson() ?: JSONObject.NULL)
    }

    private fun liveChannels(session: BridgeWorkload.Session, args: JSONObject): String {
        val forceRefresh = args.optBoolean("forceRefresh", false)
        val (sources, settings) = store.read { db -> db.liveSources.filter { it.enabled } to db.settings }
        if (sources.isEmpty()) return ok(JSONArray())
        // io.isCurrentWork 走 ThreadLocal，仅在 bridge worker 线程上有效（子线程恒为 false），
        // 本次 dispatch 的工作线程会话即 session，故统一用显式 session 判定等价替代。
        fun isCurrent(): Boolean = io.isCurrent(session)
        // 并发上限与桌面同口径：settings.searchConcurrency 钳制 1..20（字段恒有合法默认 10）
        val limit = settings.searchConcurrency.coerceIn(1, 20).coerceAtMost(sources.size)
        val executor = java.util.concurrent.Executors.newFixedThreadPool(limit) { task ->
            Thread(task, "live-channels").apply { isDaemon = true }
        }
        try {
            val futures = sources.map { source ->
                executor.submit(java.util.concurrent.Callable<JSONObject?> {
                    liveChannelsOne(source, settings, forceRefresh, ::isCurrent)
                })
            }
            val out = JSONArray()
            for ((index, future) in futures.withIndex()) {
                if (!isCurrent()) throw java.io.InterruptedIOException("页面请求已取消")
                val entry = try {
                    future.get()
                } catch (failure: java.util.concurrent.ExecutionException) {
                    val cause = failure.cause
                    if (cause is java.io.InterruptedIOException && !isCurrent()) throw cause
                    // 子线程内部已按单源隔离兜底；此处兜不住的按该源错误条目就地补齐，不中断整批
                    if (cause is java.io.InterruptedIOException) liveChannelsFallback(sources[index], cause.message ?: "拉取超时")
                    else liveChannelsFallback(sources[index], cause?.message ?: "拉取失败")
                } catch (failure: InterruptedException) {
                    futures.forEach { it.cancel(true) }
                    Thread.currentThread().interrupt()
                    throw java.io.InterruptedIOException("页面请求已取消")
                }
                if (entry != null) out.put(entry)
            }
            return ok(out)
        } finally {
            executor.shutdownNow()
        }
    }

    /** 单源异常条目的兜底拼装；源已失效/改源时返回 null（与各单源分支的跳过语义一致）。 */
    private fun liveChannelsFallback(source: LiveSourceConfig, error: String): JSONObject? =
        store.read { db ->
            sameLiveSource(db, source)?.let { current ->
                channelsJson(current.id, current.name, db.liveCache[source.id]?.channels.orEmpty().toList()).apply {
                    put("error", error)
                }
            }
        }

    /** 单源拉取（在有界线程池子线程上执行）；返回 null 表示该源当前无效/已改源，跳过输出。 */
    private fun liveChannelsOne(
        source: LiveSourceConfig,
        settings: AppSettings,
        forceRefresh: Boolean,
        isCurrent: () -> Boolean
    ): JSONObject? {
        if (!isCurrent()) throw java.io.InterruptedIOException("页面请求已取消")
        val cached = store.read { db ->
            if (sameLiveSource(db, source) == null) null else db.liveCache[source.id]
        }
        if (source.url == com.libretv.mobile.logic.BuiltinLive.URL) {
            return channelsJson(source.id, source.name, com.libretv.mobile.logic.BuiltinLive.channels(source.id))
        }
        if (source.url.isBlank()) {
            val channels = store.read { db ->
                if (sameLiveSource(db, source) == null) emptyList() else db.inlineChannels[source.id].orEmpty().toList()
            }
            return channelsJson(source.id, source.name, channels)
        }
        val fresh = cached != null && cached.authorizationRevision == source.authorizationRevision &&
            System.currentTimeMillis() - cached.updatedAt < 6 * 60 * 60 * 1000 && !forceRefresh
        if (fresh) {
            return channelsJson(source.id, source.name, cached!!.channels)
        }
        try {
            val grant = store.read { db ->
                sameLiveSource(db, source)?.let(SourceNetworkGrants::forLiveSource)
            }
            val headers = Http.headersOf(source.headers, settings.defaultUserAgent)
            val timeout = maxOf(settings.requestTimeoutMs, 20000)
            val response = if (grant != null) Http.getTextWithOrigin(grant, source.url, headers, timeout)
                else Http.getTextWithOrigin(source.url, headers, timeout)
            val channels = com.libretv.mobile.logic.M3U.parse(response.text).mapIndexed { index, channel ->
                LiveChannel(
                    id = "${source.id}-$index", name = channel.name, url = channel.url,
                    group = channel.group, logo = channel.logo, tvgId = channel.tvgId,
                    headers = if (channel.userAgent != null || channel.referrer != null)
                        SourceHeaders(channel.referrer, channel.userAgent) else source.headers
                )
            }
            if (!isCurrent() || Thread.currentThread().isInterrupted) throw java.io.InterruptedIOException("页面请求已取消")
            val committed = store.transaction { db ->
                val current = sameLiveSource(db, source) ?: return@transaction null
                val origin = response.localNetworkOrigin?.takeIf {
                    current.allowLocalNetwork && grant?.isRevoked == false && it == NetworkPolicy.originOf(current.url)
                }
                db.liveCache[source.id] = Store.LiveCacheEntry(
                    channels, System.currentTimeMillis(), origin, current.authorizationRevision
                )
                store.persist()
                current
            }
            return committed?.let { channelsJson(it.id, it.name, channels) }
        } catch (failure: java.io.InterruptedIOException) {
            if (!isCurrent() || Thread.currentThread().isInterrupted) throw failure
            val fallback = store.read { db ->
                sameLiveSource(db, source)?.let { it to db.liveCache[source.id]?.channels.orEmpty().toList() }
            }
            return fallback?.let { (current, channels) ->
                channelsJson(current.id, current.name, channels).apply {
                    put("error", failure.message ?: "拉取超时")
                }
            }
        } catch (failure: Exception) {
            val fallback = store.read { db ->
                sameLiveSource(db, source)?.let { it to db.liveCache[source.id]?.channels.orEmpty().toList() }
            }
            return fallback?.let { (current, channels) ->
                channelsJson(current.id, current.name, channels).apply {
                    put("error", failure.message ?: "拉取失败")
                }
            }
        }
    }

    private fun sameLiveSource(db: Store.Db, source: LiveSourceConfig): LiveSourceConfig? =
        db.liveSources.find {
            it.id == source.id && it.enabled && it.url == source.url && it.headers == source.headers &&
                it.allowLocalNetwork == source.allowLocalNetwork && it.authorizationRevision == source.authorizationRevision
        }

    private fun channelsJson(sourceId: String, sourceName: String, channels: List<LiveChannel>): JSONObject =
        JSONObject().apply {
            put("sourceId", sourceId)
            put("sourceName", sourceName)
            put("channels", JSONArray().apply { channels.forEach { put(it.toJson()) } })
        }

    private fun liveFavoritesToggle(args: JSONObject): String {
        val url = args.optString("url")
        val id = args.optString("id")
        val added = store.transactionAndPersist { db ->
            val idx = db.liveFavorites.indexOfFirst { it.url == url || (id.isNotEmpty() && it.id == id) }
            if (idx >= 0) {
                db.liveFavorites.removeAt(idx)
                false
            } else {
                db.liveFavorites.add(
                    0,
                    LiveFavorite(
                        id = id.ifEmpty { UUID.randomUUID().toString() },
                        name = args.optString("name"),
                        url = url,
                        group = args.optString("group"),
                        sourceId = args.optString("sourceId"),
                        addedAt = System.currentTimeMillis()
                    )
                )
                true
            }
        }
        return ok(added)
    }

    private fun liveChannelAdd(args: JSONObject): String {
        val item = LiveChannel(
            id = UUID.randomUUID().toString(),
            name = args.optString("name"),
            url = args.optString("url"),
            group = args.optString("group", "未分组"),
            logo = args.optString("logo", "").ifBlank { null },
            tvgId = args.optString("tvgId", "").ifBlank { null },
            headers = SourceHeaders.fromJson(args.optJSONObject("headers"))
        )
        val sourceId = "manual-inline"
        store.transactionAndPersist { db ->
            db.inlineChannels[sourceId] = db.inlineChannels[sourceId].orEmpty() + item
            if (db.liveSources.none { it.id == sourceId }) {
                db.liveSources.add(
                    LiveSourceConfig(
                        id = sourceId,
                        name = "手动添加",
                        url = "",
                        enabled = true,
                        createdAt = System.currentTimeMillis()
                    )
                )
            }
        }
        return ok(item.toJson())
    }

    // ==================== 订阅 / 设置 ====================

    private fun importSubscription(args: JSONObject): String {
        val settings = store.read { it.settings }
        var text = args.optString("text", "")
        var sourceName = ""
        if (args.has("url")) {
            val url = args.optString("url")
            text = Http.getText(
                url,
                Http.headersOf(null, settings.defaultUserAgent),
                maxOf(settings.requestTimeoutMs, 20000)
            )
            sourceName = hostOf(url)
        }
        if (text.isBlank()) return errorJson("订阅内容为空")

        val parsed = Subscriptions.parse(text)
        // Build/dedupe against the database at commit time, after downloading and parsing.
        val result = store.transactionAndPersist { db ->
            val built = Subscriptions.buildImport(
                parsed,
                db.sources.map { it.api.lowercase() }.toMutableSet(),
                db.liveSources.map { it.url.lowercase() }.filter { it.isNotEmpty() }.toMutableSet()
            )
            db.sources.addAll(built.addedSources)
            db.liveSources.addAll(built.addedLiveSources)
            if (built.channels.isNotEmpty()) {
                val sourceId = "import-${UUID.randomUUID()}"
                db.inlineChannels[sourceId] = built.channels.toList()
                db.liveSources.add(
                    LiveSourceConfig(
                        id = sourceId,
                        name = sourceName.ifBlank { "导入的直播列表" },
                        url = "",
                        enabled = true,
                        createdAt = System.currentTimeMillis()
                    )
                )
            }
            built
        }
        return ok(JSONObject().apply {
            put("addedSources", JSONArray().apply { result.addedSources.forEach { put(it.toJson()) } })
            put("addedLiveSources", JSONArray().apply { result.addedLiveSources.forEach { put(it.toJson()) } })
            put("skipped", result.skipped)
        })
    }

    private fun settingsUpdate(args: JSONObject): String {
        val settings = store.transactionAndPersist { db ->
            com.libretv.mobile.logic.StoreInputs.settingsUpdate(args, db.settings).also { db.settings = it }
        }
        return ok(settings.toJson())
    }

    private fun systemClearData(args: JSONObject): String {
        store.transactionAndPersist { db ->
            if (args.optBoolean("history", false)) db.history.clear()
            if (args.optBoolean("favorites", false)) db.favorites.clear()
            if (args.optBoolean("liveFavorites", false)) db.liveFavorites.clear()
            if (args.optBoolean("liveCache", false)) db.liveCache.clear()
        }
        return ok(true)
    }

    // ==================== 播放器 ====================

    private fun playerPlay(session: BridgeWorkload.Session, args: JSONObject): String {
        val url = NetworkPolicy.checkedUrl(args.optString("url").trim()).toString()
        val referer = args.optString("referer", "").ifBlank { null }
        val userAgent = args.optString("userAgent", "").ifBlank { null }
        val kind = args.optString("kind", "other").takeIf { it in setOf("hls", "flv", "other") } ?: "other"
        val sourceId = args.optString("sourceId").ifBlank { null }
        val liveSourceId = args.optString("liveSourceId").ifBlank { null }
        val authorization = playTickets.consume(
            args.optString("playTicket"), session, url, sourceId, liveSourceId, kind
        )?.takeIf(::isPlayAuthorizationCurrent)
        val startAt = args.optDouble("startAt", 0.0).takeIf { it.isFinite() && it >= 0.0 } ?: 0.0
        val title = args.optString("title", "")
        val historyKey = args.optString("historyKey", "").ifBlank { null }

        val lines = mutableListOf<PlayLine>()
        val linesJson = args.optJSONArray("lines")
        if (linesJson != null) {
            for (i in 0 until linesJson.length()) {
                val lineObj = linesJson.optJSONObject(i) ?: continue
                val eps = mutableListOf<Episode>()
                val epsJson = lineObj.optJSONArray("episodes")
                if (epsJson != null) {
                    for (j in 0 until epsJson.length()) {
                        val ep = epsJson.optJSONObject(j) ?: continue
                        val epUrl = ep.optString("url")
                        if (epUrl.isNotBlank()) {
                            eps.add(Episode(ep.optString("name", "第${j + 1}集"), epUrl))
                        }
                    }
                }
                if (eps.isNotEmpty()) lines.add(PlayLine(lineObj.optString("name", "线路${i + 1}"), eps))
            }
        }

        if (kind == "flv" && authorization != null) return errorJson("Android FLV 暂不支持局域网授权，请使用 HLS 或 MP4")
        val completion = java.util.concurrent.CompletableFuture<String>()
        if (!io.post(session) {
            try {
                if (activity.isFinishing || activity.isDestroyed) {
                    completion.complete(errorJson("页面已关闭"))
                    return@post
                }
                val current = authorization?.takeIf(::isPlayAuthorizationCurrent)
                if (kind == "flv") {
                    FlvPlayerActivity.start(activity, url, referer, userAgent, title, 0L)
                } else {
                    PlayerActivity.start(activity, PlayerActivity.PlayRequest(
                        url = url, referer = referer, userAgent = userAgent, title = title,
                        pic = args.optString("pic").ifBlank { null },
                        startAtMs = (startAt * 1000).toLong(), historyKey = historyKey,
                        vodId = args.optString("vodId").ifBlank { null }, sourceId = sourceId,
                        sourceName = args.optString("sourceName"),
                        episodeIndex = args.optInt("episodeIndex", 0), episodeName = args.optString("episodeName"),
                        lineIndex = args.optInt("lineIndex", 0), lineName = args.optString("lineName").ifBlank { null },
                        nested = args.optBoolean("nested", false), live = args.optBoolean("live", false),
                        lines = lines, kind = kind, liveSourceId = liveSourceId,
                        localNetworkOrigin = current?.origin, authorizationRevision = current?.revision
                    ))
                }
                completion.complete(ok(JSONObject().put("started", true)))
            } catch (failure: Exception) {
                completion.complete(errorJson(failure.message ?: "无法启动播放器"))
            }
        }) return errorJson("页面已关闭")
        return completion.get(5, TimeUnit.SECONDS)
    }

    // ==================== 在线音乐下载 ====================

    /** 音乐开始播放：拉起前台服务，登记标题/作者/封面/时长 */
    private fun musicPlaybackStart(session: BridgeWorkload.Session, args: JSONObject): String {
        val info = PlaybackController.MediaInfo(
            title = args.optString("title", "LibreTV Music"),
            subtitle = args.optString("artist", ""),
            artworkUri = args.optString("artwork", "").takeIf { it.startsWith("http") },
            durationMs = (args.optDouble("duration", 0.0) * 1000).toLong().coerceAtLeast(0),
            positionMs = (args.optDouble("position", 0.0) * 1000).toLong().coerceAtLeast(0),
            playing = args.optBoolean("playing", true),
            kind = PlaybackController.Kind.MUSIC
        )
        // 切到主线程启动前台服务（startForegroundService 需在允许的前台窗口内调用）
        io.post(session) {
            if (!activity.isFinishing && !activity.isDestroyed && app.musicWebView === webView) {
                PlaybackService.start(activity, info)
                app.keepWebViewRunning = true
            }
        }
        return ok(true)
    }

    /** 音乐播放状态/进度上报（切歌、播放暂停、每秒 timeupdate） */
    private fun musicPlaybackState(args: JSONObject): String {
        val type = args.optString("type", "position")
        if (type == "metadata") {
            // 切歌：重建通知与会话（标题/封面/时长变化）
            PlaybackController.publish(
                PlaybackController.MediaInfo(
                    title = args.optString("title", "LibreTV Music"),
                    subtitle = args.optString("artist", ""),
                    artworkUri = args.optString("artwork", "").takeIf { it.startsWith("http") },
                    durationMs = (args.optDouble("duration", 0.0) * 1000).toLong().coerceAtLeast(0),
                    positionMs = (args.optDouble("position", 0.0) * 1000).toLong().coerceAtLeast(0),
                    playing = args.optBoolean("playing", true),
                    kind = PlaybackController.Kind.MUSIC
                )
            )
        } else if (type == "playing") {
            // 仅播放/暂停切换：合并字段，避免重传整包
            PlaybackController.mutate {
                it.copy(playing = args.optBoolean("playing", false))
            }
        } else {
            // 每秒进度：不重建通知，只更新会话进度
            PlaybackController.updatePosition(
                (args.optDouble("position", 0.0) * 1000).toLong().coerceAtLeast(0),
                (args.optDouble("duration", 0.0) * 1000).toLong().coerceAtLeast(0),
                args.optBoolean("playing", false)
            )
        }
        return ok(true)
    }

    private fun musicDownloadStart(args: JSONObject): String {
        val url = args.optString("url").trim()
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            return errorJson("仅支持 http/https 地址")
        }
        // 清理上次异常退出留下的临时文件
        val staleBefore = System.currentTimeMillis() - 6 * 60 * 60 * 1000
        activity.cacheDir.listFiles { file ->
            file.name.startsWith("music-dl-") && file.lastModified() < staleBefore
        }?.forEach { it.delete() }
        val limit = 80L * 1024 * 1024
        val request = okhttp3.Request.Builder()
            .url(url)
            .apply { applyMusicHeaders(this, sanitizeMusicHeaders(args.optJSONObject("headers")), "audio/*,*/*;q=0.8") }
            .build()
        val call = Http.callFactory().newCall(request)
        call.timeout().timeout(180_000, TimeUnit.MILLISECONDS)
        call.execute().use { resp ->
            if (!resp.isSuccessful) return errorJson("下载失败 HTTP ${resp.code}")
            val body = resp.body ?: return errorJson("空响应")
            if (body.contentLength() > limit) return errorJson("音频文件超过 80MB")
            val token = UUID.randomUUID().toString()
            val file = File(activity.cacheDir, "music-dl-$token.bin")
            var total = 0L
            try {
                body.byteStream().use { input ->
                    file.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            if (!io.isCurrentWork || Thread.currentThread().isInterrupted) {
                                throw java.io.InterruptedIOException("下载已取消")
                            }
                            val read = input.read(buffer)
                            if (read <= 0) break
                            total += read
                            if (total > limit) {
                                file.delete()
                                return errorJson("音频文件超过 80MB")
                            }
                            output.write(buffer, 0, read)
                        }
                    }
                }
            } catch (e: Exception) {
                file.delete()
                return errorJson(e.message ?: "下载失败")
            }
            if (total == 0L) {
                file.delete()
                return errorJson("音频文件为空")
            }
            val contentType = resp.header("Content-Type")
            val rawName = sanitizeAudioName(args.optString("fileName"))
                ?: defaultAudioName(url, contentType)
            val ext = sniffMusicAudioFile(file)
            val fileName = if (ext.isNotBlank()) {
                rawName.substringBeforeLast('.', rawName) + "." + ext
            } else {
                rawName
            }
            musicDownloads[token] = MusicDownload(file, total, contentType, fileName)
            if (!io.isCurrentWork) {
                musicDownloads.remove(token)?.file?.delete()
                return errorJson("下载已取消")
            }
            return ok(
                JSONObject().apply {
                    put("token", token)
                    put("size", total)
                    put("contentType", contentType ?: JSONObject.NULL)
                    put("fileName", fileName)
                }
            )
        }
    }

    private val musicAllowedHeaders = mapOf(
        "referer" to "Referer",
        "origin" to "Origin",
        "user-agent" to "User-Agent",
        "accept" to "Accept",
        "range" to "Range",
        "x-requested-with" to "X-Requested-With",
        "x-jam-version" to "X-Jam-Version",
        "x-jam-call" to "X-Jam-Call"
    )

    private fun sanitizeMusicHeaders(raw: JSONObject?): Map<String, String> {
        if (raw == null) return emptyMap()
        if (raw.length() > 12) throw IllegalArgumentException("音乐源请求头数量过多")
        val result = linkedMapOf<String, String>()
        val keys = raw.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val canonical = musicAllowedHeaders[key.lowercase()]
                ?: throw IllegalArgumentException("不支持的音乐源请求头：" + key.take(40))
            val value = raw.optString(key, "").trim()
            val limit = if (canonical == "User-Agent") 1024 else 2048
            if (value.isBlank() || value.length > limit || value.any { it == '\r' || it == '\n' || it.code == 0 }) {
                throw IllegalArgumentException("音乐源请求头无效")
            }
            result[canonical] = value
        }
        return result
    }

    private fun applyMusicHeaders(
        builder: okhttp3.Request.Builder,
        headers: Map<String, String>,
        defaultAccept: String
    ) {
        val ua = headers.entries.firstOrNull { it.key.equals("User-Agent", ignoreCase = true) }?.value
            ?: musicSourceUa
        val accept = headers.entries.firstOrNull { it.key.equals("Accept", ignoreCase = true) }?.value
            ?: defaultAccept
        builder.addHeader("User-Agent", ua)
        builder.addHeader("Accept", accept)
        headers.forEach { (key, value) ->
            if (!key.equals("User-Agent", ignoreCase = true) && !key.equals("Accept", ignoreCase = true)) {
                builder.addHeader(key, value)
            }
        }
    }

    private fun musicRequest(args: JSONObject): String = try {
        val url = args.optString("url", "").trim()
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            throw IllegalArgumentException("仅支持 http/https 地址")
        }
        val method = if (args.optString("method", "GET").equals("POST", ignoreCase = true)) "POST" else "GET"
        val headers = sanitizeMusicHeaders(args.optJSONObject("headers"))
        val timeoutMs = args.optLong("timeoutMs", 15000L).coerceIn(1000L, 30000L)
        val maxBytes = args.optLong("maxBytes", 8L * 1024 * 1024).coerceIn(1024L, 16L * 1024 * 1024).toInt()
        val builder = okhttp3.Request.Builder().url(url)
        applyMusicHeaders(builder, headers, "application/json, text/plain, */*")
        if (method == "POST") {
            val form = args.optJSONObject("form") ?: JSONObject()
            if (form.length() > 64) throw IllegalArgumentException("表单字段过多")
            val body = okhttp3.FormBody.Builder()
            val keys = form.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = form.optString(key, "")
                if (key.isBlank() || key.length > 128 || value.length > 8192) {
                    throw IllegalArgumentException("表单字段无效")
                }
                body.add(key, value)
            }
            builder.post(body.build())
        }
        val request = builder.build()
        val call = Http.callFactory().newCall(request)
        call.timeout().timeout(timeoutMs, TimeUnit.MILLISECONDS)
        call.execute().use { response ->
            if (!response.isSuccessful) throw java.io.IOException("音源返回 HTTP " + response.code)
            val body = response.body ?: throw java.io.IOException("音源响应为空")
            val bytes = body.bytes()
            if (bytes.size > maxBytes) throw java.io.IOException("音乐源响应过大")
            val charset = body.contentType()?.charset(Charsets.UTF_8) ?: Charsets.UTF_8
            val decoded = bytes.toString(charset)
            ok(JSONObject().apply {
                put("text", decoded)
                put("contentType", body.contentType()?.toString() ?: "application/json; charset=UTF-8")
                put("status", response.code)
            })
        }
    } catch (e: Exception) {
        errorJson(e.message ?: "音乐源请求失败")
    }

    private fun musicProbeAudio(args: JSONObject): String = try {
        val url = args.optString("url", "").trim()
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            throw IllegalArgumentException("仅支持 http/https 地址")
        }
        val headers = sanitizeMusicHeaders(args.optJSONObject("headers"))
        val timeoutMs = args.optLong("timeoutMs", 12000L).coerceIn(1000L, 30000L)
        val request = okhttp3.Request.Builder()
            .url(url)
            .apply { applyMusicHeaders(this, headers, "audio/*,*/*;q=0.8") }
            .header("Range", headers.entries.firstOrNull { it.key.equals("Range", ignoreCase = true) }?.value ?: "bytes=0-2047")
            .build()
        val call = Http.callFactory().newCall(request)
        call.timeout().timeout(timeoutMs, TimeUnit.MILLISECONDS)
        call.execute().use { response ->
            if (!response.isSuccessful) throw java.io.IOException("音频探测 HTTP " + response.code)
            val body = response.body ?: throw java.io.IOException("音频探测响应为空")
            val out = ByteArrayOutputStream()
            body.byteStream().use { input ->
                val buffer = ByteArray(2048)
                while (out.size() < 2048) {
                    val read = input.read(buffer, 0, minOf(buffer.size, 2048 - out.size()))
                    if (read <= 0) break
                    out.write(buffer, 0, read)
                }
            }
            val bytes = out.toByteArray()
            val contentType = response.header("Content-Type")
            val contentRange = response.header("Content-Range") ?: ""
            val totalMatch = Regex("/(\\d+)\\s*$").find(contentRange)
            val totalSize = totalMatch?.groupValues?.get(1)?.toLongOrNull()
                ?: body.contentLength().takeIf { it > 0 } ?: bytes.size.toLong()
            val magic = sniffMusicAudioExt(bytes)
            val mime = contentType?.lowercase() ?: ""
            val ext = magic.ifBlank {
                when {
                    "flac" in mime -> "flac"
                    "wav" in mime -> "wav"
                    "ogg" in mime || "opus" in mime -> "ogg"
                    "mp4" in mime || "m4a" in mime -> "m4a"
                    "aac" in mime -> "aac"
                    else -> "mp3"
                }
            }
            val ok = bytes.isNotEmpty() && (magic.isNotBlank() || !mime.startsWith("text/html"))
            ok(JSONObject().apply {
                put("ok", ok)
                put("status", response.code)
                put("contentType", contentType ?: JSONObject.NULL)
                put("totalSize", totalSize)
                put("ext", ext)
            })
        }
    } catch (e: Exception) {
        errorJson(e.message ?: "音频探测失败")
    }

    private fun sniffMusicAudioFile(file: File): String = try {
        file.inputStream().use { input ->
            val head = ByteArray(16)
            val read = input.read(head)
            sniffMusicAudioExt(if (read == head.size) head else head.copyOf(read.coerceAtLeast(0)))
        }
    } catch (_: Exception) {
        ""
    }

    private fun sniffMusicAudioExt(head: ByteArray): String {
        if (head.size >= 4) {
            if (head[0] == 0x66.toByte() && head[1] == 0x4c.toByte() && head[2] == 0x61.toByte() && head[3] == 0x43.toByte()) return "flac"
            if (head[0] == 0x49.toByte() && head[1] == 0x44.toByte() && head[2] == 0x33.toByte()) return "mp3"
            if (head[0] == 0x4f.toByte() && head[1] == 0x67.toByte() && head[2] == 0x67.toByte() && head[3] == 0x53.toByte()) return "ogg"
            if (head[0] == 0x52.toByte() && head[1] == 0x49.toByte() && head[2] == 0x46.toByte() && head[3] == 0x46.toByte()) return "wav"
            if (head[0] == 0x46.toByte() && head[1] == 0x4f.toByte() && head[2] == 0x52.toByte() && head[3] == 0x4d.toByte()) return "aiff"
            if (head[0] == 0x1a.toByte() && head[1] == 0x45.toByte() && head[2] == 0xdf.toByte() && head[3] == 0xa3.toByte()) return "webm"
        }
        if (head.size >= 8 && head[4] == 0x66.toByte() && head[5] == 0x74.toByte() && head[6] == 0x79.toByte() && head[7] == 0x70.toByte()) return "m4a"
        if (head.size >= 2 && head[0] == 0xff.toByte() && (head[1].toInt() and 0xe0) == 0xe0) return "mp3"
        return ""
    }

    private fun musicDownloadChunk(args: JSONObject): String {
        val entry = musicDownloads[args.optString("token")]
            ?: return errorJson("下载已失效，请重试")
        val offset = args.optLong("offset", 0L)
        val length = args.optInt("length", 0).coerceIn(1, 1024 * 1024)
        if (offset < 0 || offset >= entry.size) return ok("")
        val count = minOf(length.toLong(), entry.size - offset).toInt()
        RandomAccessFile(entry.file, "r").use { raf ->
            raf.seek(offset)
            val buffer = ByteArray(count)
            var read = 0
            while (read < count) {
                val n = raf.read(buffer, read, count - read)
                if (n <= 0) break
                read += n
            }
            val bytes = if (read == count) buffer else buffer.copyOf(read)
            return ok(Base64.encodeToString(bytes, Base64.NO_WRAP))
        }
    }

    private fun musicDownloadSave(args: JSONObject): String {
        val entry = musicDownloads[args.optString("token")]
            ?: return errorJson("下载已失效，请重试")
        val fileName = sanitizeAudioName(args.optString("fileName")) ?: entry.fileName
        val mime = entry.contentType
            ?.substringBefore(';')
            ?.trim()
            ?.ifBlank { null }
            ?: mimeForName(fileName)
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = activity.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(
                        MediaStore.Downloads.RELATIVE_PATH,
                        Environment.DIRECTORY_DOWNLOADS + "/LibreTV"
                    )
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                exportPendingDownload(
                    insert = { resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) },
                    openOutput = { uri -> resolver.openOutputStream(uri) },
                    openInput = { entry.file.inputStream() },
                    publish = { uri ->
                        values.clear()
                        values.put(MediaStore.Downloads.IS_PENDING, 0)
                        resolver.update(uri, values, null, null)
                    },
                    delete = { uri -> resolver.delete(uri, null, null); Unit },
                    checkActive = {
                        if (!io.isCurrentWork || Thread.currentThread().isInterrupted) {
                            throw java.io.InterruptedIOException("保存已取消")
                        }
                    }
                )
                ok(JSONObject().apply { put("path", "Download/LibreTV/$fileName") })
            } else {
                val dir = activity.getExternalFilesDir(Environment.DIRECTORY_MUSIC)
                    ?: activity.filesDir
                if (!dir.exists()) dir.mkdirs()
                val target = File(dir, fileName)
                entry.file.copyTo(target, overwrite = true)
                ok(JSONObject().apply { put("path", target.absolutePath) })
            }
        } catch (e: Exception) {
            errorJson(e.message ?: "保存失败")
        }
    }

    private fun sanitizeAudioName(value: String?): String? {
        val cleaned = (value ?: "")
            .replace(Regex("[\\\\/:*?\"<>|\\r\\n]+"), "_")
            .trim()
            .take(120)
        return cleaned.ifBlank { null }
    }

    private fun defaultAudioName(url: String, contentType: String?): String {
        val path = try {
            java.net.URI(url).rawPath ?: ""
        } catch (e: Exception) {
            ""
        }
        val raw = path.substringAfterLast('/').ifBlank { "audio" }
        val decoded = try {
            java.net.URLDecoder.decode(raw, "UTF-8")
        } catch (e: Exception) {
            raw
        }
        val cleaned = sanitizeAudioName(decoded) ?: "audio"
        if (cleaned.contains('.')) return cleaned
        val ext = when {
            contentType?.contains("mpeg", true) == true ||
                contentType?.contains("mp3", true) == true -> "mp3"
            contentType?.contains("flac", true) == true -> "flac"
            contentType?.contains("ogg", true) == true ||
                contentType?.contains("opus", true) == true -> "ogg"
            contentType?.contains("mp4", true) == true ||
                contentType?.contains("m4a", true) == true -> "m4a"
            contentType?.contains("wav", true) == true -> "wav"
            else -> "mp3"
        }
        return "$cleaned.$ext"
    }

    private fun mimeForName(name: String): String =
        when (name.substringAfterLast('.', "").lowercase()) {
            "mp3" -> "audio/mpeg"
            "m4a", "aac", "mp4" -> "audio/mp4"
            "flac" -> "audio/flac"
            "ogg", "oga", "opus" -> "audio/ogg"
            "wav" -> "audio/wav"
            else -> "audio/mpeg"
        }

    // ==================== 工具 ====================

    private fun ok(value: Any?): String = JSONObject().apply {
        put("ok", true)
        put("data", value ?: JSONObject.NULL)
    }.toString()

    private fun errorJson(message: String): String = JSONObject().apply {
        put("ok", false)
        put("error", message)
    }.toString()

    private fun hostOf(url: String): String = try {
        java.net.URI(url).host ?: "未命名"
    } catch (e: Exception) {
        "未命名"
    }
}

/** MediaStore row ownership kept independent of Android for offline failure/cancellation tests. */
internal fun <T : Any> exportPendingDownload(
    insert: () -> T?,
    openOutput: (T) -> java.io.OutputStream?,
    openInput: () -> java.io.InputStream,
    publish: (T) -> Int,
    delete: (T) -> Unit,
    checkActive: () -> Unit
) {
    checkActive()
    val uri = insert() ?: throw java.io.IOException("无法写入下载目录")
    try {
        checkActive()
        val output = openOutput(uri) ?: throw java.io.IOException("无法写入下载目录")
        output.use { out ->
            openInput().use { input ->
                val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                while (true) {
                    checkActive()
                    val read = input.read(buffer)
                    checkActive()
                    if (read < 0) break
                    out.write(buffer, 0, read)
                }
            }
        }
        checkActive()
        if (publish(uri) != 1) throw java.io.IOException("无法完成下载保存")
        checkActive()
    } catch (failure: Throwable) {
        // A cancelled worker may still carry its interrupt; let the provider perform cleanup.
        val interrupted = Thread.interrupted()
        try {
            delete(uri)
        } catch (cleanupFailure: Throwable) {
            failure.addSuppressed(cleanupFailure)
        } finally {
            if (interrupted) Thread.currentThread().interrupt()
        }
        throw failure
    }
}
