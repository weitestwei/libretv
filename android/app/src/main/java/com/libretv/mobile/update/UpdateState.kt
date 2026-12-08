package com.libretv.mobile.update

import org.json.JSONObject

internal enum class UpdatePhase(val wireName: String) {
    UNCONFIGURED("unconfigured"), IDLE("idle"), CHECKING("checking"), AVAILABLE("available"),
    UNAVAILABLE("unavailable"), UP_TO_DATE("up-to-date"), DOWNLOADING("downloading"), DOWNLOADED("downloaded"),
    INSTALLING("installing"), ERROR("error")
}

/** Mutations are serialized by UpdateManager's lock; generation fences cancelled/late workers. */
internal class UpdateState(
    private val currentVersion: String,
    private val currentVersionCode: Long,
    private val configured: Boolean
) {
    var phase = if (configured) UpdatePhase.IDLE else UpdatePhase.UNCONFIGURED
        private set
    var selection: AndroidUpdate? = null
        private set
    var generation = 0L
        private set
    var downloadedBytes = 0L
        private set
    var error: String? = null
        private set

    fun status(): JSONObject = JSONObject().apply {
        put("phase", phase.wireName)
        put("currentVersion", currentVersion)
        put("currentVersionCode", currentVersionCode)
        selection?.let { update ->
            put("release", JSONObject().apply {
                put("version", update.manifest.version)
                put("publishedAt", update.manifest.publishedAt)
                put("notes", update.manifest.notes)
                put("size", update.artifact.size)
            })
        }
        put("downloadedBytes", downloadedBytes)
        put("totalBytes", selection?.artifact?.size ?: 0L)
        error?.let { put("error", it) }
    }

    fun beginCheck(): Long? {
        if (!configured || phase in BUSY_OR_READY) return null
        generation++
        phase = UpdatePhase.CHECKING
        selection = null
        downloadedBytes = 0
        error = null
        return generation
    }

    fun checked(token: Long, manifest: UpdateManifest): Boolean {
        if (!active(token, UpdatePhase.CHECKING)) return false
        if (manifest.artifacts.none { it.platform == "android" }) {
            selection = null
            phase = UpdatePhase.UNAVAILABLE
        } else {
            selection = UpdateManifestParser.selectAndroid(manifest, currentVersion, currentVersionCode)
            phase = if (selection == null) UpdatePhase.UP_TO_DATE else UpdatePhase.AVAILABLE
        }
        downloadedBytes = 0
        error = null
        return true
    }

    fun beginDownload(): Long? {
        if (!configured || phase in BUSY_OR_READY) return null
        require(selection != null) { "请先检查可用更新" }
        generation++
        phase = UpdatePhase.DOWNLOADING
        downloadedBytes = 0
        error = null
        return generation
    }

    fun progress(token: Long, bytes: Long) {
        if (!active(token, UpdatePhase.DOWNLOADING)) return
        require(bytes in downloadedBytes..selection!!.artifact.size) { "更新下载进度无效" }
        downloadedBytes = bytes
    }

    fun downloaded(token: Long): Boolean {
        if (!active(token, UpdatePhase.DOWNLOADING)) return false
        require(downloadedBytes == selection!!.artifact.size) { "更新下载不完整" }
        phase = UpdatePhase.DOWNLOADED
        error = null
        return true
    }

    fun failed(token: Long, message: String): Boolean {
        if (token != generation) return false
        phase = UpdatePhase.ERROR
        downloadedBytes = 0
        error = message
        return true
    }

    fun permissionRequired() {
        check(phase == UpdatePhase.DOWNLOADED)
        error = "请在系统设置中允许此应用安装未知应用，返回后再次点击安装"
    }

    fun beginInstall(): Boolean {
        if (phase != UpdatePhase.DOWNLOADED) return false
        phase = UpdatePhase.INSTALLING
        error = null
        return true
    }

    fun installerReturned() {
        if (phase == UpdatePhase.INSTALLING) phase = UpdatePhase.DOWNLOADED
    }

    fun cancel(): Boolean {
        // The system installer may still be reading the granted URI. Its own UI handles cancellation.
        if (phase == UpdatePhase.INSTALLING) return false
        generation++
        downloadedBytes = 0
        error = null
        phase = when {
            !configured -> UpdatePhase.UNCONFIGURED
            selection != null -> UpdatePhase.AVAILABLE
            else -> UpdatePhase.IDLE
        }
        return true
    }

    fun active(token: Long, expected: UpdatePhase): Boolean = token == generation && phase == expected

    companion object {
        private val BUSY_OR_READY = setOf(
            UpdatePhase.CHECKING, UpdatePhase.DOWNLOADING, UpdatePhase.DOWNLOADED, UpdatePhase.INSTALLING
        )
    }
}
