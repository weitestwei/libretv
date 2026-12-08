package com.libretv.mobile.net

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

class DyxiaDiscoveryTest {
    private val key = hex("6630633962623732396339333961333530623565353630343966643536326663")
    private val iv = hex("64393662323132333338656337373563")

    @Test
    fun `AES route records use confirmed key and IV and strict HTTPS origins`() {
        val token = encrypt("r1,线路一,https://Example.COM:8443,cache.example.com")
        assertEquals(
            "https://example.com:8443",
            DyxiaDiscovery.decodeRouteRecord(token).logic
        )
        assertEquals("https://cache.example.com", DyxiaDiscovery.decodeRouteRecord(token).cache)
        for (value in listOf(
            "r1,name,http://example.com,cache.example.com",
            "r1,name,https://192.168.1.1,cache.example.com",
            "r1,name,https://127.0.0.1,cache.example.com",
            "r1,name,https://example.local,cache.example.com",
            "r1,name,https://example.com/a,cache.example.com",
            "r1,name,https://example.com:0,cache.example.com",
            "bad id,name,example.com,cache.example.com"
        )) {
            assertThrows<IllegalArgumentException> { DyxiaDiscovery.decodeRouteRecord(encrypt(value)) }
        }
    }

    @Test
    fun `TXT quoted chunks and whitespace separated ciphertexts are decoded independently`() {
        val one = encrypt("one,One,one.example.com,one-cache.example.com")
        val two = encrypt("two,Two,two.example.com,two-cache.example.com")
        val independent = DyxiaDiscovery.decodeRecords(listOf(listOf("$one $two")))
        assertEquals(listOf("one", "two"), independent.routes.map { it.id })
        assertEquals(0, independent.rejected)

        val split = one.chunked(one.length / 2)
        val joined = DyxiaDiscovery.decodeRecords(listOf(split))
        assertEquals(listOf("one"), joined.routes.map { it.id })
        assertEquals(0, joined.rejected)

        val quoted = DyxiaDiscovery.parseTxtData("\"$one\" \"$two\"")
        assertEquals(listOf(one, two), quoted)
        assertEquals(listOf(one, two), DyxiaDiscovery.parseTxtData("$one $two"))
    }

    @Test
    fun `DoH JSON keeps only TXT records and enforces quoted TXT syntax`() {
        val token = encrypt("r1,线路一,logic.example.com,cache.example.com")
        val json = JSONObject().apply {
            put("Status", 0)
            put("Answer", JSONArray()
                .put(JSONObject().put("type", 1).put("data", "ignored"))
                .put(JSONObject().put("type", 16).put("data", "\"$token\"")))
        }
        val records = DyxiaDiscovery.parseDohJson(json.toString())
        assertEquals(listOf(listOf(token)), records)
        assertThrows<IllegalArgumentException> {
            DyxiaDiscovery.parseTxtData("\"$token")
        }
    }

    @Test
    fun `explicit discovery queries all three TXT domains and both fixed APK URLs`() {
        val token = encrypt("r1,线路一,logic.example.com,cache.example.com")
        val txtCalls = Collections.synchronizedList(mutableListOf<String>())
        val jsonCalls = Collections.synchronizedList(mutableListOf<String>())
        val transport = object : DyxiaDiscovery.Transport {
            override fun txt(domain: String, timeoutMs: Int): List<List<String>> {
                txtCalls += domain
                return listOf(listOf(token))
            }

            override fun json(url: String, timeoutMs: Int): List<List<String>> {
                jsonCalls += url
                return listOf(listOf(token))
            }
        }
        val result = DyxiaDiscovery.discoverDyxiaRoutes(1_000, transport)
        assertEquals(DyxiaDiscovery.TXT_DOMAINS.toSet(), txtCalls.toSet())
        assertEquals(DyxiaDiscovery.HTTP_BOOTSTRAPS.toSet(), jsonCalls.toSet())
        assertEquals(listOf("r1"), result.routes.map { it.id })
        assertTrue(result.errors.isEmpty())
    }

