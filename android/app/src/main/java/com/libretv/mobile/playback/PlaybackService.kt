package com.libretv.mobile.playback

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import com.libretv.mobile.MainActivity
import com.libretv.mobile.PlayerActivity
import com.libretv.mobile.net.Http
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** 不依赖 Android 运行时，避免 JVM 目标选择测试初始化 Service / Handler。 */
internal enum class PlaybackNotificationTarget(val requestCode: Int) {
    MAIN(1), PLAYER(2)
}

internal fun playbackNotificationTarget(kind: PlaybackController.Kind): PlaybackNotificationTarget = when (kind) {
    PlaybackController.Kind.MUSIC -> PlaybackNotificationTarget.MAIN
    PlaybackController.Kind.VIDEO -> PlaybackNotificationTarget.PLAYER
}

/**
 * 统一播放前台服务 —— 让视频与音乐都能像腾讯视频那样在后台/锁屏继续出声，
 * 并在通知栏、锁屏、蓝牙耳机上提供标准的播放控制。
 *
 * 为什么需要它：
 *  - 只有 MediaSession / WebView 的 audio，锁屏后进程容易被系统冻结或回收；
 *  - 前台服务（Android 9+ 声明 mediaPlayback 类型）+ 可见通知，是系统认可的
 *    「用户可感知的持续播放」，配合 WAKE_LOCK / WIFI_LOCK 保证 CPU 与 Wi-Fi 不睡。
 *
 * 它不直接持有播放器，所有命令通过 [PlaybackController] 转发，既能服务
 * PlayerActivity 的 ExoPlayer，也能服务 WebView 里的音乐播放器。
 */
class PlaybackService : Service() {

    private lateinit var notificationManager: NotificationManager
    private lateinit var audioManager: AudioManager
    private lateinit var mediaSession: MediaSession

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var focusRequest: AudioFocusRequest? = null
    private var focusListener: AudioManager.OnAudioFocusChangeListener? = null

    private var removeListener: (() -> Unit)? = null
    private var sessionReleased = false
    private var lastPlaying = false
    private var wifiLockEndsAtMs = 0L

    @Volatile
    private var coverBitmap: Bitmap? = null
    @Volatile
    private var coverLoadedFor: String? = null

