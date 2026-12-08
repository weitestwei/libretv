package com.libretv.mobile

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.util.concurrent.CancellationException

/** Pending-row ownership tests using only in-memory streams and provider callbacks. */
class MediaStoreDownloadTest {
    @Test fun `successful export closes streams before publishing and keeps row`() {
        val export = Export()
        export.run()
        assertArrayEquals(export.bytes, export.output.toByteArray())
        assertTrue(export.inputClosed)
        assertTrue(export.outputClosed)
        assertEquals(listOf("insert", "openOutput", "openInput", "publish"), export.events)
        assertEquals(0, export.deletes)
    }

    @Test fun `null insert never opens streams or attempts deletion`() {
        val export = Export().apply { insertRow = null }
        assertThrows(IOException::class.java) { export.run() }
        assertEquals(listOf("insert"), export.events)
        assertEquals(0, export.deletes)
    }

    @Test fun `null output deletes inserted pending row without publishing`() {
        val export = Export().apply { nullOutput = true }
        assertThrows(IOException::class.java) { export.run() }
        assertEquals(listOf("insert", "openOutput", "delete"), export.events)
        assertEquals(1, export.deletes)
    }

    @Test fun `open output failure deletes the pending row and preserves failure`() {
        val original = IOException("open failed")
        val export = Export().apply { openOutputFailure = original }
        assertSame(original, assertThrows(IOException::class.java) { export.run() })
        assertEquals(1, export.deletes)
        assertFalse(export.events.contains("publish"))
    }

    @Test fun `open input failure closes output and deletes pending row`() {
        val export = Export().apply { openInputFailure = IOException("input missing") }
        assertThrows(IOException::class.java) { export.run() }
        assertTrue(export.outputClosed)
        assertEquals(1, export.deletes)
        assertFalse(export.events.contains("publish"))
    }

    @Test fun `read write and close failures close streams and delete pending row`() {
        for (phase in listOf("read", "write", "inputClose", "outputClose")) {
            val export = Export().apply { failAt = phase }
            assertThrows(IOException::class.java) { export.run() }
            assertTrue("$phase input", export.inputClosed)
            assertTrue("$phase output", export.outputClosed)
            assertEquals("$phase cleanup", 1, export.deletes)
            assertFalse("$phase publish", export.events.contains("publish"))
        }
    }

    @Test fun `failed or missing publish update deletes row after closing streams`() {
        for (updated in listOf(0, 2)) {
            val export = Export().apply { publishCount = updated }
            assertThrows(IOException::class.java) { export.run() }
            assertEquals(listOf("insert", "openOutput", "openInput", "publish", "delete"), export.events)
            assertEquals(1, export.deletes)
        }
        val original = IOException("provider update failed")
        val export = Export().apply { publishFailure = original }
        assertSame(original, assertThrows(IOException::class.java) { export.run() })
        assertEquals(1, export.deletes)
    }

    @Test fun `cancellation before insert creates no row`() {
        val export = Export().apply { active = false }
        assertThrows(InterruptedIOException::class.java) { export.run() }
        assertTrue(export.events.isEmpty())
    }

    @Test fun `cancellation at each provider or copy boundary cleans up inserted row`() {
        for (phase in listOf("insert", "openOutput", "openInput", "read", "write", "inputClose", "outputClose", "publish")) {
            val export = Export().apply { cancelAt = phase }
            assertThrows("$phase cancellation", InterruptedIOException::class.java) { export.run() }
            assertEquals("$phase cleanup", 1, export.deletes)
            assertEquals("delete", export.events.last())
            if (phase != "insert") assertTrue("$phase output", export.outputClosed)
            if (phase !in listOf("insert", "openOutput")) assertTrue("$phase input", export.inputClosed)
            if (phase != "publish") assertFalse("$phase publish", export.events.contains("publish"))
        }
    }

    @Test fun `cancellation exception and fatal copy failure still delete pending row`() {
        for (original in listOf(CancellationException("cancelled"), AssertionError("failed"))) {
            val export = Export().apply { openInputFailure = original }
            val actual = assertThrows(Throwable::class.java) { export.run() }
            assertSame(original, actual)
            assertTrue(export.outputClosed)
            assertEquals(1, export.deletes)
        }
    }

    @Test fun `cleanup failure is suppressed and interrupt is cleared only during deletion`() {
        val original = IOException("open failed")
        val cleanup = IOException("delete failed")
        val export = Export().apply {
            openOutputFailure = original
            deleteFailure = cleanup
        }
        try {
            Thread.currentThread().interrupt()
            assertSame(original, assertThrows(IOException::class.java) { export.run() })
            assertFalse(export.interruptedDuringDelete)
            assertTrue(Thread.currentThread().isInterrupted)
            assertArrayEquals(arrayOf(cleanup), original.suppressed)
            assertEquals(1, export.deletes)
        } finally {
            Thread.interrupted()
        }
    }

    private class Export {
        val bytes = ByteArray(20_000) { (it % 251).toByte() }
        val events = mutableListOf<String>()
        var insertRow: String? = "content://downloads/1"
        var nullOutput = false
        var openOutputFailure: Throwable? = null
        var openInputFailure: Throwable? = null
        var publishFailure: Throwable? = null
        var deleteFailure: Throwable? = null
        var failAt: String? = null
        var cancelAt: String? = null
        var active = true
        var publishCount = 1
        var deletes = 0
        var inputClosed = false
        var outputClosed = false
        var interruptedDuringDelete = false

        val output = object : ByteArrayOutputStream() {
            override fun write(buffer: ByteArray, offset: Int, length: Int) {
                phase("write")
                super.write(buffer, offset, length)
            }

            override fun close() {
                outputClosed = true
                phase("outputClose")
                super.close()
            }
        }

        fun run() = exportPendingDownload(
            insert = {
                events.add("insert")
                phase("insert")
                insertRow
            },
            openOutput = { row ->
                assertEquals(insertRow, row)
                events.add("openOutput")
                phase("openOutput")
                openOutputFailure?.let { throw it }
                if (nullOutput) null else output
            },
            openInput = {
                events.add("openInput")
                phase("openInput")
                openInputFailure?.let { throw it }
                input()
            },
            publish = { row ->
                assertEquals(insertRow, row)
                assertTrue("input must close before publish", inputClosed)
                assertTrue("output must close before publish", outputClosed)
                events.add("publish")
                phase("publish")
                publishFailure?.let { throw it }
                publishCount
            },
            delete = { row ->
                assertEquals(insertRow, row)
                events.add("delete")
                deletes++
                interruptedDuringDelete = Thread.currentThread().isInterrupted
                deleteFailure?.let { throw it }
                Unit
            },
            checkActive = { if (!active) throw InterruptedIOException("cancelled") }
        )

        private fun input(): InputStream = object : ByteArrayInputStream(bytes) {
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                phase("read")
                return super.read(buffer, offset, length)
            }

            override fun close() {
                inputClosed = true
                phase("inputClose")
                super.close()
            }
        }

        private fun phase(name: String) {
            if (cancelAt == name) active = false
            if (failAt == name) throw IOException("$name failed")
        }
    }
}
