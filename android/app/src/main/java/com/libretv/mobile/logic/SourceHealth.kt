package com.libretv.mobile.logic

import java.util.concurrent.ConcurrentHashMap

/**
 * 源健康状态 —— 与桌面端 src/main/catalog.ts 的 sourceBudget / markSourceDown 等价。
 *
 * 单个源在一次聚合里最多 6 秒；失败的源进入 5 分钟冷却，
 * 冷却期内只给 1.5 秒试探窗口，成功一次立即恢复。
 */
object SourceHealth {
    private const val SOURCE_BUDGET_MS = 6_000L
    private const val COOLDOWN_MS = 5 * 60 * 1000L
    private const val COOLDOWN_BUDGET_MS = 1_500L

    private val cooldownUntil = ConcurrentHashMap<String, Long>()

    fun budget(sourceId: String, requestTimeoutMs: Int, force: Boolean = false): Long {
        val base = minOf(requestTimeoutMs.toLong(), SOURCE_BUDGET_MS)
        if (force) return base
        val until = cooldownUntil[sourceId] ?: return base
        val now = System.currentTimeMillis()
        if (until <= now) {
            cooldownUntil.remove(sourceId, until)
            return base
        }
        return minOf(base, COOLDOWN_BUDGET_MS)
    }

    fun markDown(sourceId: String) {
        val now = System.currentTimeMillis()
        val existing = cooldownUntil[sourceId]
        // 冷却期内的试探失败不延长冷却：否则 1.5 秒短窗口会让「只是有点慢」的源永远出不来
        if (existing != null && existing > now) return
        cooldownUntil[sourceId] = now + COOLDOWN_MS
    }

    fun markUp(sourceId: String) {
        cooldownUntil.remove(sourceId)
    }

    fun clear() {
        cooldownUntil.clear()
    }
}
