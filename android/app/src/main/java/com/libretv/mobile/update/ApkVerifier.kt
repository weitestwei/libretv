package com.libretv.mobile.update

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import java.io.File

internal data class InstalledUpdateVersion(val version: String, val versionCode: Long)

/** Only public PackageManager signer identities are compared; no key files or credential bytes. */
@Suppress("DEPRECATION")
internal class ApkVerifier(private val context: Context) {
    private val packageManager = context.packageManager
    private val flags: Int
        get() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

    fun installedVersion(): InstalledUpdateVersion {
        val info = installed()
        return InstalledUpdateVersion(info.versionName ?: "", versionCode(info))
    }

    fun verify(file: File, update: AndroidUpdate) {
        val current = installed()
        // PackageManager verifies the APK's certificate chain / proof of rotation when collecting signatures.
        val apk = packageManager.getPackageArchiveInfo(file.absolutePath, flags)
            ?: throw IllegalArgumentException("下载文件不是可验证的 Android APK")
        require(apk.packageName == context.packageName && apk.packageName == current.packageName) {
            "更新 APK 包名与当前应用不一致"
        }
        require(apk.versionName == update.manifest.version) { "更新 APK 版本号与更新清单不一致" }
        require(versionCode(apk) == update.artifact.versionCode) { "更新 APK 版本代码与更新清单不一致" }
        require(versionCode(apk) > versionCode(current) &&
            UpdateVersions.compare(update.manifest.version, current.versionName ?: "") > 0) {
            "更新 APK 必须高于当前已安装版本"
        }
        val currentApp = current.applicationInfo ?: throw IllegalArgumentException("无法读取当前应用构建类型")
        val candidateApp = apk.applicationInfo ?: throw IllegalArgumentException("无法读取更新 APK 构建类型")
        val currentDebug = currentApp.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val candidateDebug = candidateApp.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        require(currentDebug == candidateDebug) { "不能在调试版与正式版之间进行在线升级" }
        require(signingContinuous(current, apk)) { "更新 APK 签名与当前应用不连续，已拒绝安装" }
    }

    private fun signingContinuous(current: PackageInfo, apk: PackageInfo): Boolean {
        if (Build.VERSION.SDK_INT >= 28) {
            val installed = current.signingInfo ?: return false
            val candidate = apk.signingInfo ?: return false
            val installedSigners = installed.apkContentsSigners?.toSet() ?: emptySet()
            val candidateSigners = candidate.apkContentsSigners?.toSet() ?: emptySet()
            val rotation = !installed.hasMultipleSigners() && !candidate.hasMultipleSigners()
            val history = if (rotation) candidate.signingCertificateHistory?.toList() else null
            return UpdateSigners.continuous(installedSigners, candidateSigners, history, rotation)
        }
        val installedSigners: Set<Signature> = current.signatures?.toSet() ?: emptySet()
        val candidateSigners: Set<Signature> = apk.signatures?.toSet() ?: emptySet()
        return UpdateSigners.continuous(installedSigners, candidateSigners, null, false)
    }

    private fun installed(): PackageInfo = packageManager.getPackageInfo(context.packageName, flags)

    private fun versionCode(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
}
