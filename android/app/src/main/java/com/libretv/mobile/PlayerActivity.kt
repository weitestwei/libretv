package com.libretv.mobile

import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.view.GestureDetector
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.GridLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.libretv.mobile.logic.HttpSegmentFetcher
import com.libretv.mobile.logic.PlayResolver
import com.libretv.mobile.logic.PlaylistPrewarmer
import com.libretv.mobile.logic.PrefetchingDataSourceFactory
import com.libretv.mobile.logic.PrefetchingDataSource
import com.libretv.mobile.logic.ResolvedPlay
import com.libretv.mobile.logic.SegmentPrefetcher
import com.libretv.mobile.logic.VideoCacheRegistry
import com.libretv.mobile.logic.PlaybackRetryBudget
import com.libretv.mobile.logic.PlaybackRecovery
import com.libretv.mobile.logic.PlaybackRemote
import com.libretv.mobile.logic.Catalog
import com.libretv.mobile.logic.Vod
import com.libretv.mobile.model.VodItem
import com.libretv.mobile.logic.Store
import com.libretv.mobile.model.HistoryItem
import com.libretv.mobile.model.PlayLine
import com.libretv.mobile.net.MediaHttp
import com.libretv.mobile.playback.PlaybackController
import com.libretv.mobile.playback.PlaybackService
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * 原生播放器：ExoPlayer + 自定义控制层。
 *
 * - HLS / MP4 硬件解码，防盗链请求头
 * - 选集面板、线路切换、自动连播
 * - 手势：左右拖动进度、左侧上下亮度、右侧上下音量、双击快进/快退
 * - 倍速、字幕轨切换、画中画、锁屏、进度检查点回写
 */
@UnstableApi
class PlayerActivity : AppCompatActivity() {

    data class PlayRequest(
        val url: String,
        val referer: String?,
        val userAgent: String?,
        val title: String,
        val pic: String?,
        val startAtMs: Long,
        val historyKey: String?,
        val vodId: String?,
        val sourceId: String?,
        val sourceName: String,
        val episodeIndex: Int,
        val episodeName: String,
        val lineIndex: Int = 0,
        val lineName: String? = null,
        /** 嵌套 HLS（分片本身是播放列表），需要先展平再交给 ExoPlayer */
        val nested: Boolean = false,
        /** 直播：隐藏进度条、播到列表末尾时回到直播边缘 */
        val live: Boolean = false,
        val lines: List<PlayLine> = emptyList(),
        val kind: String? = null,
        val liveSourceId: String? = null,
        /** Trusted native provenance, intersected with the saved source again in this Activity. */
        val localNetworkOrigin: String? = null,
        /** Saved-source authorization revision captured by the native play ticket. */
        val authorizationRevision: Long? = null
    )

    companion object {
        private const val EXTRA_URL = "url"
        private const val EXTRA_REFERER = "referer"
        private const val EXTRA_UA = "userAgent"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_PIC = "pic"
        private const val EXTRA_START = "startAtMs"
        private const val EXTRA_HISTORY_KEY = "historyKey"
        private const val EXTRA_VOD_ID = "vodId"
        private const val EXTRA_SOURCE_ID = "sourceId"
        private const val EXTRA_SOURCE_NAME = "sourceName"
        private const val EXTRA_EP_INDEX = "episodeIndex"
        private const val EXTRA_EP_NAME = "episodeName"
        private const val EXTRA_LINE_INDEX = "lineIndex"
        private const val EXTRA_LINE_NAME = "lineName"
        private const val EXTRA_NESTED = "nested"
        private const val EXTRA_LIVE = "live"
        private const val EXTRA_LINES = "lines"
        private const val EXTRA_KIND = "kind"
        private const val EXTRA_LIVE_SOURCE_ID = "liveSourceId"
        private const val EXTRA_LOCAL_NETWORK_ORIGIN = "localNetworkOrigin"
        private const val EXTRA_AUTHORIZATION_REVISION = "authorizationRevision"
        private const val PREFS_NAME = "libretv-player"
        private const val KEY_RESIZE_MODE = "resizeMode"
        private const val PROGRESS_SAVE_INTERVAL_MS = 15_000L
        private const val EXTRA_CONSUMED = "sessionConsumed"
        private const val EXTRA_CHECKPOINT_AT = "checkpointAt"
        private const val STATE_REQUEST = "currentPlayRequest"
        private const val STATE_AUTOPLAY = "playWhenReady"
        private const val STATE_RATE = "playbackRate"
        private const val EXTRA_LAUNCH_ID = "nativeLaunchId"
        private val pendingLaunches = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

        fun start(context: Context, req: PlayRequest) {
            val launchId = java.util.UUID.randomUUID().toString()
            pendingLaunches.add(launchId)
            try {
                context.startActivity(writeRequest(Intent(context, PlayerActivity::class.java), req, trusted = true)
                    .putExtra(EXTRA_LAUNCH_ID, launchId))
            } catch (failure: Exception) {
                pendingLaunches.remove(launchId)
                throw failure
            }
        }

        private fun consumeFreshLaunch(intent: Intent): Boolean {
            val id = intent.getStringExtra(EXTRA_LAUNCH_ID)
            intent.removeExtra(EXTRA_LAUNCH_ID)
            return id != null && pendingLaunches.remove(id)
        }

        private fun writeRequest(intent: Intent, req: PlayRequest, trusted: Boolean = false): Intent =
            intent.apply {
                putExtra(EXTRA_URL, req.url)
                putExtra(EXTRA_REFERER, req.referer)
                putExtra(EXTRA_UA, req.userAgent)
                putExtra(EXTRA_TITLE, req.title)
                putExtra(EXTRA_PIC, req.pic)
                putExtra(EXTRA_START, req.startAtMs)
                putExtra(EXTRA_HISTORY_KEY, req.historyKey)
                putExtra(EXTRA_VOD_ID, req.vodId)
                putExtra(EXTRA_SOURCE_ID, req.sourceId)
                putExtra(EXTRA_SOURCE_NAME, req.sourceName)
                putExtra(EXTRA_EP_INDEX, req.episodeIndex)
                putExtra(EXTRA_EP_NAME, req.episodeName)
                putExtra(EXTRA_LINE_INDEX, req.lineIndex)
                putExtra(EXTRA_LINE_NAME, req.lineName)
                putExtra(EXTRA_NESTED, req.nested)
                putExtra(EXTRA_LIVE, req.live)
                putExtra(EXTRA_LINES, linesToJson(req.lines))
                putExtra(EXTRA_KIND, safeKind(req.kind))
                putExtra(EXTRA_LIVE_SOURCE_ID, req.liveSourceId)
                if (trusted) {
                    putExtra(EXTRA_LOCAL_NETWORK_ORIGIN, req.localNetworkOrigin)
                    req.authorizationRevision?.let { putExtra(EXTRA_AUTHORIZATION_REVISION, it) }
                } else {
                    removeExtra(EXTRA_LOCAL_NETWORK_ORIGIN)
                    removeExtra(EXTRA_AUTHORIZATION_REVISION)
                    putExtra(EXTRA_CONSUMED, true)
                }
            }

        private fun safeKind(value: String?): String? = value?.takeIf {
            it == "hls" || it == "flv" || it == "other"
        }

        private fun linesToJson(lines: List<PlayLine>): String {
            val arr = org.json.JSONArray()
            for (line in lines) {
                arr.put(org.json.JSONObject().apply {
                    put("name", line.name)
                    put("episodes", org.json.JSONArray().apply {
                        line.episodes.forEach { ep ->
                            put(org.json.JSONObject().apply {
                                put("name", ep.name)
                                put("url", ep.url)
                            })
                        }
                    })
                })
            }
            return arr.toString()
        }
    }

    private lateinit var player: ExoPlayer
    private lateinit var playerView: PlayerView
    private var request: PlayRequest? = null
    private var saveHandler: Handler? = null

    private lateinit var gestureView: View
    private lateinit var controlsRoot: FrameLayout
    private lateinit var topBar: LinearLayout
    private lateinit var centerBar: LinearLayout
    private lateinit var bottomBar: LinearLayout
    private lateinit var titleView: TextView
    private lateinit var playButton: TextView
    private lateinit var seekBar: SeekBar
    private lateinit var timeView: TextView
    private lateinit var cacheView: TextView
    private lateinit var statusView: TextView
    private lateinit var speedButton: TextView
    private lateinit var subtitleButton: TextView
    private lateinit var nextButton: TextView
    private lateinit var resizeButton: TextView
    private lateinit var lockButton: TextView
    private lateinit var episodePanel: FrameLayout
    private lateinit var episodeGrid: GridLayout
    private lateinit var lineRow: LinearLayout
    private lateinit var panelTitle: TextView

    private var currentLineIndex = 0
    private var currentEpIndex = 0
    private var currentEpName = ""
    private var showControls = true
    private var locked = false
    private var isUserSeeking = false
    private var subtitleMode = -1 // -1 自动，>=0 指定轨，-2 关闭
    private var playbackRate = 1f
    private var seekPreviewMs = -1L
    /** 上次预热过的 seek 位置，避免拖动过程中反复触发 */
    private var lastWarmMs = 0L
    private var resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
    private var live = false
    private val playbackRetryBudget = PlaybackRetryBudget()
    private var sourceSwitching = false
    /** 点播分片预取；直播不启用（分片 URL 变化快，缓存有放送错内容的风险） */
    private var prefetcher: SegmentPrefetcher? = null
    private var prewarmTask: SegmentPrefetcher.Task? = null
    private var prewarmThread: Thread? = null
    private var prewarmGeneration = 0L
    private val prewarmLock = Any()
    private lateinit var mediaSession: MediaHttp.Session
    private var resolverThread: Thread? = null
    private var resolveGeneration = 0L
    private var destroyed = false
    private var authorizationRevoked = false
    private var refreshOnCreate = false
    private var restoredAutoplay = true
    private var playbackFailed = false
    private var mediaApplied = false

