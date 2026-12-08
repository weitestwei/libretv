package com.libretv.mobile.update

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.security.MessageDigest

class UpdateFilesTest {
    @Test fun `known SHA256 accepts an exact complete stream and reports native byte progress`() {
        val bytes = "abc".toByteArray()
        val output = ByteArrayOutputStream()
        val progress = mutableListOf<Long>()
        UpdateFiles.copyVerified(ByteArrayInputStream(bytes), output, 3,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", {}, progress::add)
        assertArrayEquals(bytes, output.toByteArray())
        assertEquals(listOf(3L), progress)
    }

    @Test fun `wrong digest and truncated file can never pass verification`() {
        for (bytes in listOf("abd".toByteArray(), "ab".toByteArray())) {
            val failure = assertThrows(IOException::class.java) {
                UpdateFiles.copyVerified(ByteArrayInputStream(bytes), ByteArrayOutputStream(), 3,
                    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", {}, {})
            }
            assertTrue(failure.message!!.contains(if (bytes.size == 3) "SHA-256" else "不完整"))
        }
    }

    @Test fun `oversized unknown length body probes at most one byte beyond the advertised size`() {
        val input = ByteArrayInputStream(ByteArray(1_000_000))
        val output = ByteArrayOutputStream()
        val failure = assertThrows(IOException::class.java) {
            UpdateFiles.copyVerified(input, output, 3, "0".repeat(64), {}, {})
        }
        assertTrue(failure.message!!.contains("超过"))
        assertEquals(1_000_000 - 4, input.available())
        assertEquals(0, output.size())
    }

    @Test fun `cancellation stops before writing the next chunk and bounded copying handles multiple chunks`() {
        val bytes = ByteArray(100_000) { (it % 251).toByte() }
        val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val output = ByteArrayOutputStream()
        var cancelled = false
        assertThrows(InterruptedIOException::class.java) {
            UpdateFiles.copyVerified(ByteArrayInputStream(bytes), output, bytes.size.toLong(), hash,
                { if (cancelled) throw InterruptedIOException("cancelled") },
                { cancelled = true })
        }
        assertEquals(32 * 1024, output.size())
        output.reset()
        val progress = mutableListOf<Long>()
        UpdateFiles.copyVerified(ByteArrayInputStream(bytes), output, bytes.size.toLong(), hash.uppercase(), {}, progress::add)
        assertArrayEquals(bytes, output.toByteArray())
        assertTrue(progress.size > 1)
        assertEquals(100_000L, progress.last())
    }

    @Test fun `signer continuity accepts exact signers and verified descendants but rejects forks and rollback`() {
        assertTrue(UpdateSigners.continuous(setOf("A"), setOf("A"), null, false))
        assertTrue(UpdateSigners.continuous(setOf("B"), setOf("C"), listOf("A", "B", "C"), true))
        assertFalse(UpdateSigners.continuous(setOf("B"), setOf("C"), listOf("A", "C"), true))
        assertFalse(UpdateSigners.continuous(setOf("B"), setOf("A"), listOf("A"), true))
        assertFalse(UpdateSigners.continuous(setOf("A"), setOf("C"), listOf("A", "B", "C"), false))
        assertFalse(UpdateSigners.continuous(setOf("A"), setOf("C"), listOf("A", "C", "A"), true))
        assertFalse(UpdateSigners.continuous(setOf("A"), setOf("C"), null, true))
        assertFalse(UpdateSigners.continuous(emptySet(), setOf("A"), listOf("A"), true))
        assertTrue(UpdateSigners.continuous(setOf("A", "B"), setOf("B", "A"), null, false))
        assertFalse(UpdateSigners.continuous(setOf("A", "B"), setOf("A", "C"), null, false))
        assertFalse(UpdateSigners.continuous(setOf("A", "B"), setOf("A"), listOf("B", "A"), true))
    }
}
