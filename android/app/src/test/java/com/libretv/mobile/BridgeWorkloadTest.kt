package com.libretv.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class BridgeWorkloadTest {
    private class UiQueue {
        val tasks = LinkedBlockingQueue<Runnable>()
        val removed = mutableListOf<Runnable>()

        fun create(workerCount: Int = 1, queueCapacity: Int = 1) = BridgeWorkload(
            postToUi = { tasks.add(it) },
            removeFromUi = { removed.add(it); tasks.remove(it); Unit },
            workerCount = workerCount,
            queueCapacity = queueCapacity
        )

        fun next(): Runnable = tasks.poll(2, TimeUnit.SECONDS)
            ?: throw AssertionError("UI delivery was not posted")
    }

    @Test
    fun `full worker and queue reject with one asynchronous overload callback`() {
        val ui = UiQueue()
        val workload = ui.create()
        val session = workload.session!!
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val queuedRan = CountDownLatch(1)
        val overloadCalled = AtomicBoolean()
        val rejectedRan = AtomicBoolean()
        val caller = Thread.currentThread()
        val worker = AtomicReference<Thread>()
        try {
            workload.execute(session, onOverload = { throw AssertionError("first task rejected") }) {
                worker.set(Thread.currentThread())
                started.countDown()
                release.await(2, TimeUnit.SECONDS)
            }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            workload.execute(session, onOverload = { throw AssertionError("queued task rejected") }) {
                queuedRan.countDown()
            }
            workload.execute(session, onOverload = { overloadCalled.set(true) }) { rejectedRan.set(true) }

            assertFalse(overloadCalled.get())
            assertFalse(rejectedRan.get())
            ui.next().run()
            assertTrue(overloadCalled.get())
            assertTrue(ui.tasks.isEmpty())
            assertFalse(caller === worker.get())

            release.countDown()
            assertTrue(queuedRan.await(2, TimeUnit.SECONDS))
            assertFalse(rejectedRan.get())
        } finally {
            release.countDown()
            workload.close()
        }
    }

    @Test
    fun `close discards queued work interrupts worker and suppresses its late delivery`() {
        val ui = UiQueue()
        val workload = ui.create()
        val session = workload.session!!
        val started = CountDownLatch(1)
        val interrupted = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        val queuedRan = AtomicBoolean()
        val callbackRan = AtomicBoolean()
        try {
            workload.execute(session, onOverload = { throw AssertionError("first task rejected") }) {
                started.countDown()
                try {
                    release.await(2, TimeUnit.SECONDS)
                } catch (_: InterruptedException) {
                    interrupted.countDown()
                    // Simulates an operation which cannot stop until its own I/O returns.
                    release.await(2, TimeUnit.SECONDS)
                }
                workload.post(session) { callbackRan.set(true) }
                finished.countDown()
            }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            workload.execute(session, onOverload = { throw AssertionError("queued task rejected") }) {
                queuedRan.set(true)
            }

            assertTrue(workload.close())
            assertFalse(workload.close())
            assertTrue(interrupted.await(2, TimeUnit.SECONDS))
            workload.execute(session, onOverload = { callbackRan.set(true) }) { queuedRan.set(true) }
            assertFalse(workload.post(session) { callbackRan.set(true) })
            release.countDown()
            assertTrue(finished.await(2, TimeUnit.SECONDS))
            assertFalse(queuedRan.get())
            assertFalse(callbackRan.get())
            assertTrue(ui.tasks.isEmpty())
        } finally {
            release.countDown()
            workload.close()
        }
    }

    @Test
    fun `close removes UI deliveries and dequeued callbacks cannot run afterward`() {
        val ui = UiQueue()
        val workload = ui.create()
        val session = workload.session!!
        val callbackRan = AtomicBoolean()
        assertTrue(workload.post(session) { callbackRan.set(true) })
        assertTrue(workload.post(session) { callbackRan.set(true) })
        val alreadyDequeued = ui.next()

        workload.close()

        assertEquals(2, ui.removed.size)
        assertTrue(ui.tasks.isEmpty())
        alreadyDequeued.run()
        ui.removed.forEach { it.run() }
        assertFalse(callbackRan.get())
    }

    @Test
    fun `failed UI post releases its action and is not retained for close`() {
        var rejected: Runnable? = null
        val removed = AtomicBoolean()
        val callbackRan = AtomicBoolean()
        val workload = BridgeWorkload(
            postToUi = { rejected = it; false },
            removeFromUi = { removed.set(true) }
        )
        val session = workload.session!!
        assertFalse(workload.post(session) { callbackRan.set(true) })
        rejected!!.run()
        workload.close()
        assertFalse(removed.get())
        assertFalse(callbackRan.get())
    }

    @Test
    fun `completed UI delivery runs only once and leaves nothing pending on close`() {
        val ui = UiQueue()
        val workload = ui.create()
        val session = workload.session!!
        var deliveries = 0
        assertTrue(workload.post(session) { deliveries++ })
        val callback = ui.next()
        callback.run()
        callback.run()
        workload.close()
        assertEquals(1, deliveries)
        assertTrue(ui.removed.isEmpty())
    }

    @Test
    fun `navigation drops queued mutations and interrupts running work without recycling its session`() {
        val ui = UiQueue()
        val workload = ui.create()
        val old = workload.session!!
        val started = CountDownLatch(1)
        val interrupted = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        val freshRan = CountDownLatch(1)
        val queuedMutation = AtomicBoolean()
        val lateCallback = AtomicBoolean()
        val lateSideEffect = AtomicBoolean()
        val stalePostAccepted = AtomicBoolean(true)
        val staleStillCurrent = AtomicBoolean(true)
        try {
            workload.execute(old, onOverload = { throw AssertionError("first task rejected") }) {
                assertTrue(workload.isCurrentWork)
                started.countDown()
                try {
                    release.await(2, TimeUnit.SECONDS)
                } catch (_: InterruptedException) {
                    interrupted.countDown()
                    // Deliberately non-cooperative running I/O: no atomic rollback is promised.
                    release.await(2, TimeUnit.SECONDS)
                }
                staleStillCurrent.set(workload.isCurrentWork)
                lateSideEffect.set(true)
                stalePostAccepted.set(workload.post(old) { lateCallback.set(true) })
                finished.countDown()
            }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            workload.execute(old, onOverload = { throw AssertionError("queued mutation rejected") }) {
                queuedMutation.set(true)
            }
            val fresh = workload.advanceSession()!!
            assertTrue(fresh.generation > old.generation)
            assertTrue(interrupted.await(2, TimeUnit.SECONDS))
            assertFalse(workload.isCurrent(old))
            assertTrue(workload.isCurrent(fresh))
            workload.execute(old, onOverload = { lateCallback.set(true) }) { queuedMutation.set(true) }
            workload.execute(fresh, onOverload = { throw AssertionError("new queue was not cleared") }) {
                if (workload.isCurrentWork && !Thread.currentThread().isInterrupted) freshRan.countDown()
            }
            release.countDown()
            assertTrue(finished.await(2, TimeUnit.SECONDS))
            assertTrue(freshRan.await(2, TimeUnit.SECONDS))
            assertTrue(lateSideEffect.get())
            assertFalse(staleStillCurrent.get())
            assertFalse(stalePostAccepted.get())
            assertFalse(queuedMutation.get())
            assertFalse(lateCallback.get())
            assertTrue(ui.tasks.isEmpty())
        } finally {
            release.countDown()
            workload.close()
        }
    }

    @Test
    fun `navigation removes ordinary and overload UI callbacks even if already dequeued`() {
        val ui = UiQueue()
        val workload = ui.create()
        val old = workload.session!!
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val oldRan = AtomicBoolean()
        var freshDeliveries = 0
        try {
            workload.execute(old, onOverload = { throw AssertionError("first task rejected") }) {
                started.countDown()
                try { release.await(2, TimeUnit.SECONDS) } catch (_: InterruptedException) { }
            }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            workload.execute(old, onOverload = { throw AssertionError("queued task rejected") }) { oldRan.set(true) }
            workload.execute(old, onOverload = { oldRan.set(true) }) { oldRan.set(true) }
            assertTrue(workload.post(old) { oldRan.set(true) })
            val alreadyDequeued = ui.next()

            val fresh = workload.advanceSession()!!
            assertEquals(2, ui.removed.size)
            assertTrue(ui.tasks.isEmpty())
            alreadyDequeued.run()
            ui.removed.forEach { it.run() }
            assertFalse(workload.post(old) { oldRan.set(true) })
            assertTrue(workload.post(fresh) { freshDeliveries++ })
            ui.next().run()
            assertEquals(1, freshDeliveries)
            assertFalse(oldRan.get())
        } finally {
            release.countDown()
            workload.close()
        }
    }

    @Test
    fun `close permanently prevents new generations and foreign sessions cannot authorize work`() {
        val ui = UiQueue()
        val first = ui.create()
        val second = ui.create()
        val ran = AtomicBoolean()
        try {
            val foreign = second.session!!
            first.execute(foreign, onOverload = { ran.set(true) }) { ran.set(true) }
            assertFalse(first.post(foreign) { ran.set(true) })
            assertTrue(first.close())
            assertNull(first.session)
            assertNull(first.advanceSession())
            assertFalse(first.isCurrentWork)
            assertFalse(ran.get())
        } finally {
            first.close()
            second.close()
        }
    }

    @Test
    fun `boundary accepts quoted callback IDs and rejects missing or oversized inputs`() {
        assertTrue(BridgeInputLimits.acceptsCallback("cb_1_123"))
        assertTrue(BridgeInputLimits.acceptsCallback("cb_'\"\\\n"))
        assertTrue(BridgeInputLimits.acceptsCallback("x".repeat(BridgeInputLimits.MAX_CALLBACK_ID_LENGTH)))
        assertFalse(BridgeInputLimits.acceptsCallback(null))
        assertFalse(BridgeInputLimits.acceptsCallback(""))
        assertFalse(BridgeInputLimits.acceptsCallback(" "))
        assertFalse(BridgeInputLimits.acceptsCallback("x".repeat(BridgeInputLimits.MAX_CALLBACK_ID_LENGTH + 1)))
        assertNull(BridgeInputLimits.error("system.version", ""))
        assertNull(BridgeInputLimits.error("subscription.import", "x".repeat(BridgeInputLimits.MAX_ARGS_LENGTH)))
        assertNotNull(BridgeInputLimits.error(null, "{}"))
        assertNotNull(BridgeInputLimits.error(" ", "{}"))
        assertNotNull(BridgeInputLimits.error("x".repeat(BridgeInputLimits.MAX_METHOD_LENGTH + 1), "{}"))
        assertNotNull(BridgeInputLimits.error("system.version", null))
        assertNotNull(BridgeInputLimits.error("subscription.import", "x".repeat(BridgeInputLimits.MAX_ARGS_LENGTH + 1)))
    }
}
