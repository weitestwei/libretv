package com.libretv.mobile.net

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLHandshakeException

class DyxiaDohTransportTest {
    private val domain = DyxiaDiscovery.TXT_DOMAINS.first()
    private val token = "Vc08wSdeoZtMg1wZkohJ+uCAzPjb7za1SUsjKgU7TGe5Iiu/jSfQfOFi6mHlLTNfh5zglCmp6EjNygTPmKmF4Q=="

    @Test
    fun `valid AliDNS TXT discovery succeeds without reaching Google`() {
        val transport = DyxiaDiscovery.DohTransport(
            binaryLookup = { url, timeout ->
                assertTrue(url.startsWith("https://dns.alidns.com/dns-query?dns="))
                assertTrue(url.substringAfter("?dns=").matches(Regex("[A-Za-z0-9_-]+")))
                assertTrue(timeout in 1..500)
                DnsTxtTest.answer(listOf(token), domain)
            },
            jsonLookup = { _, _ -> throw AssertionError("Google must not be required") }
        )
        assertEquals(listOf("fixture-1"), DyxiaDiscovery.decodeRecords(transport.txt(domain, 1_000)).routes.map { it.id })
    }

    @Test
    fun `primary timeout certificate failure or empty answers allow Google fallback`() {
        for (failure in listOf(SocketTimeoutException(), SSLHandshakeException("private certificate details"), null)) {
            var fallbackCalled = false
            val transport = DyxiaDiscovery.DohTransport(
                binaryLookup = { _, _ ->
                    if (failure != null) throw failure
                    DnsTxtTest.answer(listOf("unusable-metadata"), domain)
                },
                jsonLookup = { url, timeout ->
                    assertEquals("https://dns.google/resolve?name=$domain&type=TXT", url)
                    assertTrue(timeout in 1..1_000)
                    fallbackCalled = true
                    response(token)
                }
            )
            assertEquals(listOf(listOf(token)), transport.txt(domain, 1_000))
            assertTrue(fallbackCalled)
        }
    }

    @Test
    fun `failed resolvers expose bounded error categories without remote details`() {
        val transport = DyxiaDiscovery.DohTransport(
            binaryLookup = { _, _ -> throw SSLHandshakeException("private certificate details") },
            jsonLookup = { url, _ ->
                if (url.startsWith("https://dns.google/")) throw UnknownHostException("secret DNS address")
                throw NetworkPolicyException("private policy context")
            }
        )
        val result = DyxiaDiscovery.discoverDyxiaRoutes(1_000, transport)
        assertTrue(result.routes.isEmpty())
        assertEquals(5, result.errors.size)
        assertTrue(result.errors.first().error.contains("AliDNS：引导 HTTPS 证书或握手失败"))
        assertTrue(result.errors.first().error.contains("Google DNS：引导域名解析失败"))
        assertEquals("引导地址被网络策略拒绝", result.errors.last().error)
        assertFalse(result.errors.toString().contains("private"))
        assertFalse(result.errors.toString().contains("secret"))
    }

    @Test
    fun `non-bootstrap domains never trigger a resolver request`() {
        val transport = DyxiaDiscovery.DohTransport(
            binaryLookup = { _, _ -> throw AssertionError("Unexpected network call") },
            jsonLookup = { _, _ -> throw AssertionError("Unexpected network call") }
        )
        try {
            transport.txt("127.0.0.1", 1_000)
            throw AssertionError("Arbitrary domain was accepted")
        } catch (_: IllegalArgumentException) { }
    }

    @Test
    fun `cancelled lookup does not start its fallback`() {
        val transport = DyxiaDiscovery.DohTransport(
            binaryLookup = { _, _ ->
                Thread.currentThread().interrupt()
                throw java.io.InterruptedIOException()
            },
            jsonLookup = { _, _ -> throw AssertionError("Cancelled lookup tried fallback") }
        )
        try {
            try {
                transport.txt(domain, 1_000)
                throw AssertionError("Cancelled lookup succeeded")
            } catch (_: java.io.InterruptedIOException) { }
        } finally {
            Thread.interrupted()
        }
    }

    private fun response(value: String): String = JSONObject()
        .put("Status", 0)
        .put("Answer", JSONArray().put(JSONObject().put("type", 16).put("data", "\"$value\"")))
        .toString()
}
