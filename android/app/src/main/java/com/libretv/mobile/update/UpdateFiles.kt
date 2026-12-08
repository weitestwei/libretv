package com.libretv.mobile.update

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/** Bounded stream verifier, shared by the downloader and offline JVM tests; APK bytes stay native. */
internal object UpdateFiles {
    fun copyVerified(
        input: InputStream,
        output: OutputStream,
        size: Long,
        sha256: String,
        checkActive: () -> Unit,
        progress: (Long) -> Unit
    ) {
        require(size in 1..UpdateManifestParser.MAX_ARTIFACT_BYTES) { "更新安装包大小无效" }
        require(Regex("^[a-fA-F0-9]{64}$").matches(sha256)) { "更新安装包 SHA-256 无效" }
        val expected = ByteArray(32) { index -> sha256.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(32 * 1024)
        var bytes = 0L
        while (true) {
            checkActive()
            // Probe only one extra byte beyond the declared size, including unknown-length bodies.
            val wanted = minOf(buffer.size.toLong(), size - bytes + 1).toInt()
            val read = input.read(buffer, 0, wanted)
            checkActive()
            if (read == -1) break
            if (read == 0) continue
            if (read > size - bytes) throw IOException("更新安装包实际大小超过清单声明")
            output.write(buffer, 0, read)
            digest.update(buffer, 0, read)
            bytes += read
            progress(bytes)
        }
        if (bytes != size) throw IOException("更新安装包下载不完整：实际大小与清单不一致")
        if (!MessageDigest.isEqual(expected, digest.digest())) throw IOException("更新安装包 SHA-256 校验失败")
        checkActive()
    }
}

/** Directional continuity: a shared old ancestor never authorizes a sibling or rollback signer. */
internal object UpdateSigners {
    fun <T> continuous(
        installed: Set<T>,
        candidate: Set<T>,
        candidateHistory: List<T>?,
        allowRotation: Boolean
    ): Boolean {
        if (installed.isEmpty() || candidate.isEmpty()) return false
        if (installed == candidate) return true
        if (!allowRotation || installed.size != 1 || candidate.size != 1) return false
        val history = candidateHistory ?: return false
        if (history.size < 2 || history.toSet().size != history.size || history.last() != candidate.single()) return false
        return installed.single() in history.dropLast(1)
    }
}
