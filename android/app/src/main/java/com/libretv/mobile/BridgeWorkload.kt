package com.libretv.mobile

import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Bounded bridge work and removable UI deliveries, independent of Android for JVM tests. */
internal class BridgeWorkload(
    private val postToUi: (Runnable) -> Boolean,
    private val removeFromUi: (Runnable) -> Unit,
    workerCount: Int = 4,
    queueCapacity: Int = 32
) {
    /** Identity, rather than a caller-supplied number, authorizes work for a native page generation. */
    class Session internal constructor(val generation: Long)

    private val gate = Any()
    private val pendingUi = mutableSetOf<UiTask>()
    private val pendingWorkers = mutableSetOf<WorkerTask>()
    private val workerIds = AtomicInteger()
    private val workerSession = ThreadLocal<Session>()
    private var generation = 0L
    private var currentSession: Session? = Session(generation)

    @Volatile
    var isClosed: Boolean = false
        private set

    val session: Session?
        get() = synchronized(gate) { currentSession }

    /** Remains false for a retired operation even if its I/O swallowed the thread interruption. */
    val isCurrentWork: Boolean
        get() = workerSession.get()?.let { isCurrent(it) } ?: false

    private val workers = ThreadPoolExecutor(
        workerCount,
        workerCount,
        30L,
        TimeUnit.SECONDS,
        ArrayBlockingQueue(queueCapacity),
        { task ->
            Thread(task, "bridge-io-${workerIds.incrementAndGet()}").apply { isDaemon = true }
        },
        ThreadPoolExecutor.AbortPolicy()
    ).apply { allowCoreThreadTimeOut(true) }

    fun isCurrent(session: Session): Boolean = synchronized(gate) {
        !isClosed && currentSession === session
    }

    /**
     * Retire the old document without growing the pool. Queued operations never start afterward;
     * running operations are interrupted best effort and cannot deliver into a later document.
     */
    fun advanceSession(): Session? = synchronized(gate) {
        if (isClosed) return null
        currentSession = Session(++generation)
        discardPending()
        currentSession
    }

    /** Overload is delivered on the UI queue; work never falls back to the caller's thread. */
    fun execute(session: Session, onOverload: () -> Unit, work: () -> Unit) {
        synchronized(gate) {
            if (!isCurrent(session)) return
            val task = WorkerTask(session, work)
            pendingWorkers.add(task)
            try {
                workers.execute(task)
            } catch (_: RejectedExecutionException) {
                pendingWorkers.remove(task)
                task.cancel()
                post(session, onOverload)
            }
        }
    }

    fun post(session: Session, action: () -> Unit): Boolean = synchronized(gate) {
        if (!isCurrent(session)) return false
        val task = UiTask(session, action)
        pendingUi.add(task)
        var accepted = false
        try {
            accepted = postToUi(task)
            accepted
        } finally {
            if (!accepted) {
                pendingUi.remove(task)
                task.cancel()
            }
        }
    }

    /** Does not wait for running operations or promise atomic rollback of their side effects. */
    fun close(): Boolean = synchronized(gate) {
        if (isClosed) return false
        isClosed = true
        currentSession = null
        discardPending()
        // discardPending already interrupted each running task and removed every queued task.
        // A second shutdownNow interrupt can disrupt a worker's cancellation cleanup.
        workers.shutdown()
        true
    }

    /** Called under gate; interrupt while runner identity is protected against thread reuse. */
    private fun discardPending() {
        pendingWorkers.toList().forEach { task ->
            task.cancel()
            workers.remove(task)
            if (!task.isRunning) pendingWorkers.remove(task)
        }
        val deliveries = pendingUi.toList()
        pendingUi.clear()
        deliveries.forEach { it.cancel() }
        deliveries.forEach { removeFromUi(it) }
    }

    private inner class WorkerTask(
        private val session: Session,
        private var work: (() -> Unit)?
    ) : Runnable {
        private var runner: Thread? = null
        val isRunning: Boolean get() = runner != null

        override fun run() {
            val action = synchronized(gate) {
                val action = work
                work = null
                if (!isCurrent(session) || action == null) {
                    pendingWorkers.remove(this)
                    null
                } else {
                    runner = Thread.currentThread()
                    action
                }
            } ?: return
            workerSession.set(session)
            try {
                action()
            } finally {
                workerSession.remove()
                synchronized(gate) {
                    runner = null
                    pendingWorkers.remove(this)
                }
            }
        }

        fun cancel() {
            work = null
            runner?.interrupt()
        }
    }

    private inner class UiTask(
        private val session: Session,
        private var action: (() -> Unit)?
    ) : Runnable {
        override fun run() {
            // Serialize the actual delivery with navigation/close, not just its queueing.
            synchronized(gate) {
                pendingUi.remove(this)
                val delivery = action
                action = null
                if (isCurrent(session)) delivery?.invoke()
            }
        }

        fun cancel() {
            action = null
        }
    }
}

internal object BridgeInputLimits {
    const val MAX_METHOD_LENGTH = 128
    const val MAX_CALLBACK_ID_LENGTH = 128
    // UTF-16 characters; permits sizeable subscription imports without retaining unbounded args.
    const val MAX_ARGS_LENGTH = 1024 * 1024

    fun acceptsCallback(callbackId: String?): Boolean =
        callbackId != null && callbackId.length in 1..MAX_CALLBACK_ID_LENGTH && !callbackId.isBlank()

    fun error(method: String?, argsJson: String?): String? = when {
        method == null || method.length !in 1..MAX_METHOD_LENGTH || method.isBlank() -> "原生调用方法无效"
        argsJson == null -> "原生调用参数不能为空"
        argsJson.length > MAX_ARGS_LENGTH -> "原生调用参数过大（最多 $MAX_ARGS_LENGTH 字符）"
        else -> null
    }
}