    private val coverExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "playback-cover").apply { isDaemon = true }
    }
    private val coverBusy = AtomicBoolean(false)

    // ==================== 生命周期 ====================

    override fun onCreate() {
        super.onCreate()
        notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        createNotificationChannel()
        createMediaSessions()
        acquireLocks()
        requestAudioFocus()

        // 订阅状态：所有刷新统一在主线程执行（MediaSession/通知都非线程安全）
        removeListener = PlaybackController.addListener { _, fullRefresh ->
            mainHandler.post {
                // 回调可能跨线程排队；旧快照不能把通知重新指向已经退出的媒体界面。
                val info = PlaybackController.current()
                refreshSession(info)
                if (fullRefresh) {
                    loadCoverIfNeeded(info.artworkUri)
                    postNotification(info)
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY -> PlaybackController.play()
            ACTION_PAUSE -> PlaybackController.pause()
            ACTION_TOGGLE -> PlaybackController.toggle()
            ACTION_NEXT -> PlaybackController.next()
            ACTION_PREVIOUS -> PlaybackController.previous()
            ACTION_STOP -> PlaybackController.stopPlayback()
            ACTION_SEEK -> {
                val position = intent.getLongExtra(EXTRA_POSITION_MS, -1)
                if (position >= 0) PlaybackController.seekTo(position)
            }
            ACTION_START -> {
                /* 仅拉起前台：状态随后由 publish 回调刷新 */
            }
        }

        // 命令处理后，用最新的总线状态立即刷新一次，避免通知停留在旧状态
        val info = PlaybackController.current()
        refreshSession(info)
        postNotification(info)
        return START_STICKY
    }

    override fun onDestroy() {
        removeListener?.invoke()
        removeListener = null
        releaseSession()
        releaseLocks()
        abandonAudioFocus()
        coverExecutor.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    // ==================== MediaSession ====================

    private fun createMediaSessions() {
        // 原生 MediaSession：锁屏 transport controls、蓝牙按键、以及通知栏 MediaStyle
        // 全部依赖它。minSdk 24 已是 API 21+，framework 的 MediaSession 足够，
        // 无需 MediaSessionCompat（少一层状态同步，也少一个依赖）。
        mediaSession = MediaSession(this, "LibreTVPlayback").apply {
            setFlags(MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS or MediaSession.FLAG_HANDLES_MEDIA_BUTTONS)
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() {
                    requestAudioFocus()
                    PlaybackController.play()
                }

                override fun onPause() {
                    PlaybackController.pause()
                }

                override fun onSkipToNext() {
                    PlaybackController.next()
                }

                override fun onSkipToPrevious() {
                    PlaybackController.previous()
                }

                override fun onSeekTo(pos: Long) {
                    PlaybackController.seekTo(pos)
                }

                override fun onStop() {
                    PlaybackController.stopPlayback()
                }

                override fun onMediaButtonEvent(mediaButtonIntent: Intent): Boolean {
                    // 双保险：把按键再交给 receiver 的映射逻辑，避免个别机型只走这里
                    MediaButtonReceiver().onReceive(this@PlaybackService, mediaButtonIntent)
                    return true
                }
            })
            // 蓝牙/线控按键的兜底入口（session 未 active 时）
            setMediaButtonReceiver(
                PendingIntent.getBroadcast(
                    this@PlaybackService,
                    0,
                    Intent(Intent.ACTION_MEDIA_BUTTON).setComponent(
                        ComponentName(this@PlaybackService, MediaButtonReceiver::class.java)
                    ),
                    pendingIntentFlags(PendingIntent.FLAG_UPDATE_CURRENT)
                )
            )
            isActive = true
        }
    }

    private fun refreshSession(info: PlaybackController.MediaInfo) {
        // 状态同步入口（订阅回调与 onStartCommand 均必经）：播放时持有带超时的
        // WifiLock，暂停时立即降级释放，避免暂停后长时间空占高性能 Wi-Fi。
        // 只在状态变化时动作，不在每秒进度回调里反复 acquire/release。
        if (info.playing != lastPlaying) {
            lastPlaying = info.playing
            if (info.playing) acquireWifiLock() else releaseWifiLock()
        }
        val state = if (info.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        val actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT or
            PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO or
            PlaybackState.ACTION_STOP
        try {
            mediaSession.setPlaybackState(
                PlaybackState.Builder()
                    .setActions(actions)
                    .setState(state, info.positionMs, 1f)
                    .build()
            )
            mediaSession.setMetadata(
                android.media.MediaMetadata.Builder()
                    .putString(android.media.MediaMetadata.METADATA_KEY_TITLE, info.title)
                    .putString(android.media.MediaMetadata.METADATA_KEY_ARTIST, info.subtitle)
                    .putLong(android.media.MediaMetadata.METADATA_KEY_DURATION, info.durationMs)
                    .build()
            )
        } catch (_: Exception) {
            /* session 已释放的边界场景 */
        }
    }

    private fun releaseSession() {
        if (sessionReleased) return
        sessionReleased = true
        try {
            mediaSession.isActive = false
            mediaSession.release()
        } catch (_: Exception) {
            /* ignore */
        }
    }

    // ==================== 通知 ====================

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "正在播放",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "视频 / 音乐后台播放控制"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            notificationManager.createNotificationChannel(channel)
        }
    }

    /** 构造带 5 个控制按钮的媒体通知；点内容区回到应用 */
    private fun buildNotification(info: PlaybackController.MediaInfo): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        val target = playbackNotificationTarget(info.kind)
        val activityIntent = when (target) {
            PlaybackNotificationTarget.MAIN -> Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            PlaybackNotificationTarget.PLAYER -> Intent(this, PlayerActivity::class.java).apply {
                // 回 MainActivity 会清掉其上的播放器。只唤回视频界面，不重发 URL / 初始进度；
                // singleTask 即使投递 onNewIntent，空请求也会在 releasePlayback 前直接返回。
                flags = Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            }
        }
        // 两类目标使用不同 component / requestCode；flags / extras 本身不参与 PendingIntent identity。
        // UPDATE_CURRENT 刷新已有 token，IMMUTABLE 防止接收方填入会重置视频的播放参数。
        val contentIntent = PendingIntent.getActivity(
            this,
            target.requestCode,
            activityIntent,
            pendingIntentFlags(PendingIntent.FLAG_UPDATE_CURRENT)
        )

        val style = Notification.MediaStyle()
            .setMediaSession(mediaSession.sessionToken)
            .setShowActionsInCompactView(0, 1, 2)

        builder
            .setSmallIcon(android.R.drawable.stat_sys_headset)
            .setContentTitle(info.title.ifBlank { getString(com.libretv.mobile.R.string.app_name) })
            .setContentText(info.subtitle)
            .setContentIntent(contentIntent)
            .setOnlyAlertOnce(true)
            .setOngoing(info.playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setStyle(style)
            .addAction(notificationAction(ACTION_PREVIOUS, "上一集 / 上一首", android.R.drawable.ic_media_previous))
            .addAction(
                notificationAction(
                    if (info.playing) ACTION_PAUSE else ACTION_PLAY,
                    if (info.playing) "暂停" else "播放",
                    if (info.playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
                )
            )
            .addAction(notificationAction(ACTION_NEXT, "下一集 / 下一首", android.R.drawable.ic_media_next))
            .addAction(notificationAction(ACTION_STOP, "停止", android.R.drawable.ic_menu_close_clear_cancel))

        coverBitmap?.let { builder.setLargeIcon(it) }
        return builder.build()
    }

    private fun notificationAction(action: String, label: String, icon: Int): Notification.Action {
        val intent = Intent(this, PlaybackService::class.java).setAction(action)
        val pendingIntent = PendingIntent.getService(
            this,
            action.hashCode(),
            intent,
            pendingIntentFlags(PendingIntent.FLAG_UPDATE_CURRENT)
        )
        return Notification.Action.Builder(icon, label, pendingIntent).build()
    }

    private fun postNotification(info: PlaybackController.MediaInfo) {
        try {
            startForeground(NOTIFICATION_ID, buildNotification(info))
        } catch (_: Exception) {
            /* 通知权限被关闭等场景：服务仍可运行，仅无可见通知 */
        }
    }

    /** 封面异步加载：公共 http(s) 小图，DNS、重定向、总耗时及完整响应体大小统一执行策略。 */
    private fun loadCoverIfNeeded(artworkUri: String?) {
        if (artworkUri == coverLoadedFor) return
        coverLoadedFor = artworkUri
        coverBitmap = null
        if (artworkUri.isNullOrBlank()) return
        if (!coverBusy.compareAndSet(false, true)) return
        coverExecutor.execute {
            var bitmap: Bitmap? = null
            try {
                // Artwork 没有独立的源授权；不得借用视频/音乐地址或 Referer 的 LAN 权限。
                val bytes = Http.getBytes(
                    artworkUri,
                    headers = mapOf(
                        "User-Agent" to "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 LibreTV"
                    ),
                    timeoutMs = 8000,
                    maxBytes = MAX_COVER_BYTES
                )
                bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            } catch (_: Exception) {
                /* 策略拒绝或下载失败时保留空封面，不再使用其它联网路径。 */
            } finally {
                coverBusy.set(false)
            }
            val result = bitmap
            if (result != null && coverLoadedFor == artworkUri) {
                coverBitmap = result
                mainHandler.post { postNotification(PlaybackController.current()) }
            }
        }
    }

    // ==================== 音频焦点 / 锁 ====================

    private fun requestAudioFocus() {
        focusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
            when (focusChange) {
                AudioManager.AUDIOFOCUS_LOSS -> PlaybackController.pause()
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> PlaybackController.pause()
                AudioManager.AUDIOFOCUS_GAIN -> { /* 用户主动恢复，避免抢焦点自动播放 */ }
            }
        }
        val listener = focusListener ?: return
        val attributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attributes)
                .setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener(listener, mainHandler)
                .build()
            try {
                @Suppress("DEPRECATION")
                audioManager.requestAudioFocus(focusRequest!!)
            } catch (_: Exception) {
                /* 部分机型不支持，忽略 */
            }
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(
                listener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN
            )
        }
    }

    private fun abandonAudioFocus() {
        val listener = focusListener
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
        } else if (listener != null) {
            @Suppress("DEPRECATION")
            audioManager.abandonAudioFocus(listener)
        }
    }

    private fun acquireLocks() {
        acquireWakeLock()
        acquireWifiLock()
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock?.isHeld == true) return
            val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
            val lock = wakeLock ?: powerManager.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "libretv:playback"
            ).also { it.setReferenceCounted(false); wakeLock = it }
            // 6 小时（WAKE_LOCK_HOLD_MS）不缩短：后台长播 / 长视频是核心场景。
            // 这是 PARTIAL_WAKE_LOCK 且带硬超时兜底，进程被回收即失效；
            // acquire(timeout) 超时自动释放，不用无限持有。
            lock.acquire(WAKE_LOCK_HOLD_MS)
        } catch (_: Exception) {
            /* 拿不到锁仅可能更快进入休眠，不阻断前台服务本身 */
        }
    }

    // WifiLock 的 API 没有 acquire(timeout)（WakeLock 才有），超时靠主线程 Handler
    // 到期主动 release 实现，效果等同：到期自动释放，不会无限占用。
    private val wifiLockTimeout = Runnable {
        if (!lastPlaying) return@Runnable
        releaseWifiLock()
        if (lastPlaying) acquireWifiLock() // 仍在播放则续期下一段 30min
    }

    private fun acquireWifiLock() {
        try {
            val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            val lock = wifiLock ?: wifiManager.createWifiLock(
                WifiManager.WIFI_MODE_FULL_HIGH_PERF,
                "libretv:playback"
            ).also { it.setReferenceCounted(false); wifiLock = it }
            // 带超时：WIFI_LOCK_HOLD_MS=30min。原来是无限 acquire()，进程若泄漏
            // 会无限期占用高性能 Wi-Fi。与 WakeLock 的 6h 错开：连续播放>30min 时
            // 由 Handler 到期自动续期（见 wifiLockTimeout）。
            mainHandler.removeCallbacks(wifiLockTimeout)
            if (!lock.isHeld) lock.acquire()
            mainHandler.postDelayed(wifiLockTimeout, WIFI_LOCK_HOLD_MS)
            wifiLockEndsAtMs = SystemClock.elapsedRealtime() + WIFI_LOCK_HOLD_MS
        } catch (_: Exception) {
            /* 拿不到锁仅可能降速，不阻断播放 */
        }
    }

    private fun releaseWifiLock() {
        mainHandler.removeCallbacks(wifiLockTimeout)
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
            /* ignore */
        }
        wifiLockEndsAtMs = 0L
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
            /* ignore */
        }
        releaseWifiLock()
    }

    companion object {
        const val CHANNEL_ID = "libretv_playback"
        const val NOTIFICATION_ID = 1001

        const val ACTION_START = "com.libretv.mobile.playback.START"
        const val ACTION_PLAY = "com.libretv.mobile.playback.PLAY"
        const val ACTION_PAUSE = "com.libretv.mobile.playback.PAUSE"
        const val ACTION_TOGGLE = "com.libretv.mobile.playback.TOGGLE"
        const val ACTION_NEXT = "com.libretv.mobile.playback.NEXT"
        const val ACTION_PREVIOUS = "com.libretv.mobile.playback.PREVIOUS"
        const val ACTION_SEEK = "com.libretv.mobile.playback.SEEK"
        const val ACTION_STOP = "com.libretv.mobile.playback.STOP"
        const val EXTRA_POSITION_MS = "positionMs"

        // WakeLock 保留 6 小时：后台长播需要；PARTIAL 且带硬超时，进程回收即失效。
        private const val WAKE_LOCK_HOLD_MS = 6 * 60 * 60 * 1000L
        // WifiLock 30 分钟一续：必须带超时防泄漏无限占用；与 WakeLock 6h 错开，
        // Handler 到期自动释放/续期，暂停时立即释放（见 wifiLockTimeout）。
        private const val WIFI_LOCK_HOLD_MS = 30 * 60 * 1000L
        private const val MAX_COVER_BYTES = 512 * 1024

        private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

        fun pendingIntentFlags(base: Int): Int =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) base or PendingIntent.FLAG_IMMUTABLE else base

        /** 统一入口：兼容 Android 8+ 的前台服务启动限制 */
        fun startForegroundCompat(context: Context, intent: Intent) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        /** 播放器开始播放时调用，拉起前台服务并登记元信息 */
        fun start(context: Context, info: PlaybackController.MediaInfo) {
            PlaybackController.publish(info)
            startForegroundCompat(context, Intent(context, PlaybackService::class.java).setAction(ACTION_START))
        }

        /** 播放器关闭时调用，停止前台服务并回收系统资源 */
        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, PlaybackService::class.java))
            } catch (_: Exception) {
                /* 服务未运行时忽略 */
            }
        }
    }
}