    private val store: Store get() = (application as App).store
    private val mainHandler = Handler(Looper.getMainLooper())
    private val speeds = floatArrayOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f)

    /** 电视/盒子：方向键由 PlaybackRemote 分配，控件保留原生焦点系统。 */
    private val remote = PlaybackRemote()
    private val remoteNavigation: Boolean by lazy {
        (resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK) ==
            Configuration.UI_MODE_TYPE_TELEVISION
    }
    /** 遥控导航离开控件栏后，重新进入时回到上次位置。 */
    private var lastControlsFocus: View? = null
    private lateinit var episodeButton: TextView

    /** 把通知 / 锁屏 / 媒体按键命令转发给 ExoPlayer；服务不直接持有播放器 */
    private val playbackDelegate = object : PlaybackController.Delegate {
        override fun play() {
            runOnUiThread { playOrRetry() }
        }

        override fun pause() {
            if (::player.isInitialized) player.pause()
        }

        override fun toggle() {
            if (!::player.isInitialized) return
            runOnUiThread { if (player.isPlaying) player.pause() else playOrRetry() }
        }

        override fun next() {
            runOnUiThread { playNext() }
        }

        override fun previous() {
            runOnUiThread {
                val line = request?.lines?.getOrNull(currentLineIndex) ?: return@runOnUiThread
                if (currentEpIndex > 0) playEpisode(currentLineIndex, currentEpIndex - 1)
            }
        }

        override fun seekTo(positionMs: Long) {
            runOnUiThread {
                if (::player.isInitialized) player.seekTo(positionMs)
            }
        }

        override fun stopPlayback() {
            runOnUiThread { finish() }
        }

        override fun currentPositionMs(): Long =
            if (::player.isInitialized) player.currentPosition else 0

        override fun durationMs(): Long =
            if (::player.isInitialized) player.duration.coerceAtLeast(0) else 0

        override fun isPlaying(): Boolean =
            ::player.isInitialized && player.isPlaying
    }

    private val hideControlsRunnable = Runnable {
        if (player.isPlaying && !locked && !isUserSeeking && episodePanel.visibility != View.VISIBLE) {
            setControlsVisible(false)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        resizeMode = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getInt(KEY_RESIZE_MODE, AspectRatioFrameLayout.RESIZE_MODE_FIT)

        @Suppress("DEPRECATION")
        val checkpoint = savedInstanceState?.getParcelable<Intent>(STATE_REQUEST)
        val freshLaunch = consumeFreshLaunch(intent)
        refreshOnCreate = savedInstanceState != null || !freshLaunch || intent.getBooleanExtra(EXTRA_CONSUMED, false)
        restoredAutoplay = savedInstanceState?.getBoolean(STATE_AUTOPLAY, true) ?: true
        playbackRate = savedInstanceState?.getFloat(STATE_RATE, 1f)?.takeIf { it.isFinite() && it > 0f } ?: 1f
        request = parseRequest(checkpoint ?: intent)?.let { parsed ->
            if (!refreshOnCreate) parsed else {
                val saved = PlaybackRecovery.Selection(parsed.lineIndex, parsed.episodeIndex,
                    parsed.lineName, parsed.episodeName, parsed.startAtMs)
                val history = store.read { db -> db.history.find { it.key == parsed.historyKey } }
                val latest = PlaybackRecovery.newerCheckpoint(saved,
                    (checkpoint ?: intent).getLongExtra(EXTRA_CHECKPOINT_AT, Long.MAX_VALUE),
                    history?.let { PlaybackRecovery.Selection(it.lineIndex ?: 0, it.episodeIndex,
                        it.lineName, it.episodeName, (it.position * 1000).toLong()) }, history?.updatedAt ?: 0L)
                parsed.copy(startAtMs = latest.positionMs, localNetworkOrigin = null, authorizationRevision = null)
            }
        }
        // Native provenance is consumed once. Checkpoints never contain LAN grants or tickets.
        intent.removeExtra(EXTRA_LOCAL_NETWORK_ORIGIN)
        intent.removeExtra(EXTRA_AUTHORIZATION_REVISION)
        intent.putExtra(EXTRA_CONSUMED, true)
        // Android 13+ 预测性返回由 OnBackInvokedDispatcher 直接派发，必须注册回调，
        // 否则 onBackPressed/dispatchKeyEvent 会被绕过，面板打开时返回直接退出播放器。
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = onBackRequested()
        })
        buildPlayerUi()
    }

    private fun buildPlayerUi() {
        remote.reset()
        lastControlsFocus = null
        live = request?.live == true
        currentLineIndex = request?.lineIndex ?: 0
        currentEpIndex = request?.episodeIndex ?: 0
        currentEpName = request?.episodeName ?: ""
        titleView = TextView(this)

        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        playerView = PlayerView(this).apply {
            layoutParams = FrameLayout.LayoutParams(-1, -1)
            useController = false
            setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS)
        }
        root.addView(playerView)

        gestureView = View(this).apply {
            layoutParams = FrameLayout.LayoutParams(-1, -1)
            isClickable = true
            // 全屏手势层不能参与遥控焦点，否则方向键会落到没有焦点框的画面上。
            isFocusable = false
            isFocusableInTouchMode = false
        }
        root.addView(gestureView)

        controlsRoot = buildControls()
        root.addView(controlsRoot)

        statusView = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 13f
            setPadding(dp(14), dp(8), dp(14), dp(8))
            background = rounded(Color.argb(190, 0, 0, 0), dp(10).toFloat())
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(-2, -2, Gravity.CENTER).apply {
                topMargin = dp(80)
            }
        }
        root.addView(statusView)

        lockButton = TextView(this).apply {
            text = "🔒"
            textSize = 18f
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            background = rounded(Color.argb(90, 0, 0, 0), dp(22).toFloat())
            layoutParams = FrameLayout.LayoutParams(dp(44), dp(44), Gravity.TOP or Gravity.START).apply {
                topMargin = dp(36)
                leftMargin = dp(16)
            }
            visibility = View.GONE
            setOnClickListener { setLocked(false) }
        }
        root.addView(lockButton)

        episodePanel = buildEpisodePanel()
        root.addView(episodePanel)

        setContentView(root)

        setupPlayer()
        setupGestures()
        // 电视上首帧就把焦点放到播放键，遥控器无需先“猜”焦点在哪。
        if (remoteNavigation) controlsRoot.post { playButton.requestFocus() }
    }

    // ==================== 播放器 ====================

    private fun currentLocalNetworkOrigin(): String? {
        val req = request ?: return null
        return store.read { db ->
            MediaHttp.authorizedLocalNetworkOrigin(
                req.localNetworkOrigin, req.sourceId, req.liveSourceId, db.sources, db.liveSources,
                req.authorizationRevision
            )
        }
    }

    private fun currentSourceGrantKey(): String? {
        val req = request ?: return null
        return store.read { db ->
            if (!req.liveSourceId.isNullOrBlank()) {
                db.liveSources.find { it.id == req.liveSourceId && it.enabled }
                    ?.id?.let { "live:$it" }
            } else {
                db.sources.find { it.id == req.sourceId && it.enabled }
                    ?.id?.let { "vod:$it" }
            }
        }
    }

    private fun setupPlayer() {
        val initialOrigin = currentLocalNetworkOrigin()
        mediaSession = MediaHttp.session(
            initialOrigin,
            consentValid = { initialOrigin != null && currentLocalNetworkOrigin() == initialOrigin },
            sourceGrantKey = currentSourceGrantKey()
        )
        val playbackSession = mediaSession
        playbackSession.addRevocationListener {
            mainHandler.post {
                if (!destroyed && ::player.isInitialized && mediaSession === playbackSession) {
                    authorizationRevoked = true
                    resolveGeneration++
                    resolverThread?.interrupt()
                    resolverThread = null
                    prefetcher?.shutdown()
                    cancelPrewarm()
                    prefetcher = null
                    player.stop()
                    showStatus("局域网授权已撤销，请重新选择已授权的源", persist = true)
                    setControlsVisible(true)
                }
            }
        }
        if (!refreshOnCreate && !live && request?.nested != true) {
            prefetcher = createVideoPrefetcher()
            request?.let { req ->
                // 抢在 ExoPlayer 创建前拉列表并按起播位置预热，和播放器初始化并行。
                startPrewarm(
                    ResolvedPlay(
                        url = req.url,
                        referer = req.referer,
                        userAgent = req.userAgent ?: com.libretv.mobile.model.AppSettings.DEFAULT_UA,
                        kind = safeKind(req.kind) ?: if (isHls(req.url)) "hls" else "other",
                        localNetworkOrigin = mediaSession.localNetworkOrigin
                    ),
                    req.startAtMs
                )
            }
        }
        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(
                androidx.media3.exoplayer.source.DefaultMediaSourceFactory(
                    dataSourceFactory(request?.referer, request?.userAgent, request?.nested == true)
                )
            )
            .setLoadControl(
                androidx.media3.exoplayer.DefaultLoadControl.Builder()
                    // Whole-episode downloading lives on disk; decoder buffers remain bounded.
                    .setBufferDurationsMs(
                        if (live) 15_000 else 20_000,
                        60_000,
                        1_500,
                        3_000
                    )
                    .setTargetBufferBytes(64 * 1024 * 1024)
                    .setPrioritizeTimeOverSizeThresholds(false)
                    .setBackBuffer(if (live) 30_000 else 15_000, true)
                    .build()
            )
            .build()
        playerView.player = player
        playerView.resizeMode = resizeMode

        player.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                if (destroyed || mediaSession !== playbackSession) return
                if (state == Player.STATE_ENDED) {
                    handleEnded()
                }
                if (state == Player.STATE_READY) {
                    updateSubtitleButton()
                    hideStatus()
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (destroyed || mediaSession !== playbackSession) return
                updatePlayButton()
                if (!isPlaying) {
                    // 暂停刹车：走门面显式 setPaused 转发（已弃用 NaN 哨兵通道）。
                    prefetcher?.setPaused(true)
                } else {
                    prefetcher?.onPlaybackPosition(player.currentPosition / 1000.0, started = true)
                    prefetcher?.setPaused(false)
                }
                if (isPlaying) scheduleHideControls() else setControlsVisible(true)
                if (!isPlaying) saveProgress(player.currentPosition.toDouble())
                // 播放/暂停状态同步到锁屏与通知栏
                PlaybackController.mutate { it.copy(playing = isPlaying) }
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int
            ) {
                if (destroyed || mediaSession !== playbackSession) return
                if (reason == Player.DISCONTINUITY_REASON_SEEK) {
                    playbackRetryBudget.discontinuity(newPosition.positionMs)
                    prefetcher?.currentPlaylistUrl()?.let {
                        prefetcher?.warmForTime(it, newPosition.positionMs / 1000.0)
                    }
                    prefetcher?.onPlaybackPosition(newPosition.positionMs / 1000.0)
                    saveProgress(newPosition.positionMs.toDouble())
                }
            }

            override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                if (destroyed || mediaSession !== playbackSession) return
                val retryable = error.errorCode == androidx.media3.common.PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                    error.errorCode == androidx.media3.common.PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ||
                    error.errorCode == androidx.media3.common.PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS ||
                    error.errorCode == androidx.media3.common.PlaybackException.ERROR_CODE_TIMEOUT
                val retry = if (!authorizationRevoked && retryable)
                    playbackRetryBudget.takeRetry(player.currentPosition) else null
                if (retry != null) {
                    val generation = resolveGeneration
                    val autoplay = player.playWhenReady
                    showStatus("网络波动，正在重试（$retry/2）…", persist = true)
                    mainHandler.postDelayed({
                        if (destroyed || authorizationRevoked || generation != resolveGeneration) return@postDelayed
                        try {
                            refreshCurrentPlayback(autoplay = autoplay)
                        } catch (_: Exception) {
                            playbackFailed = true
                            showStatus("播放失败：${error.errorCodeName}，点击播放重试或返回切换来源", persist = true)
                        }
                    }, 1200L * (1L shl (retry - 1)))
                    return
                }
                playbackFailed = true
                showStatus("播放失败：${error.errorCodeName}，点击播放刷新地址或返回切换来源", persist = true)
                setControlsVisible(true)
            }
        })

        if (refreshOnCreate) {
            // Never feed ExoPlayer an address captured before Activity/process reconstruction.
            refreshCurrentPlayback(autoplay = restoredAutoplay, restored = true)
        } else {
            applySource(
                ResolvedPlay(
                    url = request?.url ?: "",
                    referer = request?.referer,
                    userAgent = request?.userAgent ?: com.libretv.mobile.model.AppSettings.DEFAULT_UA,
                    kind = safeKind(request?.kind) ?: if (isHls(request?.url ?: "")) "hls" else "other",
                    localNetworkOrigin = mediaSession.localNetworkOrigin
                ), request?.startAtMs ?: 0L, autoplay = true
            )
        }

        saveHandler = Handler(mainLooper)
        val uiTask = object : Runnable {
            override fun run() {
                mediaSession.refreshAuthorization()
                prefetcher?.onPlaybackPosition(player.currentPosition / 1000.0)
                playbackRetryBudget.observe(player.currentPosition, player.isPlaying)
                updateProgress()
                // 每秒把进度推给前台服务，锁屏/通知进度条才会走动
                PlaybackController.updatePosition(
                    player.currentPosition,
                    player.duration.coerceAtLeast(0),
                    player.isPlaying
                )
                saveHandler?.postDelayed(this, 1000)
            }
        }
        saveHandler?.postDelayed(uiTask, 1000)
        // Persistence is independent from the one-second UI ticker. Background playback
        // still gets checkpoints, and Store.persist coalesces rapid event-driven saves.
        val progressTask = object : Runnable {
            override fun run() {
                if (player.isPlaying) saveProgress(player.currentPosition.toDouble())
                saveHandler?.postDelayed(this, PROGRESS_SAVE_INTERVAL_MS)
            }
        }
        saveHandler?.postDelayed(progressTask, PROGRESS_SAVE_INTERVAL_MS)

        // 视频播放器接管控制总线并拉起前台服务：切到后台/锁屏继续出声
        PlaybackController.attachOverride(playbackDelegate)
        publishVideoInfo(playing = true)
        PlaybackService.start(this, PlaybackController.current())
    }

    private fun createVideoPrefetcher(): SegmentPrefetcher? {
        if (live || request?.nested == true) return null
        val settings = store.read { it.settings }
        val fetcher = HttpSegmentFetcher()
        return try {
            SegmentPrefetcher(
                fetch = fetcher::fetch,
                maxConcurrent = if (settings.videoCacheContinuous) 2 else 3,
                diskCache = if (settings.videoCacheContinuous) VideoCacheRegistry.get(
                    cacheDir, settings.videoCacheMaxMb.toLong() * 1024 * 1024
                ) else null,
                streamFetch = fetcher::stream
            )
        } catch (_: java.io.IOException) {
            // Playback still works when the cache directory cannot be created.
            null
        }
    }

    private fun dataSourceFactory(
        referer: String?,
        userAgent: String?,
        flatten: Boolean = false
    ): androidx.media3.datasource.DataSource.Factory {
        val ua = userAgent ?: com.libretv.mobile.model.AppSettings.DEFAULT_UA
        // 播放与预取共用 OkHttp 连接池：分片请求复用 TCP/TLS
        val base = OkHttpDataSource.Factory(mediaSession)
            .setDefaultRequestProperties(
                buildMap {
                    put("User-Agent", ua)
                    referer?.let { put("Referer", it) }
                }
            )
        return when {
            flatten -> com.libretv.mobile.logic.FlatteningHlsDataSourceFactory(base, ua, referer)
            prefetcher != null -> PrefetchingDataSourceFactory(
                base,
                prefetcher!!,
                SegmentPrefetcher.Context(referer, ua, mediaSession)
            )
            else -> base
        }
    }

    private fun mediaSource(info: ResolvedPlay, flatten: Boolean): MediaSource {
        if (com.libretv.mobile.net.NetworkPolicy.originOf(info.url) == null) {
            throw com.libretv.mobile.net.NetworkPolicyException("仅支持 HTTP(S) 播放地址")
        }
        mediaSession.restrictLocalNetworkOrigin(info.localNetworkOrigin)
        mediaSession.restrictTo(info.url)
        val factory = dataSourceFactory(info.referer, info.userAgent, flatten)
        // 以解析器嗅探出的 kind 为准：无扩展名的 HLS 不能被当成 Progressive
        val hls = info.kind == "hls" || isHls(info.url)
        return if (hls) {
            HlsMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(info.url))
        } else {
            ProgressiveMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(info.url))
        }
    }

    private fun applySource(info: ResolvedPlay, startAtMs: Long, autoplay: Boolean) {
        sourceSwitching = true
        mediaApplied = false
        request = request?.copy(url = info.url, referer = info.referer, userAgent = info.userAgent,
            kind = info.kind, startAtMs = startAtMs.coerceAtLeast(0L))
        checkpointSession(startAtMs)
        try {
            player.stop()
            player.setMediaSource(mediaSource(info, request?.nested == true))
            if (startAtMs > 3000) player.seekTo(startAtMs)
            mediaApplied = true
            playbackFailed = false
            player.prepare()
            player.playWhenReady = autoplay
            player.setPlaybackSpeed(playbackRate)
        } catch (failure: Exception) {
            mediaApplied = false
            playbackFailed = true
            showStatus("${failure.message ?: "播放地址不可用"}；点击播放刷新地址或返回切换来源", persist = true)
            setControlsVisible(true)
            return
        } finally {
            sourceSwitching = false
        }
        updateEpisodeText()
        updatePlayButton()
        hideStatus()
        // 切集后刷新锁屏/通知的标题（剧名 + 当前集）
        publishVideoInfo(playing = autoplay)
    }

    /**
     * 起播前预热：只做最佳努力。播放列表解析完成后在 [prewarmLock] 内提交，
     * 保证旧播放列表晚到不会覆盖新播放已经建立的缓存。
     */
    private fun startPrewarm(info: ResolvedPlay, startAtMs: Long) {
        // 无论新源是否可预热，都先取消上一集/上一路的预热，避免旧列表晚到。
        cancelPrewarm()
        val currentPrefetcher = prefetcher ?: return
        // Continuous disk mode follows the actual rendition and starts only after real playback.
        if (currentPrefetcher.usesDisk) return
        if (live || request?.nested == true) return
        if (info.kind != "hls" && !isHls(info.url)) return
        // 与 mediaSource 相同的授权收敛；失败则放弃预热，播放仍走正常路径。
        mediaSession.restrictLocalNetworkOrigin(info.localNetworkOrigin)
        try {
            mediaSession.restrictTo(info.url)
        } catch (_: Exception) {
            return
        }
        val context = SegmentPrefetcher.Context(
            info.referer,
            info.userAgent,
            mediaSession
        )
        val authorizationVersion = mediaSession.authorizationVersion
        val startSeconds = if (startAtMs > 3000) startAtMs / 1000.0 else 0.0
        val task = SegmentPrefetcher.Task()
        val prewarmer = PlaylistPrewarmer(HttpSegmentFetcher()::fetchResult)
        synchronized(prewarmLock) {
            prewarmGeneration += 1
            val generation = prewarmGeneration
            prewarmTask?.cancel()
            prewarmThread?.interrupt()
            prewarmTask = task
            prewarmThread = Thread {
                try {
                    val playlist = prewarmer.load(info.url, context, task)
                    if (playlist != null) {
                        synchronized(prewarmLock) {
                            if (!task.cancelled && generation == prewarmGeneration) {
                                currentPrefetcher.register(
                                    playlist.url, playlist.segments, true, context, playlist.durations,
                                    authorizationVersion, playlist.auxiliary
                                )
                                currentPrefetcher.warmForTime(playlist.url, startSeconds, 2)
                            }
                        }
                    }
                } catch (_: Exception) {
                    // 预热是纯优化，失败不影响正常播放
                } finally {
                    synchronized(prewarmLock) {
                        if (prewarmGeneration == generation) {
                            prewarmTask = null
                            prewarmThread = null
                        }
                    }
                }
            }.apply {
                name = "hls-playlist-prewarm"
                isDaemon = true
                start()
            }
        }
    }

    private fun cancelPrewarm() {
        synchronized(prewarmLock) {
            prewarmGeneration += 1
            prewarmTask?.cancel()
            prewarmThread?.interrupt()
            prewarmTask = null
            prewarmThread = null
        }
    }

    /** 把当前剧名 / 集数 / 封面 / 时长发布到控制总线，供前台服务显示 */
    private fun publishVideoInfo(playing: Boolean) {
        val req = request
        val title = req?.title?.takeIf { it.isNotBlank() } ?: "LibreTV 播放中"
        val subtitle = buildString {
            append(req?.episodeName?.takeIf { it.isNotBlank() } ?: currentEpName)
            if (req?.sourceName?.isNotBlank() == true) {
                if (isNotEmpty()) append(" · ")
                append(req.sourceName)
            }
        }.ifBlank { "后台播放" }
        val duration = if (::player.isInitialized) player.duration.coerceAtLeast(0) else 0
        val position = if (::player.isInitialized) player.currentPosition else 0
        PlaybackController.publish(
            PlaybackController.MediaInfo(
                title = title,
                subtitle = subtitle,
                artworkUri = req?.pic?.takeIf { it.startsWith("http") },
                durationMs = duration,
                positionMs = position,
                playing = playing,
                kind = PlaybackController.Kind.VIDEO
            )
        )
    }

    private fun playOrRetry() {
        if (!::player.isInitialized || destroyed || authorizationRevoked || sourceSwitching) return
        if (playbackFailed || player.playerError != null || !mediaApplied) {
            playbackRetryBudget.reset()
            refreshCurrentPlayback()
        } else player.play()
    }

    private fun currentSelection(positionMs: Long): PlaybackRecovery.Selection {
        val req = request
        return PlaybackRecovery.Selection(currentLineIndex, currentEpIndex,
            req?.lines?.getOrNull(currentLineIndex)?.name ?: req?.lineName,
            currentEpName.ifBlank { req?.episodeName.orEmpty() }, positionMs.coerceAtLeast(0L))
    }

    private fun refreshCurrentPlayback(autoplay: Boolean = true, restored: Boolean = false) {
        val req = request ?: return
        val position = if (mediaApplied && !sourceSwitching) player.currentPosition else req.startAtMs
        if (restored && (req.live || req.sourceId.isNullOrBlank() || req.vodId.isNullOrBlank())) {
            playbackFailed = true
            showStatus("无法刷新此播放会话，请返回重新选择频道或影片。局域网来源需重新授权进入。", persist = true)
            setControlsVisible(true)
            return
        }
        loadEpisode(currentSelection(position), autoplay, restored)
    }

    private fun playEpisode(lineIndex: Int, epIndex: Int, startAtMs: Long = 0) {
        if (destroyed || authorizationRevoked) return
        val req = request ?: return
        val line = req.lines.getOrNull(lineIndex) ?: return
        val episode = line.episodes.getOrNull(epIndex) ?: return
        if (mediaApplied) saveProgress(player.currentPosition.toDouble())
        playbackRetryBudget.reset()
        loadEpisode(PlaybackRecovery.Selection(lineIndex, epIndex, line.name, episode.name, startAtMs), autoplay = true)
    }

    /**
     * All retries/episode changes refresh the catalog before resolving a short-lived media URL.
     *
     * 轻量换源：切集/恢复不再 shutdown+新建预取器——复用现有实例，
     * 新列表由 [startPrewarm] 的 register 按新播放列表登记（门面/连续预取器内部处理旧会话清理）。
     * 详情仍 fresh 回源（切集必然需要新集地址；恢复时地址失效同样需要新地址），
     * 仅跳过"关旧预取器线程池再重建"的开销；ExoPlayer 实例维持复用、只换 MediaSource。
     */
    private fun loadEpisode(selection: PlaybackRecovery.Selection, autoplay: Boolean, restored: Boolean = false) {
        if (destroyed || authorizationRevoked) return
        val req = request ?: return
        if (req.sourceId.isNullOrBlank() || req.vodId.isNullOrBlank() || req.live) {
            playbackFailed = true
            showStatus("无法刷新播放详情，请返回重新选择来源。", persist = true)
            setControlsVisible(true)
            return
        }
        sourceSwitching = true
        mediaApplied = false
        playbackFailed = false
        currentLineIndex = selection.lineIndex
        currentEpIndex = selection.episodeIndex
        currentEpName = selection.episodeName.orEmpty()
        request = req.copy(episodeIndex = selection.episodeIndex, episodeName = currentEpName,
            lineIndex = selection.lineIndex, lineName = selection.lineName, startAtMs = selection.positionMs)
        checkpointSession(selection.positionMs)
        player.stop()
        cancelPrewarm()
        // 不再 shutdown 预取器：旧在途任务由 register（新列表/新上下文）内部取消，磁盘缓存跨集保留。
        showStatus("正在刷新详情与播放地址…", persist = true)
        val generation = ++resolveGeneration
        val playbackSession = mediaSession
        resolverThread?.interrupt()
        resolverThread = Thread {
            try {
                val (source, settings) = store.read { db ->
                    db.sources.find { it.id == req.sourceId && it.enabled } to db.settings
                }
                require(source != null) { "来源已删除或停用，请返回切换来源" }
                require(source.isCatalogSource()) { "此来源不支持点播详情，请返回切换来源" }
                val detail = VodItem.fromJson(Catalog.getDetail(source, req.vodId, settings, fresh = true))
                require(detail.vodId == req.vodId) { "影片详情已失效，请返回切换来源" }
                if (Thread.currentThread().isInterrupted) throw java.io.InterruptedIOException("播放解析已取消")
                val freshLines = Vod.parsePlaySources(detail, source.api)
                val recovered = PlaybackRecovery.recover(freshLines, selection,
                    rememberProgress = !restored || settings.rememberProgress)
                val line = freshLines[recovered.lineIndex]
                val episode = line.episodes[recovered.episodeIndex]
                require(store.read { db -> db.sources.any { it == source && it.enabled } }) {
                    "来源配置已改变，请返回重新选择来源"
                }
                val info = PlayResolver.resolve(episode.url, source.headers?.referer,
                    source.headers?.userAgent, settings, playbackSession)
                runOnUiThread {
                    if (destroyed || isFinishing || authorizationRevoked || generation != resolveGeneration) return@runOnUiThread
                    resolverThread = null
                    if (!store.read { db -> db.sources.any { it == source && it.enabled } }) {
                        sourceSwitching = false
                        playbackFailed = true
                        showStatus("来源配置已改变，请返回重新选择来源", persist = true)
                        setControlsVisible(true)
                        return@runOnUiThread
                    }
                    request = request?.copy(title = detail.vodName, pic = detail.pic, sourceName = source.name,
                        lines = freshLines, lineIndex = recovered.lineIndex, lineName = line.name,
                        episodeIndex = recovered.episodeIndex, episodeName = episode.name,
                        startAtMs = recovered.positionMs)
                    currentLineIndex = recovered.lineIndex
                    currentEpIndex = recovered.episodeIndex
                    currentEpName = episode.name
                    // 复用预取器：无实例（首启/嵌套/直播）时才建；已有实例直接由 startPrewarm 的 register 换列表。
                    if (prefetcher == null) prefetcher = createVideoPrefetcher()
                    if (prefetcher != null) {
                        // paused 一致性：预取器暂停标记须与新集播放状态一致。
                        // autoplay=true 时清除暂停（register 后立即补片）；否则置暂停（在途单片允许完成）。
                        prefetcher?.setPaused(!autoplay)
                    }
                    startPrewarm(info, recovered.positionMs)
                    applySource(info, recovered.positionMs, autoplay)
                    recovered.notice?.let { android.widget.Toast.makeText(this, it, android.widget.Toast.LENGTH_LONG).show() }
                    if (episodePanel.visibility == View.VISIBLE) rebuildEpisodePanel()
                }
            } catch (failure: Exception) {
                runOnUiThread {
                    if (destroyed || isFinishing || authorizationRevoked || generation != resolveGeneration) return@runOnUiThread
                    resolverThread = null
                    sourceSwitching = false
                    playbackFailed = true
                    val guidance = if (restored) "；点击播放重试，或返回来源重新进入（局域网授权不会从旧会话恢复）"
                        else "；点击播放重试或返回切换线路"
                    showStatus("${failure.message ?: "播放地址解析失败"}$guidance", persist = true)
                    setControlsVisible(true)
                }
            }
        }.apply {
            name = "media-play-resolver"
            isDaemon = true
            start()
        }
    }

    private fun handleEnded() {
        if (live) {
            // 直播列表窗口播到末尾：回到直播边缘继续，而不是退出播放器
            player.seekToDefaultPosition()
            player.play()
            return
        }
        saveProgress(player.currentPosition.toDouble())
        val line = request?.lines?.getOrNull(currentLineIndex)
        val hasNext = line != null && currentEpIndex < line.episodes.size - 1
        if (hasNext && store.read { it.settings.autoNext }) {
            playEpisode(currentLineIndex, currentEpIndex + 1)
        } else {
            finish()
        }
    }

    private fun isHls(url: String): Boolean =
        Regex("\\.m3u8?(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(url) ||
            url.contains("mpegurl", ignoreCase = true)

    // ==================== 控制层 ====================

    private fun buildControls(): FrameLayout {
        val root = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(-1, -1)
            // 只让具体按钮接收焦点；整层可点击背景不参与焦点。
            isFocusable = false
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(
                    Color.argb(180, 0, 0, 0),
                    Color.TRANSPARENT,
                    Color.TRANSPARENT,
                    Color.argb(200, 0, 0, 0)
                )
            )
        }

        topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(28), dp(8), dp(8))
            layoutParams = FrameLayout.LayoutParams(-1, -2, Gravity.TOP)
        }
        val back = textButton("‹", 30f) { finish() }
        topBar.addView(back)
        titleView.apply {
            text = request?.title ?: ""
            setTextColor(Color.WHITE)
            textSize = 14f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(6), 0, dp(6), 0)
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        }
        topBar.addView(titleView)
        topBar.addView(textButton("画中画", 12f) { maybeEnterPip() })
        topBar.addView(textButton("锁定", 12f) { setLocked(true) })
        root.addView(topBar)

        centerBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            background = rounded(Color.argb(120, 0, 0, 0), dp(34).toFloat())
            setPadding(dp(10), dp(6), dp(10), dp(6))
            layoutParams = FrameLayout.LayoutParams(-2, -2, Gravity.CENTER)
        }
        // 直播没有可回看/快进的窗口，±10s 按钮没有意义
        if (!live) centerBar.addView(textButton("« 10s", 13f) { seekBy(-10_000) })
        playButton = textButton("▶", 26f) {
            if (player.isPlaying) player.pause() else playOrRetry()
        }.apply {
            layoutParams = LinearLayout.LayoutParams(dp(62), dp(62)).apply {
                leftMargin = dp(16)
                rightMargin = dp(16)
            }
            background = rounded(0xFF3B9DFF.toInt(), dp(31).toFloat())
            foreground = focusRing(dp(31).toFloat())
            gravity = Gravity.CENTER
        }
        centerBar.addView(playButton)
        if (!live) centerBar.addView(textButton("10s »", 13f) { seekBy(10_000) })
        root.addView(centerBar)

        bottomBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(4), dp(16), dp(20))
            layoutParams = FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM)
        }
        timeView = TextView(this).apply {
            setTextColor(Color.argb(220, 255, 255, 255))
            textSize = 12f
            text = "00:00 / 00:00"
        }
        bottomBar.addView(timeView)
        cacheView = TextView(this).apply {
            setTextColor(Color.argb(210, 170, 210, 240))
            textSize = 12f
            visibility = View.GONE
        }
        bottomBar.addView(cacheView)
        seekBar = SeekBar(this).apply {
            max = 1000
            isFocusable = true
            foreground = focusRing(dp(6).toFloat())
            setOnFocusChangeListener { view, focused -> if (focused) lastControlsFocus = view }
            progressTintList = ColorStateList.valueOf(0xFF3B9DFF.toInt())
            thumbTintList = ColorStateList.valueOf(0xFFFFFFFF.toInt())
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(bar: SeekBar?, progress: Int, fromUser: Boolean) {
                    if (!fromUser) return
                    val dur = player.duration.coerceAtLeast(0)
                    if (dur > 0) {
                        seekPreviewMs = (dur * progress / 1000)
                        // 拖动过程中就预热目标位置分片，松手时大概率已命中缓存
                        if (abs(seekPreviewMs - lastWarmMs) > 1500) {
                            lastWarmMs = seekPreviewMs
                            val playlistUrl = prefetcher?.currentPlaylistUrl()
                                ?: PrefetchingDataSource.lastPlaylistUrl ?: request?.url
                            if (playlistUrl != null) {
                                prefetcher?.warmForTime(playlistUrl, seekPreviewMs / 1000.0)
                            }
                        }
                        timeView.text =
                            "${formatTime(seekPreviewMs)} / ${formatTime(dur)}"
                    }
                }

                override fun onStartTrackingTouch(bar: SeekBar?) {
                    isUserSeeking = true
                }

                override fun onStopTrackingTouch(bar: SeekBar?) {
                    isUserSeeking = false
                    if (seekPreviewMs >= 0) {
                        // 松手前已按秒预热目标分片，seek 时尽量直接命中内存缓存
                        player.seekTo(seekPreviewMs)
                        seekPreviewMs = -1
                    }
                }
            })
        }
        bottomBar.addView(seekBar, LinearLayout.LayoutParams(-1, -2))
        if (live) {
            // 直播没有有意义的“总时长”（只是当前播放列表窗口），不显示进度条
            seekBar.visibility = View.GONE
            timeView.text = "直播"
        }

        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(4), 0, 0)
        }
        episodeButton = textButton("选集", 12f) { toggleEpisodePanel() }
        actions.addView(episodeButton)
        speedButton = textButton("1.0×", 12f) { cycleSpeed() }
        if (!live) actions.addView(speedButton)
        subtitleButton = textButton("字幕", 12f) { cycleSubtitles() }
        actions.addView(subtitleButton)
        nextButton = textButton("下一集", 12f) { playNext() }
        if (!live) actions.addView(nextButton)
        resizeButton = textButton(resizeLabel(), 12f) { cycleResizeMode() }
        actions.addView(resizeButton)
        val spacer = View(this)
        actions.addView(spacer, LinearLayout.LayoutParams(0, 1, 1f))
        actions.addView(textButton("⛶", 16f) { toggleFullscreen() })
        bottomBar.addView(actions)
        root.addView(bottomBar)

        root.setOnClickListener { setControlsVisible(!showControls) }
        return root
    }

    private fun textButton(label: String, size: Float, onClick: () -> Unit): TextView =
        TextView(this).apply {
            text = label
            textSize = if (remoteNavigation) size + 3f else size
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(dp(if (remoteNavigation) 14 else 10), dp(if (remoteNavigation) 10 else 8),
                dp(if (remoteNavigation) 14 else 10), dp(if (remoteNavigation) 10 else 8))
            isFocusable = true
            foreground = focusRing()
            setOnFocusChangeListener { view, focused ->
                if (focused) lastControlsFocus = view
                val scale = if (focused) 1.06f else 1f
                view.animate().scaleX(scale).scaleY(scale).setDuration(120).start()
            }
            setOnClickListener {
                onClick()
                scheduleHideControls()
            }
        }

    /** 遥控焦点框：白色描边画在 foreground，不覆盖按钮原有背景色。 */
    private fun focusRing(radius: Float = dp(8).toFloat()): StateListDrawable =
        StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), GradientDrawable().apply {
                setColor(Color.TRANSPARENT)
                setStroke(dp(2), Color.WHITE)
                cornerRadius = radius
            })
            addState(intArrayOf(), GradientDrawable().apply {
                setColor(Color.TRANSPARENT)
                cornerRadius = radius
            })
        }

    private fun setControlsVisible(visible: Boolean) {
        showControls = visible
        controlsRoot.visibility = if (visible) View.VISIBLE else View.GONE
        if (visible) scheduleHideControls() else {
            controlsRoot.clearFocus()
            mainHandler.removeCallbacks(hideControlsRunnable)
        }
    }

    private fun scheduleHideControls() {
        mainHandler.removeCallbacks(hideControlsRunnable)
        if (player.isPlaying && !locked && !isUserSeeking) mainHandler.postDelayed(hideControlsRunnable, 4200)
    }

    // ==================== 遥控器 ====================

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) onBackRequested()
            return true
        }
        val key = remoteKey(event.keyCode) ?: return super.dispatchKeyEvent(event)
        val down = event.action == KeyEvent.ACTION_DOWN
        val action = remote.handle(key, down, event.repeatCount, remoteState(),
            (event.flags and KeyEvent.FLAG_CANCELED) != 0)
        if (action == PlaybackRemote.Action.DEFAULT) return super.dispatchKeyEvent(event)
        if (down) {
            handleRemoteAction(action)
            scheduleHideControls()
        }
        return true
    }

    private fun remoteKey(keyCode: Int): PlaybackRemote.Key? = when (keyCode) {
        KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
        KeyEvent.KEYCODE_SPACE -> PlaybackRemote.Key.CONFIRM
        KeyEvent.KEYCODE_DPAD_UP -> PlaybackRemote.Key.UP
        KeyEvent.KEYCODE_DPAD_DOWN -> PlaybackRemote.Key.DOWN
        KeyEvent.KEYCODE_DPAD_LEFT -> PlaybackRemote.Key.LEFT
        KeyEvent.KEYCODE_DPAD_RIGHT -> PlaybackRemote.Key.RIGHT
        KeyEvent.KEYCODE_MENU -> PlaybackRemote.Key.MENU
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> PlaybackRemote.Key.TOGGLE
        KeyEvent.KEYCODE_MEDIA_PLAY -> PlaybackRemote.Key.PLAY
        KeyEvent.KEYCODE_MEDIA_PAUSE -> PlaybackRemote.Key.PAUSE
        KeyEvent.KEYCODE_MEDIA_NEXT -> PlaybackRemote.Key.NEXT
        KeyEvent.KEYCODE_MEDIA_PREVIOUS -> PlaybackRemote.Key.PREVIOUS
        KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> PlaybackRemote.Key.FORWARD
        KeyEvent.KEYCODE_MEDIA_REWIND -> PlaybackRemote.Key.REWIND
        else -> null
    }

    private fun remoteState(): PlaybackRemote.State {
        if (!::controlsRoot.isInitialized) return PlaybackRemote.State(remoteNavigation = remoteNavigation)
        val scope = when {
            episodePanel.visibility == View.VISIBLE -> PlaybackRemote.Scope.PANEL
            controlsRoot.visibility != View.VISIBLE -> PlaybackRemote.Scope.SURFACE
            seekBar.hasFocus() -> PlaybackRemote.Scope.SEEK
            else -> PlaybackRemote.Scope.CONTROLS
        }
        val episodes = request?.lines?.getOrNull(currentLineIndex)?.episodes?.size ?: 0
        return PlaybackRemote.State(
            scope = scope,
            controlsVisible = showControls,
            locked = locked,
            live = live,
            remoteNavigation = remoteNavigation,
            hasEpisodes = episodes > 1,
            canNext = currentEpIndex < episodes - 1,
            canPrevious = currentEpIndex > 0
        )
    }

    private fun handleRemoteAction(action: PlaybackRemote.Action) {
        when (action) {
            PlaybackRemote.Action.TOGGLE -> if (::player.isInitialized) {
                if (player.isPlaying) player.pause() else playOrRetry()
            }
            PlaybackRemote.Action.PLAY -> playOrRetry()
            PlaybackRemote.Action.PAUSE -> if (::player.isInitialized) player.pause()
            PlaybackRemote.Action.NEXT -> playNext()
            PlaybackRemote.Action.PREVIOUS -> if (currentEpIndex > 0) playEpisode(currentLineIndex, currentEpIndex - 1)
            PlaybackRemote.Action.SEEK_FORWARD -> seekBy(10_000)
            PlaybackRemote.Action.SEEK_BACK -> seekBy(-10_000)
            PlaybackRemote.Action.FOCUS_CONTROLS -> focusControls()
            PlaybackRemote.Action.OPEN_PANEL -> openEpisodePanel()
            PlaybackRemote.Action.CLOSE_PANEL -> closeEpisodePanel()
            PlaybackRemote.Action.UNLOCK -> setLocked(false)
            PlaybackRemote.Action.HIDE_CONTROLS -> setControlsVisible(false)
            PlaybackRemote.Action.CONSUME ->
                if (locked) showStatus("已锁定，按返回键解锁", persist = false)
            PlaybackRemote.Action.DEFAULT, PlaybackRemote.Action.EXIT -> Unit
        }
    }

    private fun focusControls() {
        setControlsVisible(true)
        val target = lastControlsFocus?.takeIf { it.isShown && it.isFocusable }
        (target ?: playButton).requestFocus()
    }

    private fun setLocked(value: Boolean) {
        locked = value
        lockButton.visibility = if (value) View.VISIBLE else View.GONE
        if (value) {
            controlsRoot.visibility = View.GONE
            showControls = false
            mainHandler.removeCallbacks(hideControlsRunnable)
        } else {
            lockButton.visibility = View.GONE
            if (remoteNavigation) focusControls() else setControlsVisible(true)
        }
    }

    private fun updatePlayButton() {
        playButton.text = if (player.isPlaying) "❚❚" else "▶"
    }

    private fun updateProgress() {
        val diskProgress = if (!live) prefetcher?.cacheProgress() else null
        cacheView.visibility = if (diskProgress == null) View.GONE else View.VISIBLE
        if (diskProgress != null) {
            val cached = if (diskProgress.complete) "已缓存至片尾"
            else "已缓存至 ${formatTime((diskProgress.endSeconds * 1000).toLong())}"
            cacheView.text = if (diskProgress.spaceLimited) "$cached · 空间不足" else cached
        }
        if (isUserSeeking) return
        if (live) {
            timeView.text = "直播"
            seekBar.visibility = View.GONE
            nextButton.visibility = View.GONE
            return
        }
        val dur = player.duration.coerceAtLeast(0)
        val pos = player.currentPosition.coerceAtLeast(0)
        if (dur > 0) {
            seekBar.progress = (pos * 1000 / dur).toInt().coerceIn(0, 1000)
            // This bar is ExoPlayer's in-memory buffer; the separate label reports disk resources.
            seekBar.secondaryProgress = (player.bufferedPosition.coerceAtLeast(0) * 1000 / dur)
                .toInt().coerceIn(0, 1000)
            timeView.text = "${formatTime(pos)} / ${formatTime(dur)}"
        } else {
            timeView.text = formatTime(pos)
        }
        val line = request?.lines?.getOrNull(currentLineIndex)
        nextButton.visibility =
            if (line != null && currentEpIndex < line.episodes.size - 1) View.VISIBLE else View.GONE
    }

    private fun updateEpisodeText() {
        val req = request
        if (req != null) {
            val base = req.title.removeSuffix(req.episodeName).trim()
            titleView.text = if (base.isNotBlank()) "$base $currentEpName" else currentEpName
        }
        updateProgress()
        scheduleHideControls()
    }

    private fun seekBy(deltaMs: Long) {
        if (live) {
            if (deltaMs > 0) {
                player.seekToDefaultPosition()
                showStatus("回到直播", persist = false)
            }
            return
        }
        val dur = player.duration
        val target = (player.currentPosition + deltaMs).coerceAtLeast(0)
        player.seekTo(if (dur > 0) target.coerceAtMost(dur) else target)
        showStatus("${if (deltaMs > 0) "快进" else "快退"} ${abs(deltaMs) / 1000}s", persist = false)
    }

    private fun resizeLabel(): String = when (resizeMode) {
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> "铺满"
        AspectRatioFrameLayout.RESIZE_MODE_FILL -> "拉伸"
        else -> "适应"
    }

    /** 适应 → 铺满（保持比例裁剪）→ 拉伸（铺满可能变形）→ 适应 */
    private fun cycleResizeMode() {
        resizeMode = when (resizeMode) {
            AspectRatioFrameLayout.RESIZE_MODE_FIT -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> AspectRatioFrameLayout.RESIZE_MODE_FILL
            else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
        playerView.resizeMode = resizeMode
        resizeButton.text = resizeLabel()
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
            .putInt(KEY_RESIZE_MODE, resizeMode)
            .apply()
        showStatus("画面：${resizeLabel()}", persist = false)
    }

    private fun cycleSpeed() {
        val idx = speeds.indexOfFirst { it == playbackRate }
        playbackRate = speeds[(if (idx >= 0) idx + 1 else 0) % speeds.size]
        player.setPlaybackSpeed(playbackRate)
        speedButton.text = if (playbackRate == 1f) "1.0×" else "${playbackRate}×"
        showStatus("倍速 ${playbackRate}×", persist = false)
    }

    private fun cycleSubtitles() {
        val groups = player.currentTracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }
        if (groups.isEmpty()) {
            showStatus("当前视频没有字幕轨", persist = false)
            return
        }
        val params = player.trackSelectionParameters
        when {
            subtitleMode == -2 -> {
                // 关闭 -> 自动
                subtitleMode = -1
                player.trackSelectionParameters = params.buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                    .build()
                subtitleButton.text = "字幕 自动"
            }
            subtitleMode == -1 -> {
                // 自动 -> 第一条轨
                subtitleMode = 0
                player.trackSelectionParameters = params.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .addOverride(TrackSelectionOverride(groups[0].mediaTrackGroup, 0))
                    .build()
                subtitleButton.text = "字幕 1"
            }
            subtitleMode + 1 < groups.size -> {
                subtitleMode += 1
                player.trackSelectionParameters = params.buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .addOverride(TrackSelectionOverride(groups[subtitleMode].mediaTrackGroup, 0))
                    .build()
                subtitleButton.text = "字幕 ${subtitleMode + 1}"
            }
            else -> {
                subtitleMode = -2
                player.trackSelectionParameters = params.buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                    .build()
                subtitleButton.text = "字幕 关"
            }
        }
        showStatus(subtitleButton.text.toString(), persist = false)
    }

    private fun updateSubtitleButton() {
        val hasText = player.currentTracks.groups.any { it.type == C.TRACK_TYPE_TEXT }
        subtitleButton.visibility = if (hasText) View.VISIBLE else View.GONE
    }

    private fun playNext() {
        val line = request?.lines?.getOrNull(currentLineIndex) ?: return
        if (currentEpIndex < line.episodes.size - 1) {
            playEpisode(currentLineIndex, currentEpIndex + 1)
        }
    }

    private fun toggleFullscreen() {
        val landscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        requestedOrientation =
            if (landscape) ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            else ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        if (showControls) setControlsVisible(false)
    }

    // ==================== 选集面板 ====================

    private fun buildEpisodePanel(): FrameLayout {
        val panel = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(-1, (resources.displayMetrics.heightPixels * 0.62).toInt(), Gravity.BOTTOM)
            setBackgroundColor(Color.rgb(11, 14, 22))
            visibility = View.GONE
            isFocusable = false
            setOnClickListener { }
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = FrameLayout.LayoutParams(-1, -1)
            setPadding(dp(16), dp(14), dp(16), dp(12))
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        panelTitle = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 15f
            text = "选集"
            layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        }
        header.addView(panelTitle)
        header.addView(textButton("关闭", 12f) { closeEpisodePanel() })
        container.addView(header)

        lineRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(6), 0, dp(6))
        }
        val lineScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(lineRow)
        }
        container.addView(lineScroll)

        episodeGrid = GridLayout(this).apply {
            columnCount = 4
            setPadding(0, dp(4), 0, dp(12))
        }
        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(-1, 0, 1f)
            addView(episodeGrid)
        }
        container.addView(scroll)
        panel.addView(container)
        return panel
    }

    private fun toggleEpisodePanel() {
        if (episodePanel.visibility == View.VISIBLE) closeEpisodePanel() else openEpisodePanel()
    }

    private fun openEpisodePanel() {
        rebuildEpisodePanel()
        episodePanel.visibility = View.VISIBLE
        val panelHeight = episodePanel.layoutParams.height.toFloat()
        episodePanel.translationY = panelHeight
        episodePanel.animate().translationY(0f).setDuration(220).start()
        mainHandler.removeCallbacks(hideControlsRunnable)
        // 面板打开时收起控件栏，遥控焦点只能在面板内移动。
        setControlsVisible(false)
        if (remoteNavigation) {
            episodePanel.post {
                val active = episodeGrid.getChildAt(currentEpIndex.coerceIn(0, episodeGrid.childCount - 1))
                    ?: episodeGrid.getChildAt(0) ?: lineRow.getChildAt(0)
                active?.requestFocus()
            }
        }
    }

    private fun closeEpisodePanel() {
        val panelHeight = episodePanel.layoutParams.height.toFloat()
        episodePanel.animate().translationY(panelHeight).setDuration(180)
            .withEndAction {
                episodePanel.visibility = View.GONE
                // 关闭面板后恢复控件栏；遥控器同时把焦点放回「选集」。
                setControlsVisible(true)
                if (remoteNavigation) episodeButton.requestFocus()
            }.start()
    }

    private fun rebuildEpisodePanel() {
        val lines = request?.lines ?: return
        panelTitle.text = "选集 · ${lines.getOrNull(currentLineIndex)?.name ?: ""}"
        lineRow.removeAllViews()
        lines.forEachIndexed { index, line ->
            val btn = TextView(this).apply {
                text = "${line.name} (${line.episodes.size})"
                textSize = 12f
                setTextColor(if (index == currentLineIndex) Color.WHITE else Color.argb(200, 148, 163, 184))
                setPadding(dp(12), dp(6), dp(12), dp(6))
                isFocusable = true
                foreground = focusRing(dp(14).toFloat())
                background = rounded(
                    if (index == currentLineIndex) Color.argb(60, 59, 157, 255) else Color.argb(24, 255, 255, 255),
                    dp(14).toFloat()
                )
                val lp = LinearLayout.LayoutParams(-2, -2)
                lp.rightMargin = dp(6)
                layoutParams = lp
                setOnClickListener {
                    if (index != currentLineIndex) {
                        playEpisode(index, 0)
                    }
                }
            }
            lineRow.addView(btn)
        }

        episodeGrid.removeAllViews()
        val episodes = lines.getOrNull(currentLineIndex)?.episodes ?: return
        episodes.forEachIndexed { index, ep ->
            val active = index == currentEpIndex
            val btn = TextView(this).apply {
                text = ep.name
                textSize = 12f
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                gravity = Gravity.CENTER
                setTextColor(if (active) Color.WHITE else Color.argb(220, 203, 213, 225))
                isFocusable = true
                foreground = focusRing(dp(8).toFloat())
                background = rounded(
                    if (active) Color.argb(90, 59, 157, 255) else Color.argb(18, 255, 255, 255),
                    dp(8).toFloat()
                )
                setPadding(dp(6), dp(9), dp(6), dp(9))
                val lp = GridLayout.LayoutParams()
                lp.width = 0
                lp.height = -2
                lp.columnSpec = GridLayout.spec(GridLayout.UNDEFINED, 1f)
                lp.setMargins(dp(3), dp(3), dp(3), dp(3))
                layoutParams = lp
                setOnClickListener {
                    closeEpisodePanel()
                    if (index != currentEpIndex || player.playbackState == Player.STATE_ENDED) {
                        playEpisode(currentLineIndex, index)
                    }
                }
            }
            episodeGrid.addView(btn)
        }
        // 换线路后重建面板：焦点回到当前集，避免停在已移除的按钮上。
        if (remoteNavigation && episodePanel.visibility == View.VISIBLE) {
            val active = episodeGrid.getChildAt(currentEpIndex.coerceIn(0, episodeGrid.childCount - 1))
            active?.requestFocus()
        }
    }

    // ==================== 手势 ====================

    private fun setupGestures() {
        val audio = getSystemService(AUDIO_SERVICE) as AudioManager
        var downX = 0f
        var downY = 0f
        var startPos = 0L
        var startVolume = 0
        var startBrightness = 0.5f
        var mode = 0 // 0 未定，1 进度，2 音量，3 亮度
        var gestureStarted = false

        val detector = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
                if (locked) {
                    lockButton.visibility = if (lockButton.visibility == View.VISIBLE) View.GONE else View.VISIBLE
                } else {
                    setControlsVisible(!showControls)
                }
                return true
            }

            override fun onDoubleTap(e: MotionEvent): Boolean {
                if (locked) return true
                val third = gestureView.width / 3f
                when {
                    e.x < third -> seekBy(-10_000)
                    e.x > third * 2 -> seekBy(10_000)
                    else -> {
                        if (player.isPlaying) player.pause() else player.play()
                    }
                }
                return true
            }
        })

        gestureView.setOnTouchListener { _, event ->
            detector.onTouchEvent(event)
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.x
                    downY = event.y
                    startPos = player.currentPosition
                    startVolume = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
                    startBrightness = window.attributes.screenBrightness.let { if (it < 0) 0.5f else it }
                    mode = 0
                    gestureStarted = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (locked) return@setOnTouchListener true
                    val dx = event.x - downX
                    val dy = event.y - downY
                    if (!gestureStarted && (abs(dx) > dp(12) || abs(dy) > dp(12))) {
                        gestureStarted = true
                        mode = if (abs(dx) > abs(dy)) 1 else if (event.x < gestureView.width / 2f) 3 else 2
                        if (live && mode == 1) mode = 0
                    }
                    if (!gestureStarted) return@setOnTouchListener true
                    when (mode) {
                        1 -> {
                            val dur = player.duration.coerceAtLeast(1)
                            val delta = (dx / gestureView.width * 120_000).toLong()
                            val target = (startPos + delta).coerceIn(0, dur)
                            seekPreviewMs = target
                            val frac = (target * 1000 / dur).toInt().coerceIn(0, 1000)
                            seekBar.progress = frac
                            timeView.text = "${formatTime(target)} / ${formatTime(dur)}"
                            showStatus("${formatTime(target)} / ${formatTime(dur)}", persist = true)
                        }
                        2 -> {
                            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                            val target = (startVolume - dy / gestureView.height * max).roundToInt().coerceIn(0, max)
                            audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
                            showStatus("音量 ${target * 100 / max}%", persist = true)
                        }
                        3 -> {
                            val target = (startBrightness - dy / gestureView.height).coerceIn(0.02f, 1f)
                            val attrs = window.attributes
                            attrs.screenBrightness = target
                            window.attributes = attrs
                            showStatus("亮度 ${(target * 100).roundToInt()}%", persist = true)
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (mode == 1 && gestureStarted && seekPreviewMs >= 0) {
                        player.seekTo(seekPreviewMs)
                    }
                    seekPreviewMs = -1
                    if (gestureStarted) hideStatus()
                    gestureStarted = false
                    true
                }
                else -> false
            }
        }
    }

    // ==================== 状态提示 ====================

    private fun showStatus(text: String, persist: Boolean) {
        statusView.text = text
        statusView.visibility = View.VISIBLE
        mainHandler.removeCallbacks(hideStatusRunnable)
        if (!persist) mainHandler.postDelayed(hideStatusRunnable, 1200)
    }

    private val hideStatusRunnable = Runnable { statusView.visibility = View.GONE }

    private fun hideStatus() {
        statusView.visibility = View.GONE
    }

    // ==================== 进度持久化 ====================

    /** Only playback identity/position survive recreation; consumed network provenance never does. */
    private fun checkpointSession(positionMs: Long? = null) {
        val req = request ?: return
        val position = if (!mediaApplied || sourceSwitching) req.startAtMs
            else positionMs ?: if (::player.isInitialized) player.currentPosition else req.startAtMs
        val updated = req.copy(startAtMs = position.coerceAtLeast(0L),
            lineIndex = currentLineIndex, episodeIndex = currentEpIndex,
            episodeName = currentEpName.ifBlank { req.episodeName },
            lineName = req.lines.getOrNull(currentLineIndex)?.name ?: req.lineName)
        request = updated
        val durable = updated.copy(
            // VOD is always reloaded by source/vod identity. Avoid stale URLs and large Bundle payloads.
            url = if (!updated.live && !updated.sourceId.isNullOrBlank() && !updated.vodId.isNullOrBlank()) "" else updated.url,
            lines = emptyList(), localNetworkOrigin = null, authorizationRevision = null
        )
        writeRequest(intent, durable)
        intent.putExtra(EXTRA_CHECKPOINT_AT, System.currentTimeMillis())
    }

    private fun saveProgress(positionMs: Double) {
        if (::player.isInitialized) checkpointSession(positionMs.takeIf { it.isFinite() }?.toLong())
        if (live || sourceSwitching || !mediaApplied || !::player.isInitialized || !positionMs.isFinite() || positionMs < 1000) return
        val req = request ?: return
        val key = req.historyKey ?: return
        val posSec = positionMs / 1000.0
        val durRaw = player.duration
        val durSec = if (durRaw > 0) durRaw / 1000.0 else 0.0
        val lineName = req.lines.getOrNull(currentLineIndex)?.name ?: req.lineName
        store.transaction { db ->
            if (!db.settings.rememberProgress) return@transaction
            val existing = db.history.find { it.key == key }
            val item = HistoryItem(
                key = key,
                title = existing?.title ?: req.title,
                pic = existing?.pic ?: req.pic,
                sourceId = req.sourceId ?: existing?.sourceId ?: "",
                sourceName = req.sourceName.ifBlank { existing?.sourceName ?: "" },
                vodId = req.vodId ?: existing?.vodId ?: "",
                episodeIndex = currentEpIndex,
                episodeName = currentEpName.ifBlank { req.episodeName },
                lineIndex = currentLineIndex,
                lineName = lineName,
                position = posSec,
                duration = if (durSec > 0) durSec else existing?.takeIf {
                    it.lineName == lineName && it.episodeName == currentEpName
                }?.duration ?: 0.0,
                updatedAt = System.currentTimeMillis()
            )
            if (Store.saveProgress(db, item, live)) store.persist()
        }
    }

    // ==================== 生命周期 ====================

    override fun onSaveInstanceState(outState: Bundle) {
        checkpointSession()
        outState.putParcelable(STATE_REQUEST, Intent(intent))
        outState.putBoolean(STATE_AUTOPLAY, if (::player.isInitialized && mediaApplied) player.playWhenReady else restoredAutoplay)
        outState.putFloat(STATE_RATE, playbackRate)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val freshLaunch = consumeFreshLaunch(intent)
        val next = parseRequest(intent)?.let { parsed ->
            if (freshLaunch) parsed else parsed.copy(localNetworkOrigin = null, authorizationRevision = null)
        } ?: return
        releasePlayback()
        setIntent(intent)
        request = next
        refreshOnCreate = !freshLaunch || intent.getBooleanExtra(EXTRA_CONSUMED, false)
        restoredAutoplay = true
        mediaApplied = false
        playbackFailed = false
        intent.removeExtra(EXTRA_LOCAL_NETWORK_ORIGIN)
        intent.removeExtra(EXTRA_AUTHORIZATION_REVISION)
        intent.putExtra(EXTRA_CONSUMED, true)
        destroyed = false
        authorizationRevoked = false
        playbackRetryBudget.reset()
        sourceSwitching = false
        locked = false
        showControls = true
        isUserSeeking = false
        subtitleMode = -1
        playbackRate = 1f
        seekPreviewMs = -1L
        lastWarmMs = 0L
        buildPlayerUi()
    }

    override fun onUserLeaveHint() {
        maybeEnterPip()
        super.onUserLeaveHint()
    }

    private fun maybeEnterPip() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (player.isPlaying) {
                try {
                    enterPictureInPictureMode(
                        PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9)).build()
                    )
                } catch (e: Exception) {
                    /* 某些设备/场景不支持 PiP，忽略 */
                }
            }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        controlsRoot.visibility = if (isInPictureInPictureMode) View.GONE else if (showControls) View.VISIBLE else View.GONE
        lockButton.visibility = if (isInPictureInPictureMode) View.GONE else if (locked) View.VISIBLE else View.GONE
    }

    override fun onPause() {
        saveProgress(player.currentPosition.toDouble())
        // 后台继续出声：前台服务 + 音频焦点已接管保活，这里不再强制暂停。
        // 用户主动暂停由 play/pause 按钮与通知控制，切后台不应打断播放。
        // 唯一的例外：老设备没有前台服务保活能力时，交回系统默认行为由 PiP 处理。
        super.onPause()
    }

    override fun onStop() {
        saveProgress(player.currentPosition.toDouble())
        super.onStop()
    }

    private fun releasePlayback() {
        if (::player.isInitialized) saveProgress(player.currentPosition.toDouble())
        destroyed = true
        sourceSwitching = true
        cancelPrewarm()
        resolveGeneration++
        resolverThread?.interrupt()
        resolverThread = null
        if (::mediaSession.isInitialized) mediaSession.close()
        saveHandler?.removeCallbacksAndMessages(null)
        saveHandler = null
        mainHandler.removeCallbacksAndMessages(null)
        prefetcher?.shutdown()
        prefetcher = null
        PlaybackController.detachOverride(playbackDelegate)
        PlaybackService.stop(this)
        if (::playerView.isInitialized) playerView.player = null
        if (::player.isInitialized) player.release()
    }

    override fun onDestroy() {
        releasePlayback()
        super.onDestroy()
    }

    private fun handleBack(): Boolean {
        when (remote.handle(PlaybackRemote.Key.BACK, true, 0, remoteState())) {
            PlaybackRemote.Action.CLOSE_PANEL -> {
                closeEpisodePanel()
                return true
            }
            PlaybackRemote.Action.UNLOCK -> {
                setLocked(false)
                return true
            }
            PlaybackRemote.Action.HIDE_CONTROLS -> {
                setControlsVisible(false)
                return true
            }
            else -> Unit
        }
        return false
    }

    private fun onBackRequested() {
        if (handleBack()) return
        saveProgress(player.currentPosition.toDouble())
        finish()
    }

    // ==================== 工具 ====================

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()

    private fun rounded(color: Int, radius: Float): GradientDrawable =
        GradientDrawable().apply {
            setColor(color)
            cornerRadius = radius
        }

    private fun formatTime(ms: Long): String {
        if (ms <= 0) return "00:00"
        val total = ms / 1000
        val s = total % 60
        val m = (total / 60) % 60
        val h = total / 3600
        return if (h > 0) String.format("%d:%02d:%02d", h, m, s) else String.format("%02d:%02d", m, s)
    }

    private fun parseRequest(intent: Intent): PlayRequest? {
        val url = intent.getStringExtra(EXTRA_URL) ?: return null
        val lines = mutableListOf<PlayLine>()
        val raw = intent.getStringExtra(EXTRA_LINES)
        if (!raw.isNullOrBlank()) {
            try {
                val arr = org.json.JSONArray(raw)
                for (i in 0 until arr.length()) {
                    val lineObj = arr.optJSONObject(i) ?: continue
                    val eps = mutableListOf<com.libretv.mobile.model.Episode>()
                    val epsArr = lineObj.optJSONArray("episodes")
                    if (epsArr != null) {
                        for (j in 0 until epsArr.length()) {
                            val ep = epsArr.optJSONObject(j) ?: continue
                            eps.add(
                                com.libretv.mobile.model.Episode(
                                    ep.optString("name", "第${j + 1}集"),
                                    ep.optString("url")
                                )
                            )
                        }
                    }
                    if (eps.isNotEmpty()) {
                        lines.add(PlayLine(lineObj.optString("name", "线路${i + 1}"), eps))
                    }
                }
            } catch (e: Exception) {
                /* 忽略损坏的剧集数据 */
            }
        }
        return PlayRequest(
            url = url,
            referer = intent.getStringExtra(EXTRA_REFERER),
            userAgent = intent.getStringExtra(EXTRA_UA),
            title = intent.getStringExtra(EXTRA_TITLE) ?: "",
            pic = intent.getStringExtra(EXTRA_PIC),
            startAtMs = intent.getLongExtra(EXTRA_START, 0L),
            historyKey = intent.getStringExtra(EXTRA_HISTORY_KEY),
            vodId = intent.getStringExtra(EXTRA_VOD_ID),
            sourceId = intent.getStringExtra(EXTRA_SOURCE_ID),
            sourceName = intent.getStringExtra(EXTRA_SOURCE_NAME) ?: "",
            episodeIndex = intent.getIntExtra(EXTRA_EP_INDEX, 0),
            episodeName = intent.getStringExtra(EXTRA_EP_NAME) ?: "",
            lineIndex = intent.getIntExtra(EXTRA_LINE_INDEX, 0),
            lineName = intent.getStringExtra(EXTRA_LINE_NAME),
            nested = intent.getBooleanExtra(EXTRA_NESTED, false),
            live = intent.getBooleanExtra(EXTRA_LIVE, false),
            lines = lines,
            kind = safeKind(intent.getStringExtra(EXTRA_KIND)),
            liveSourceId = intent.getStringExtra(EXTRA_LIVE_SOURCE_ID),
            localNetworkOrigin = intent.getStringExtra(EXTRA_LOCAL_NETWORK_ORIGIN),
            authorizationRevision = intent.getLongExtra(EXTRA_AUTHORIZATION_REVISION, Long.MIN_VALUE)
                .takeIf { it >= 0L }
        )
    }
}
