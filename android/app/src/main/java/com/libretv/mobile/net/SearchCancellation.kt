package com.libretv.mobile.net

/** 在桥收到调用时创建：排队时间也计入搜索的整体预算。自然超时不等于主动取消。 */
class SearchCancellation(private val budgetMs: Long = 6_000L) {
    internal val startedNanos = System.nanoTime()
    private val lock = Any()
    private var cancelled = false
    private val listeners = mutableSetOf<() -> Unit>()

    fun isCancelled(): Boolean = synchronized(lock) { cancelled }

    fun remainingMs(): Long = remainingMs(budgetMs)

    internal fun deadlineNanos(limitMs: Long = budgetMs): Long =
        startedNanos + minOf(budgetMs, limitMs).coerceAtLeast(0L) * 1_000_000L

    internal fun remainingMs(limitMs: Long): Long =
        ((deadlineNanos(limitMs) - System.nanoTime()) / 1_000_000L).coerceAtLeast(0L)

    fun cancel() {
        val callbacks = synchronized(lock) {
            if (cancelled) return
            cancelled = true
            listeners.toList().also { listeners.clear() }
        }
        callbacks.forEach { it() }
    }

    internal fun onCancel(listener: () -> Unit): () -> Unit {
        val callNow = synchronized(lock) {
            if (cancelled) true else { listeners.add(listener); false }
        }
        if (callNow) listener()
        return { synchronized(lock) { listeners.remove(listener) }; Unit }
    }
}
