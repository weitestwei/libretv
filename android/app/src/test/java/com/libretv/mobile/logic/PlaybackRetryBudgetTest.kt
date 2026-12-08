package com.libretv.mobile.logic

import org.junit.Assert.*
import org.junit.Test

class PlaybackRetryBudgetTest {
    @Test fun `ready cycles and paused or stalled position cannot replenish retries`() {
        val budget = PlaybackRetryBudget()
        assertEquals(1, budget.takeRetry(0))
        repeat(20) { budget.observe(0, playing = true) }
        assertEquals(2, budget.takeRetry(0))
        repeat(20) { budget.observe(it * 1000L, playing = false) }
        assertNull(budget.takeRetry(20_000))
        assertEquals(2, budget.retries)
    }

    @Test fun `only sustained natural playback recovers budget and seeks do not count`() {
        val budget = PlaybackRetryBudget()
        assertEquals(1, budget.takeRetry(0))
        assertEquals(2, budget.takeRetry(0))
        budget.observe(300_000L, true)
        assertEquals(2, budget.retries)
        budget.discontinuity(600_000L)
        repeat(14) { budget.observe(601_000L + it * 1000L, true) }
        assertEquals(2, budget.retries)
        budget.observe(615_000L, true)
        assertEquals(0, budget.retries)
        assertEquals(1, budget.takeRetry(615_000L))
    }
}
