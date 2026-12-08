package com.libretv.mobile.playback

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.view.KeyEvent

/**
 * 媒体按键兜底接收器。
 *
 * MediaSession 处于 active 时，framework 会直接把按键路由给 session；
 * 但锁屏/蓝牙耳机/线控在会话被系统回收等边界场景下仍可能发出
 * ACTION_MEDIA_BUTTON 广播，这里统一转成 PlaybackService 的动作，
 * 保证「按一下耳机就暂停/继续」始终有效。
 */
class MediaButtonReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MEDIA_BUTTON) return
        val keyEvent = intent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT) ?: return
        // 只响应按下（ACTION_DOWN），抬起时忽略，避免一次按键触发两次
        if (keyEvent.action != KeyEvent.ACTION_DOWN) return

        val action = when (keyEvent.keyCode) {
            KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_HEADSETHOOK,
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> PlaybackService.ACTION_TOGGLE
            KeyEvent.KEYCODE_MEDIA_PAUSE -> PlaybackService.ACTION_PAUSE
            KeyEvent.KEYCODE_MEDIA_NEXT -> PlaybackService.ACTION_NEXT
            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> PlaybackService.ACTION_PREVIOUS
            KeyEvent.KEYCODE_MEDIA_STOP -> PlaybackService.ACTION_STOP
            else -> null
        } ?: return

        val serviceIntent = Intent(context, PlaybackService::class.java).setAction(action)
        try {
            PlaybackService.startForegroundCompat(context, serviceIntent)
        } catch (_: Exception) {
            /* 后台启动被系统限制时忽略，session active 时本就不需要它 */
        }
    }
}
