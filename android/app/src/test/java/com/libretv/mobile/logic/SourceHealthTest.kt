package com.libretv.mobile.logic

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class SourceHealthTest {

    @After
    fun tearDown() {
        SourceHealth.clear()
    }

    @Test
    fun `默认预算不超过六秒`() {
        assertEquals(6_000L, SourceHealth.budget("a", 10_000))
        assertEquals(3_000L, SourceHealth.budget("b", 3_000))
    }

    @Test
    fun `失败后进入短试探窗口`() {
        SourceHealth.markDown("a")
        assertEquals(1_500L, SourceHealth.budget("a", 10_000))
        // 手动刷新时仍然给完整预算
        assertEquals(6_000L, SourceHealth.budget("a", 10_000, force = true))
    }

    @Test
    fun `成功一次立即恢复`() {
        SourceHealth.markDown("a")
        SourceHealth.markUp("a")
        assertEquals(6_000L, SourceHealth.budget("a", 10_000))
    }

    @Test
    fun `冷却期内重复失败不延长冷却`() {
        SourceHealth.markDown("a")
        SourceHealth.markDown("a")
        assertEquals(1_500L, SourceHealth.budget("a", 10_000))
    }
}
