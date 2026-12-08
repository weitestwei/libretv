package com.libretv.mobile.update

import org.junit.Assert.*
import org.junit.Test

class UpdateStateTest {
    @Test fun `unconfigured source stays unconfigured and exposes only shared metadata fields`() {
        val state = UpdateState("0.6.4", 16, false)
        assertNull(state.beginCheck())
        assertNull(state.beginDownload())
        assertFalse(state.beginInstall())
        state.cancel()
        val status = state.status()
        assertEquals("unconfigured", status.getString("phase"))
        assertEquals("0.6.4", status.getString("currentVersion"))
        assertEquals(16L, status.getLong("currentVersionCode"))
        assertEquals(0L, status.getLong("downloadedBytes"))
        assertEquals(0L, status.getLong("totalBytes"))
        assertEquals(setOf("phase", "currentVersion", "currentVersionCode", "downloadedBytes", "totalBytes"), status.keySet())
    }

    @Test fun `repeated checks are idempotent and current or older Android release returns up-to-date`() {
        for ((version, code) in listOf("0.6.3" to 15L, "0.6.4" to 16L)) {
            val state = UpdateState("0.6.4", 16, true)
            val token = state.beginCheck()!!
            assertEquals("checking", state.status().getString("phase"))
            assertNull(state.beginCheck())
            assertNull(state.beginDownload())
            assertTrue(state.checked(token, parseUpdateFixture(updateFixture(version, code))))
            assertEquals("up-to-date", state.status().getString("phase"))
            assertNotNull(state.beginCheck())
        }
    }

    @Test fun `Windows-only releases stay unavailable for newer same and older versions without stale download metadata`() {
        for (version in listOf("0.6.3", "0.6.4", "0.6.5")) {
            val state = available()
            val download = state.beginDownload()!!
            state.progress(download, 500)
            state.failed(download, "下载中断")
            val token = state.beginCheck()!!
            assertTrue(state.checked(token, windowsOnly(version)))
            val status = state.status()
            assertEquals("unavailable", status.getString("phase"))
            assertEquals("0.6.4", status.getString("currentVersion"))
            assertEquals(0L, status.getLong("downloadedBytes"))
            assertEquals(0L, status.getLong("totalBytes"))
            assertFalse(status.has("release"))
            assertFalse(status.has("error"))
            assertNull(state.selection)
            assertThrows(IllegalArgumentException::class.java) { state.beginDownload() }
            assertFalse(state.beginInstall())
            assertEquals("unavailable", state.status().getString("phase"))
            assertTrue(state.checked(state.beginCheck()!!, parseUpdateFixture()))
            assertEquals("available", state.status().getString("phase"))
        }
    }

    @Test fun `cancelled and previous check results cannot replace unavailable or restore a stale release`() {
        val state = available()
        val old = state.beginCheck()!!
        state.cancel()
        val latest = state.beginCheck()!!
        assertFalse(state.checked(old, windowsOnly("0.6.5")))
        assertEquals("checking", state.status().getString("phase"))
        assertTrue(state.checked(latest, windowsOnly("0.6.5")))
        assertFalse(state.checked(old, parseUpdateFixture()))
        assertFalse(state.failed(old, "迟到的错误"))
        assertEquals("unavailable", state.status().getString("phase"))
        assertFalse(state.status().has("release"))
        assertFalse(state.status().has("error"))
        val retry = state.beginCheck()!!
        assertFalse(state.checked(latest, windowsOnly("0.6.5")))
        assertTrue(state.checked(retry, parseUpdateFixture()))
        assertEquals("available", state.status().getString("phase"))
        assertFalse(state.checked(latest, windowsOnly("0.6.5")))
        assertEquals("available", state.status().getString("phase"))
    }

    @Test fun `invalid Android version codes remain errors rather than unavailable`() {
        for (code in listOf(15L, 16L)) {
            val state = UpdateState("0.6.4", 16, true)
            val token = state.beginCheck()!!
            val failure = assertThrows(IllegalArgumentException::class.java) {
                state.checked(token, parseUpdateFixture(updateFixture(code = code)))
            }
            assertTrue(state.failed(token, failure.message!!))
            assertEquals("error", state.status().getString("phase"))
            assertTrue(state.status().getString("error").contains("必须大于当前"))
            assertFalse(state.status().has("release"))
        }
    }

