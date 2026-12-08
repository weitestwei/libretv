package com.libretv.mobile.logic

/** READY is not recovery. Only sustained forward playback replenishes this finite retry budget. */
class PlaybackRetryBudget(
    private val maxRetries: Int = 2,
    private val stableProgressMs: Long = 15_000L
) {
    var retries: Int = 0
        private set
    private var previousPosition: Long? = null
    private var progressedMs = 0L

    fun takeRetry(positionMs: Long): Int? {
        discontinuity(positionMs)
        if (retries >= maxRetries) return null
        retries++
        return retries
    }

    fun observe(positionMs: Long, playing: Boolean) {
        val previous = previousPosition
        previousPosition = positionMs
        if (!playing || previous == null) {
            progressedMs = 0L
            return
        }
        val delta = positionMs - previous
        // UI ticks are one second apart. Large jumps are seeks, not evidence of recovery.
        if (delta <= 0L || delta > 5_000L) progressedMs = 0L else progressedMs += delta
        if (progressedMs >= stableProgressMs) {
            retries = 0
            progressedMs = 0L
        }
    }

    fun discontinuity(positionMs: Long) {
        previousPosition = positionMs
        progressedMs = 0L
    }

    fun reset() {
        retries = 0
        previousPosition = null
        progressedMs = 0L
    }
}
