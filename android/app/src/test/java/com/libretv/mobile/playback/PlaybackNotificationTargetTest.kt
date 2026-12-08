package com.libretv.mobile.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/** 只验证纯逻辑目标选择；Android task 栈、onNewIntent 与 PendingIntent 投递须在设备上验证。 */
class PlaybackNotificationTargetTest {
    @Test
    fun `music returns to main for both playing and paused states`() {
        for (playing in listOf(true, false)) {
            val info = PlaybackController.MediaInfo(kind = PlaybackController.Kind.MUSIC, playing = playing)
            assertEquals(PlaybackNotificationTarget.MAIN, playbackNotificationTarget(info.kind))
        }
    }

    @Test
    fun `video returns to player for both playing and paused states`() {
        for (playing in listOf(true, false)) {
            val info = PlaybackController.MediaInfo(kind = PlaybackController.Kind.VIDEO, playing = playing)
            assertEquals(PlaybackNotificationTarget.PLAYER, playbackNotificationTarget(info.kind))
        }
    }

    @Test
    fun `switching media kind selects the current target without retaining the previous one`() {
        val kinds = listOf(PlaybackController.Kind.MUSIC, PlaybackController.Kind.VIDEO, PlaybackController.Kind.MUSIC)
        assertEquals(
            listOf(PlaybackNotificationTarget.MAIN, PlaybackNotificationTarget.PLAYER, PlaybackNotificationTarget.MAIN),
            kinds.map(::playbackNotificationTarget)
        )
    }

    @Test
    fun `music and video have distinct stable pending intent request codes`() {
        val music = playbackNotificationTarget(PlaybackController.Kind.MUSIC)
        val video = playbackNotificationTarget(PlaybackController.Kind.VIDEO)
        assertNotEquals(music.requestCode, video.requestCode)
        assertEquals(music.requestCode, playbackNotificationTarget(PlaybackController.Kind.MUSIC).requestCode)
        assertEquals(video.requestCode, playbackNotificationTarget(PlaybackController.Kind.VIDEO).requestCode)
    }
}
