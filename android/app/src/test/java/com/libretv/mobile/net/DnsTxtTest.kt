package com.libretv.mobile.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DnsTxtTest {
    @Test
    fun `TXT query uses the standard recursive IN question and zero ID`() {
        assertEquals(
            "000001000001000000000000076578616d706c6503636f6d0000100001",
            DnsTxt.query("example.com").joinToString("") { "%02x".format(it.toInt() and 255) }
        )
    }

    @Test
    fun `compressed TXT answers preserve character strings`() {
        val message = answer(listOf("abc", "def"))
        assertEquals(listOf(listOf("abc", "def")), DnsTxt.records(message, "example.com"))
    }

    @Test
    fun `only question-bound TXT answers are returned including CNAME targets`() {
        val alias = hex("05616c696173076578616d706c6503636f6d00")
        val question = hex("076578616d706c6503636f6d0000100001")
        val message = hex("000081800001000200000000") + question +
            hex("c00c000500010000003c") + u16(alias.size) + alias +
            alias + hex("001000010000003c000403616263")
        assertEquals(listOf(listOf("abc")), DnsTxt.records(message, "example.com"))
        val unrelated = hex("000081800001000100000000") + question +
            alias + hex("001000010000003c000403616263")
        assertTrue(DnsTxt.records(unrelated, "example.com").isEmpty())
    }

    @Test
    fun `truncated flags question substitution and compression loops are rejected`() {
        val good = answer(listOf("abc"))
        val badFlags = good.copyOf().apply { this[2] = 0x83.toByte() }
        val badId = good.copyOf().apply { this[1] = 1 }
        // The first answer starts at byte 29. A pointer back to itself must not loop.
        val loop = good.copyOf().apply { this[30] = 29 }
        for (message in listOf(good.copyOf(good.size - 1), badFlags, badId, loop, good + byteArrayOf(0))) {
            assertRejected { DnsTxt.records(message, "example.com") }
        }
        assertRejected { DnsTxt.records(good, "other.example.com") }
        val shortChunk = good.copyOf().apply { this[this.size - 4] = 20 }
        assertRejected { DnsTxt.records(shortChunk, "example.com") }
    }

    companion object {
        fun answer(chunks: List<String>, domain: String = "example.com"): ByteArray {
            val name = domain.split('.').fold(byteArrayOf()) { bytes, label ->
                bytes + byteArrayOf(label.length.toByte()) + label.toByteArray(Charsets.US_ASCII)
            } + byteArrayOf(0)
            val data = chunks.fold(byteArrayOf()) { bytes, chunk ->
                val text = chunk.toByteArray(Charsets.UTF_8)
                require(text.size <= 255)
                bytes + byteArrayOf(text.size.toByte()) + text
            }
            return hex("000081800001000100000000") + name + hex("00100001c00c001000010000003c") + u16(data.size) + data
        }

        private fun hex(value: String): ByteArray = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        private fun u16(value: Int): ByteArray = byteArrayOf((value ushr 8).toByte(), value.toByte())

        private fun assertRejected(block: () -> Unit) {
            try { block() } catch (_: IllegalArgumentException) { return }
            throw AssertionError("Invalid DNS response was accepted")
        }
    }
}