    @Test
    fun `conflicting route IDs fail and cancelled refresh never commits`() {
        val first = encrypt("same,One,one.example.com,cache.example.com")
        val second = encrypt("same,Two,two.example.com,cache.example.com")
        val conflict = object : DyxiaDiscovery.Transport {
            override fun txt(domain: String, timeoutMs: Int) = listOf(listOf(first))
            override fun json(url: String, timeoutMs: Int) = listOf(listOf(second))
        }
        assertThrows<IllegalArgumentException> { DyxiaDiscovery.discoverDyxiaRoutes(1_000, conflict) }

        val cancelled = AtomicBoolean(true)
        val calls = AtomicBoolean(false)
        val transport = object : DyxiaDiscovery.Transport {
            override fun txt(domain: String, timeoutMs: Int): List<List<String>> {
                calls.set(true)
                return emptyList()
            }
            override fun json(url: String, timeoutMs: Int): List<List<String>> = emptyList()
        }
        assertThrows<java.io.InterruptedIOException> {
            DyxiaDiscovery.discoverDyxiaRoutes(1_000, transport) { cancelled.get() }
        }
        assertFalse(calls.get())
    }

    @Test
    fun `duplicate records are deduplicated before the global route cap`() {
        val token = encrypt("same,Same,logic.example.com,cache.example.com")
        val repeated = List(129) { listOf(token) }
        val decoded = DyxiaDiscovery.decodeRecords(repeated)
        assertEquals(129, decoded.routes.size)
        val transport = object : DyxiaDiscovery.Transport {
            override fun txt(domain: String, timeoutMs: Int) = repeated
            override fun json(url: String, timeoutMs: Int) = emptyList<List<String>>()
        }
        val result = DyxiaDiscovery.discoverDyxiaRoutes(1_000, transport)
        assertEquals(listOf("same"), result.routes.map { it.id })
    }

    @Test
    fun `global deadline returns completed routes and fixed errors for pending jobs`() {
        val fast = encrypt("fast,Fast,fast.example.com,cache.example.com")
        val pending = CountDownLatch(1)
        val transport = object : DyxiaDiscovery.Transport {
            override fun txt(domain: String, timeoutMs: Int): List<List<String>> {
                if (domain == DyxiaDiscovery.TXT_DOMAINS.first()) pending.await()
                return listOf(listOf(fast))
            }
            override fun json(url: String, timeoutMs: Int) = listOf(listOf(fast))
        }
        try {
            val result = DyxiaDiscovery.discoverDyxiaRoutes(100, transport)
            assertEquals(listOf("fast"), result.routes.map { it.id })
            assertTrue(result.errors.any { it.source == DyxiaDiscovery.TXT_DOMAINS.first() && it.error == "引导请求超时" })
        } finally {
            pending.countDown()
        }
    }

    @Test
    fun `piece count is bounded after byte accounting and before decoding`() {
        val pieces = List(DyxiaDiscovery.MAX_RECORDS + 1) { "not-base64" }
        assertThrows<IllegalArgumentException> {
            DyxiaDiscovery.decodeRecords(listOf(pieces))
        }
    }


    @Test
    fun `limits reject oversized TXT record sets`() {
        val records = List(DyxiaDiscovery.MAX_RECORDS + 1) { emptyList<String>() }
        assertThrows<IllegalArgumentException> { DyxiaDiscovery.decodeRecords(records) }
        assertThrows<IllegalArgumentException> {
            DyxiaDiscovery.parseTxtData("x".repeat(DyxiaDiscovery.MAX_TXT_VALUE_LENGTH + 1))
        }
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
        return Base64.getEncoder().encodeToString(cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8)))
    }

    private fun hex(value: String): ByteArray = ByteArray(value.length / 2) { index ->
        value.substring(index * 2, index * 2 + 2).toInt(16).toByte()
    }

    private inline fun <reified T : Throwable> assertThrows(block: () -> Unit) {
        try {
            block()
        } catch (failure: Throwable) {
            assertTrue("Expected ${T::class.java.simpleName}, got ${failure::class.java.name}", failure is T)
            return
        }
        throw AssertionError("Expected ${T::class.java.simpleName}")
    }
}
