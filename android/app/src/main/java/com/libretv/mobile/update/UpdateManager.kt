package com.libretv.mobile.update

import android.app.Activity
import android.app.Application
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.provider.Settings
import android.system.Os
import androidx.core.content.FileProvider
import com.libretv.mobile.BuildConfig
import okhttp3.Call
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InterruptedIOException
import java.lang.ref.WeakReference
import java.net.SocketTimeoutException
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * App-context singleton. check() runs on the bridge's background workload; download() only schedules
 * work on its own bounded single worker. install(Activity) MUST be invoked on the main thread.
 * status() returns metadata only. No source URL, APK bytes or signing credentials cross the bridge.
 */
class UpdateManager private constructor(context: Context) {
    private val context = context.applicationContext
    private val lock = Any()
    private val verifier = ApkVerifier(this.context)
    private val installed = verifier.installedVersion()
    private val state = UpdateState(installed.version, installed.versionCode, BuildConfig.UPDATE_URL.isNotBlank())
    private val executor = ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue<Runnable>(1)) { task ->
        Thread(task, "libretv-apk-update").apply { isDaemon = true }
    }
    private val pendingDirectory = File(this.context.filesDir, "updates/pending")
    private val readyDirectory = File(this.context.filesDir, "updates/ready")
    private var pendingFile: File? = null
    private var readyFile: File? = null
    private var activeCall: Pair<Long, Call>? = null
    private var downloadTask: Future<*>? = null
    private var closed = false
    private var cleanedOrphans = false
    private var externalFlow: ExternalFlow? = null
    private var externalHost: WeakReference<Activity>? = null
    private var externalHostPaused = false
    private val application = this.context as? Application
    private val lifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityPaused(activity: Activity) {
            synchronized(lock) {
                if (externalHost?.get() === activity) externalHostPaused = true
            }
        }

        override fun onActivityResumed(activity: Activity) {
            synchronized(lock) {
                if (externalHost?.get() === activity && externalHostPaused) endExternalFlow()
            }
        }

        override fun onActivityDestroyed(activity: Activity) {
            synchronized(lock) {
                if (externalHost?.get() === activity) endExternalFlow()
            }
        }

        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
        override fun onActivityStarted(activity: Activity) = Unit
        override fun onActivityStopped(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    }

    init {
        application?.registerActivityLifecycleCallbacks(lifecycle)
    }

    fun status(): JSONObject = synchronized(lock) { state.status() }

    fun check(): JSONObject {
        val token = synchronized(lock) {
            if (closed) return state.status()
            state.beginCheck() ?: return state.status()
        }
        var call: Call? = null
        try {
            val started = System.nanoTime()
            call = UpdateHttp.newCall(BuildConfig.UPDATE_URL, CHECK_TIMEOUT_MS)
            registerCall(token, UpdatePhase.CHECKING, call)
            val manifest = UpdateHttp.consume(call) { response ->
                UpdateManifestParser.parse(UpdateHttp.manifestBytes(response) {
                    checkActive(token, UpdatePhase.CHECKING, started, CHECK_TIMEOUT_MS)
                })
            }
            checkActive(token, UpdatePhase.CHECKING, started, CHECK_TIMEOUT_MS)
            val update = UpdateManifestParser.selectAndroid(manifest, installed.version, installed.versionCode)
            synchronized(lock) { state.checked(token, update) }
        } catch (failure: Exception) {
            synchronized(lock) { state.failed(token, errorMessage(failure)) }
        } finally {
            clearCall(token, call)
        }
        return status()
    }

    /** Idempotent while queued/running/ready; at most one running task and one retry can be queued. */
    fun download(): JSONObject = synchronized(lock) {
        if (closed) return state.status()
        val token = try {
            state.beginDownload() ?: return state.status()
        } catch (failure: IllegalArgumentException) {
            state.failed(state.generation, errorMessage(failure))
            return state.status()
        }
        val update = state.selection!!
        try {
            downloadTask = executor.submit { runDownload(token, update) }
        } catch (_: RejectedExecutionException) {
            state.failed(token, "更新后台任务暂时繁忙，请重试")
        }
        state.status()
    }

    fun cancel(): JSONObject {
        val cleanup: List<File>
        val call: Call?
        val task: Future<*>?
        synchronized(lock) {
            if (closed || !state.cancel()) return state.status()
            call = activeCall?.second
            activeCall = null
            task = downloadTask
            downloadTask = null
            cleanup = listOfNotNull(pendingFile, readyFile)
            pendingFile = null
            readyFile = null
            endExternalFlow()
        }
        call?.cancel()
        task?.cancel(true)
        executor.purge()
        cleanup.forEach { it.delete() }
        return status()
    }

    /** Main thread only. Unknown-source settings never install automatically on return. */
    fun install(activity: Activity): JSONObject = synchronized(lock) {
        if (closed || state.phase == UpdatePhase.UNCONFIGURED) return state.status()
        if (Looper.myLooper() != Looper.getMainLooper()) {
            failInstall("安装操作必须在主线程执行")
            return state.status()
        }
        if (externalFlow != null || state.phase in setOf(UpdatePhase.INSTALLING, UpdatePhase.CHECKING, UpdatePhase.DOWNLOADING)) {
            return state.status()
        }
        if (state.phase != UpdatePhase.DOWNLOADED) {
            state.failed(state.generation, "请先下载并验证更新安装包")
            return state.status()
        }
        try {
            require(!activity.isFinishing && !activity.isDestroyed) { "当前页面不可用于安装，请重新打开应用后重试" }
            val file = readyFile ?: throw IllegalArgumentException("更新安装包已失效，请重新下载")
            require(file.isFile && file.length() == state.selection!!.artifact.size && file.parentFile == readyDirectory) {
                "更新安装包已失效，请重新下载"
            }
            if (Build.VERSION.SDK_INT >= 26 && !context.packageManager.canRequestPackageInstalls()) {
                state.permissionRequired()
                beginExternalFlow(activity, ExternalFlow.SETTINGS)
                activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}")))
                return state.status()
            }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.update-files", file)
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .apply { clipData = ClipData.newRawUri("LibreTV update", uri) }
            check(state.beginInstall())
            beginExternalFlow(activity, ExternalFlow.INSTALLER)
            activity.startActivity(intent)
        } catch (failure: Exception) {
            endExternalFlow()
            failInstall(errorMessage(failure))
        }
        state.status()
    }

    /** Optional app-level shutdown; never couple this to a player or foreground playback service. */
    fun destroy() {
        val cleanup: List<File>
        val call: Call?
        synchronized(lock) {
            if (closed) return
            closed = true
            call = activeCall?.second
            activeCall = null
            downloadTask?.cancel(true)
            downloadTask = null
            // Preserve an APK still being consumed by the system installer until the next app run.
            cleanup = listOfNotNull(pendingFile, readyFile.takeUnless { state.phase == UpdatePhase.INSTALLING })
            pendingFile = null
            readyFile = null
            state.cancel()
            state.failed(state.generation, "更新管理器已关闭")
            endExternalFlow()
        }
        call?.cancel()
        executor.shutdownNow()
        cleanup.forEach { it.delete() }
        application?.unregisterActivityLifecycleCallbacks(lifecycle)
        synchronized(Companion) { if (instance === this) instance = null }
    }

    private fun runDownload(token: Long, update: AndroidUpdate) {
        val started = System.nanoTime()
        val name = UUID.randomUUID().toString()
        val pending = File(pendingDirectory, "$name.part")
        val ready = File(readyDirectory, "$name.apk")
        var published = false
        var call: Call? = null
        try {
            checkActive(token, UpdatePhase.DOWNLOADING, started, DOWNLOAD_TIMEOUT_MS)
            require(pendingDirectory.isDirectory || pendingDirectory.mkdirs()) { "无法创建更新下载目录" }
            require(readyDirectory.isDirectory || readyDirectory.mkdirs()) { "无法创建更新安装目录" }
            synchronized(lock) {
                checkActive(token, UpdatePhase.DOWNLOADING, started, DOWNLOAD_TIMEOUT_MS)
                if (!cleanedOrphans) {
                    // Crash leftovers are never treated as verified/installable after a process restart.
                    pendingDirectory.listFiles()?.filter { it.name.endsWith(".part") }?.forEach { it.delete() }
                    readyDirectory.listFiles()?.filter { it.name.endsWith(".apk") }?.forEach { it.delete() }
                    cleanedOrphans = true
                }
                pendingFile = pending
            }
            call = UpdateHttp.newCall(update.artifact.url, DOWNLOAD_TIMEOUT_MS)
            registerCall(token, UpdatePhase.DOWNLOADING, call)
            UpdateHttp.consume(call) { response ->
                val body = response.body!!
                val declared = UpdateHttp.contentLength(response)
                require((declared == null || declared == update.artifact.size) &&
                    (body.contentLength() < 0 || body.contentLength() == update.artifact.size)) {
                    "更新安装包 Content-Length 与清单大小不一致"
                }
                FileOutputStream(pending).use { output ->
                    UpdateFiles.copyVerified(body.byteStream(), output, update.artifact.size, update.artifact.sha256,
                        checkActive = { checkActive(token, UpdatePhase.DOWNLOADING, started, DOWNLOAD_TIMEOUT_MS) },
                        progress = { bytes -> synchronized(lock) { state.progress(token, bytes) } })
                    output.flush()
                    output.fd.sync()
                }
            }
            checkActive(token, UpdatePhase.DOWNLOADING, started, DOWNLOAD_TIMEOUT_MS)
            verifier.verify(pending, update)
            checkActive(token, UpdatePhase.DOWNLOADING, started, DOWNLOAD_TIMEOUT_MS)
            synchronized(lock) {
                checkActive(token, UpdatePhase.DOWNLOADING, started, DOWNLOAD_TIMEOUT_MS)
                // Both directories are on private filesDir's filesystem. No copy fallback can expose a partial APK.
                Os.rename(pending.absolutePath, ready.absolutePath)
                pendingFile = null
                readyFile = ready
                check(state.downloaded(token))
                published = true
            }
        } catch (failure: Exception) {
            synchronized(lock) { state.failed(token, errorMessage(failure)) }
        } finally {
            call?.cancel()
            clearCall(token, call)
            pending.delete()
            if (!published) ready.delete()
            synchronized(lock) {
                if (pendingFile == pending) pendingFile = null
                if (state.generation == token) downloadTask = null
            }
        }
    }

    private fun registerCall(token: Long, phase: UpdatePhase, call: Call) {
        synchronized(lock) {
            if (closed || !state.active(token, phase)) {
                call.cancel()
                throw InterruptedIOException("更新请求已取消")
            }
            activeCall = token to call
        }
    }

    private fun clearCall(token: Long, call: Call?) {
        synchronized(lock) {
            if (activeCall?.first == token && activeCall?.second === call) activeCall = null
        }
    }

    private fun checkActive(token: Long, phase: UpdatePhase, started: Long, timeoutMs: Long) {
        if (Thread.currentThread().isInterrupted) throw InterruptedIOException("更新请求已取消")
        synchronized(lock) {
            if (closed || !state.active(token, phase)) throw InterruptedIOException("更新请求已取消")
        }
        if (System.nanoTime() - started >= TimeUnit.MILLISECONDS.toNanos(timeoutMs)) {
            throw SocketTimeoutException("更新请求超时，请重试")
        }
    }

    private fun failInstall(message: String) {
        readyFile?.delete()
        readyFile = null
        state.failed(state.generation, message)
    }

    private fun beginExternalFlow(activity: Activity, flow: ExternalFlow) {
        externalFlow = flow
        externalHost = WeakReference(activity)
        externalHostPaused = false
    }

    private fun endExternalFlow() {
        if (externalFlow == ExternalFlow.INSTALLER) state.installerReturned()
        externalFlow = null
        externalHost?.clear()
        externalHost = null
        externalHostPaused = false
    }

    private enum class ExternalFlow { SETTINGS, INSTALLER }

    companion object {
        private const val CHECK_TIMEOUT_MS = 20_000L
        private const val DOWNLOAD_TIMEOUT_MS = 10 * 60_000L
        @Volatile private var instance: UpdateManager? = null

        @JvmStatic
        fun get(context: Context): UpdateManager = instance ?: synchronized(this) {
            instance ?: UpdateManager(context.applicationContext).also { instance = it }
        }

        private fun errorMessage(failure: Exception): String = when (failure) {
            is SocketTimeoutException -> "更新请求超时，请重试"
            is InterruptedIOException -> "更新请求已取消，请重试"
            is android.content.ActivityNotFoundException -> "系统未提供安装或授权页面，无法安装更新"
            is SecurityException -> "系统拒绝更新安装操作，请检查安装权限"
            else -> (failure.message ?: "更新操作失败，请重试").take(500)
        }
    }
}