    @Test fun `available download and installer lifecycle contain no URL hash or filesystem metadata`() {
        val state = available()
        val update = selectedUpdateFixture()
        val available = state.status()
        assertEquals("available", available.getString("phase"))
        val release = available.getJSONObject("release")
        assertEquals(setOf("version", "publishedAt", "notes", "size"), release.keySet())
        assertEquals(update.artifact.size, release.getLong("size"))
        assertFalse(available.toString().contains("https://"))
        assertFalse(available.toString().contains("sha256"))
        val token = state.beginDownload()!!
        assertNull(state.beginDownload())
        assertNull(state.beginCheck())
        state.progress(token, 500)
        assertEquals(500L, state.status().getLong("downloadedBytes"))
        assertThrows(IllegalArgumentException::class.java) { state.progress(token, 499) }
        assertThrows(IllegalArgumentException::class.java) { state.downloaded(token) }
        state.progress(token, update.artifact.size)
        assertTrue(state.downloaded(token))
        assertEquals("downloaded", state.status().getString("phase"))
        assertNull(state.beginDownload())
        state.permissionRequired()
        assertEquals("downloaded", state.status().getString("phase"))
        assertTrue(state.status().getString("error").contains("再次点击安装"))
        assertTrue(state.beginInstall())
        assertFalse(state.beginInstall())
        assertFalse(state.cancel())
        assertFalse(state.status().has("error"))
        assertEquals("installing", state.status().getString("phase"))
        state.installerReturned()
        assertEquals("downloaded", state.status().getString("phase"))
        assertTrue(state.beginInstall())
    }

    @Test fun `cancelled checking and downloading cannot publish late errors progress or readiness`() {
        val state = UpdateState("0.6.4", 16, true)
        val oldCheck = state.beginCheck()!!
        assertTrue(state.cancel())
        assertFalse(state.checked(oldCheck, parseUpdateFixture()))
        assertFalse(state.failed(oldCheck, "late failure"))
        assertEquals("idle", state.status().getString("phase"))
        val check = state.beginCheck()!!
        state.checked(check, parseUpdateFixture())
        val oldDownload = state.beginDownload()!!
        state.progress(oldDownload, 1000)
        state.cancel()
        val retry = state.beginDownload()!!
        state.progress(oldDownload, 12345)
        assertFalse(state.downloaded(oldDownload))
        assertFalse(state.failed(oldDownload, "stale worker"))
        assertEquals(0L, state.status().getLong("downloadedBytes"))
        state.progress(retry, 12345)
        assertTrue(state.downloaded(retry))
        state.cancel()
        assertEquals("available", state.status().getString("phase"))
        assertEquals(0L, state.status().getLong("downloadedBytes"))
    }

    @Test fun `error state supports checking again and downloading the selected release again`() {
        val state = available()
        val first = state.beginDownload()!!
        state.progress(first, 100)
        state.failed(first, "SHA-256 校验失败")
        assertEquals("error", state.status().getString("phase"))
        assertEquals(0L, state.status().getLong("downloadedBytes"))
        assertTrue(state.status().has("release"))
        val retry = state.beginDownload()!!
        assertFalse(state.status().has("error"))
        state.failed(retry, "网络中断")
        val checkAgain = state.beginCheck()!!
        assertFalse(state.status().has("release"))
        assertFalse(state.status().has("error"))
        state.checked(checkAgain, parseUpdateFixture())
        assertEquals("available", state.status().getString("phase"))
    }

    private fun available(): UpdateState = UpdateState("0.6.4", 16, true).apply {
        checked(beginCheck()!!, parseUpdateFixture())
    }

    private fun windowsOnly(version: String): UpdateManifest {
        val json = updateFixture(version)
        json.getJSONArray("artifacts").getJSONObject(0)
            .put("platform", "windows").put("arch", "x64").put("kind", "installer")
            .remove("versionCode")
        return parseUpdateFixture(json)
    }
}
