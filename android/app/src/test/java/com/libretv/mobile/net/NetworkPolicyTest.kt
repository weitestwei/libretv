package com.libretv.mobile.net

import okhttp3.Cache
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dns
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import javax.net.SocketFactory

/** Real policy and OkHttp transport, with only DNS and socket I/O replaced. Never opens a socket. */
class NetworkPolicyTest {
    private val clients = mutableListOf<OkHttpClient>()
    private val caches = mutableListOf<Cache>()

    @After fun closeResources() {
        clients.forEach { it.dispatcher.executorService.shutdownNow(); it.connectionPool.evictAll() }
        caches.forEach { it.close(); it.directory.deleteRecursively() }
        Thread.interrupted()
    }

    @Test fun `address matrix permits only public destinations or explicitly scoped RFC1918 and ULA`() {
        val public = listOf("8.8.8.8", "1.1.1.1", "93.184.216.34", "2001:4860:4860::8888", "2606:4700::1111")
        val local = listOf("10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.2", "fc00::1", "fd12:3456::2")
        val denied = listOf("0.0.0.0", "0.4.3.2", "127.0.0.1", "127.255.255.255", "100.64.0.1",
            "100.127.255.254", "169.254.1.1", "192.0.0.9", "192.0.2.1", "192.88.99.1", "198.18.0.1",
            "198.19.255.1", "198.51.100.2", "203.0.113.2", "224.0.0.1", "239.1.2.3", "240.0.0.1", "255.255.255.255",
            "::", "::1", "fe80::1", "ff02::1", "64:ff9b::808:808", "2001::1", "2001:100::1", "2001:db8::1", "2002:808:808::1", "3fff::1")
        for (value in public) {
            assertTrue(value, NetworkPolicy.isPublicAddress(ip(value)))
            NetworkPolicy.validateAddresses(listOf(ip(value)), false)
        }
        for (value in local) {
            assertFalse(value, NetworkPolicy.isPublicAddress(ip(value)))
            assertTrue(value, NetworkPolicy.isLocalAddress(ip(value)))
            assertThrows(value, NetworkPolicyException::class.java) { NetworkPolicy.validateAddresses(listOf(ip(value)), false) }
            NetworkPolicy.validateAddresses(listOf(ip(value)), true)
        }
        for (value in denied) for (grant in listOf(false, true)) {
            assertThrows("$value grant=$grant", NetworkPolicyException::class.java) {
                NetworkPolicy.validateAddresses(listOf(ip(value)), grant)
            }
        }
        val mapped = Inet6Address.getByAddress(null, ByteArray(10) + byteArrayOf(-1, -1, 8, 8, 8, 8), -1)
        assertThrows(NetworkPolicyException::class.java) { NetworkPolicy.validateAddresses(listOf(mapped), true) }
    }

    @Test fun `URL parser caps raw and normalized length and rejects malformed credentials schemes and mapped IPv6`() {
        assertEquals("https://example.test", NetworkPolicy.originOf("HTTPS://EXAMPLE.test:443/path?q=1"))
        assertEquals("http://[fd00::1]:8080", NetworkPolicy.originOf("http://[fd00::1]:8080/x"))
        for (url in listOf("", "file:///etc/passwd", "ftp://example.test/a", "//example.test/a", "http:/example.test", "http:///example.test", "https:////example.test",
            "http://user:pass@example.test", "http://@example.test/", "http://example.test/\r\nHost:x", " http://example.test",
            "http://example.test/a b", "http://example.test\\@192.168.1.1/", "http://[fe80::1%25eth0]/",
            "http://[::ffff:8.8.8.8]/", "http://[::ffff:808:808]/", "http://127.1/", "http://2130706433/",
            "http://example.test/" + "x".repeat(NetworkPolicy.MAX_URL_LENGTH))) {
            assertNull(url.take(80), NetworkPolicy.originOf(url))
            assertThrows(NetworkPolicyException::class.java) { NetworkPolicy.checkedUrl(url) }
        }
        val prefix = "http://example.test/"
        NetworkPolicy.checkedUrl(prefix + "x".repeat(NetworkPolicy.MAX_URL_LENGTH - prefix.length))
    }

    @Test fun `every DNS answer is validated before transport including mixed and empty answers`() {
        for (answers in listOf(emptyList(), listOf(ip(PUBLIC), ip(LAN)), listOf(ip(PUBLIC), ip("::1")),
            listOf(ip(LAN), ip("169.254.1.1")))) {
            val sockets = FakeSockets()
            val client = client(sockets, dns { answers })
            for (origin in listOf<String?>(null, ORIGIN)) {
                if (origin != null && answers == listOf(ip(PUBLIC), ip(LAN))) continue
                assertThrows(NetworkPolicyException::class.java) {
                    NetworkPolicy.callFactory(client, origin).newCall(request("$ORIGIN/list")).execute()
                }
            }
            assertEquals(0, sockets.created.get())
        }
        val sockets = FakeSockets()
        val client = client(sockets, dns { listOf(ip(PUBLIC), ip(LAN)) })
        NetworkPolicy.callFactory(client, ORIGIN).newCall(request("$ORIGIN/list")).execute().use { assertEquals("ok", it.body!!.string()) }
        assertEquals(1, sockets.created.get())
    }

    @Test fun `DNS is resolved once per hop and the exact checked address is used with original Host`() {
        val lookups = AtomicInteger()
        val sockets = FakeSockets()
        val client = client(sockets, dns {
            if (lookups.incrementAndGet() == 1) listOf(ip(PUBLIC)) else listOf(ip(LAN))
        })
        NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a").newBuilder().header("Host", "evil.test").build())
            .execute().use { assertEquals("ok", it.body!!.string()) }
        assertEquals(1, lookups.get())
        assertEquals(PUBLIC, sockets.endpoints.single().address.hostAddress)
        assertTrue(sockets.requests.single().contains("Host: source.test\r\n"))
    }

    @Test fun `exact scheme host and port govern LAN authorization and private literals skip DNS`() {
        val sockets = FakeSockets()
        val dnsCalls = AtomicInteger()
        val client = client(sockets, dns { dnsCalls.incrementAndGet(); listOf(ip(LAN)) })
        val factory = NetworkPolicy.callFactory(client, "$ORIGIN:8080")
        for (url in listOf("$ORIGIN/list", "http://other.test:8080/list", "https://source.test:8080/list")) {
            assertThrows(NetworkPolicyException::class.java) { factory.newCall(request(url)).execute() }
        }
        factory.newCall(request("$ORIGIN:8080/list")).execute().close()
        val before = dnsCalls.get()
        NetworkPolicy.callFactory(client, "http://$LAN").newCall(request("http://$LAN/list")).execute().close()
        assertEquals(before, dnsCalls.get())
        assertThrows(NetworkPolicyException::class.java) {
            NetworkPolicy.callFactory(client, "http://127.0.0.1").newCall(request("http://127.0.0.1/list")).execute()
        }
    }

    @Test fun `same origin redirect retains grant and cross origin strips sensitive headers and provenance`() {
        val sockets = FakeSockets { text ->
            when {
                text.startsWith("GET /first ") -> reply(302, "/next")
                text.startsWith("GET /next ") -> reply(302, "http://public.test/end")
                else -> reply()
            }
        }
        val client = client(sockets, dns { listOf(ip(if (it == "source.test") LAN else PUBLIC)) })
        val sent = request("$ORIGIN/first").newBuilder()
            .header("Authorization", "Bearer secret").header("Cookie", "token=secret")
            .header("Proxy-Authorization", "secret").header("X-Keep", "yes").build()
        NetworkPolicy.callFactory(client, ORIGIN).newCall(sent).execute().use {
            assertNull(NetworkPolicy.responseLocalNetworkOrigin(it))
            assertEquals("http://public.test/end", it.request.url.toString())
            assertEquals("ok", it.body!!.string())
            assertNotNull(it.priorResponse)
        }
        assertTrue(sockets.requests[1].contains("Authorization: Bearer secret"))
        val last = sockets.requests.last()
        for (header in listOf("Authorization:", "Cookie:", "Proxy-Authorization:")) assertFalse(last, last.contains(header))
        assertTrue(last.contains("X-Keep: yes"))
    }

    @Test fun `same origin redirects do not notify an origin change`() {
        val changes = AtomicInteger()
        val sockets = FakeSockets { text -> when {
            text.startsWith("GET /first ") -> reply(302, "/next")
            text.startsWith("GET /next ") -> reply(302, "$ORIGIN:80/final")
            else -> reply()
        } }
        val client = client(sockets, dns { listOf(ip(LAN)) })
        val grant = NetworkPolicy.LocalNetworkGrant(ORIGIN)
        NetworkPolicy.callFactory(client, grant, onOriginChange = { _, _ -> changes.incrementAndGet() })
            .newCall(request("$ORIGIN/first")).execute().use {
                assertEquals(ORIGIN, NetworkPolicy.responseLocalNetworkOrigin(it))
                assertEquals("ok", it.body!!.string())
            }
        assertEquals(3, sockets.requests.size)
        assertEquals(0, changes.get())
        assertFalse(grant.isRevoked)
    }

    @Test fun `origin callback precedes rejected private and unknown host hops without revoking source`() {
        for (unknownHost in listOf(false, true)) {
            val events = Collections.synchronizedList(mutableListOf<String>())
            val dnsFailure = UnknownHostException("offline second hop")
            val sockets = FakeSockets { text ->
                if (text.startsWith("GET /start ")) reply(302, "http://other.test/private") else reply()
            }
            val client = client(sockets, dns { hostname ->
                events.add("dns:$hostname")
                if (hostname != "source.test" && unknownHost) throw dnsFailure
                listOf(ip(LAN))
            })
            val grant = NetworkPolicy.LocalNetworkGrant(ORIGIN)
            val factory = NetworkPolicy.callFactory(client, grant, onOriginChange = { from, to ->
                assertEquals(ORIGIN, from)
                assertEquals("http://other.test", to)
                assertEquals(1, sockets.requests.size)
                assertEquals(1, sockets.created.get())
                events.add("origin:$from->$to")
            })
            val failure = assertThrows(IOException::class.java) {
                factory.newCall(request("$ORIGIN/start")).execute()
            }
            if (unknownHost) assertSame(dnsFailure, failure) else assertTrue(failure is NetworkPolicyException)
            assertEquals(listOf("dns:source.test", "origin:$ORIGIN->http://other.test", "dns:other.test"), events)
            assertEquals(1, sockets.created.get())
            assertFalse(grant.isRevoked)
            factory.newCall(request("$ORIGIN/still-local")).execute().use {
                assertEquals(ORIGIN, NetworkPolicy.responseLocalNetworkOrigin(it))
                assertEquals("ok", it.body!!.string())
            }
            assertFalse(grant.isRevoked)
            assertEquals(2, sockets.requests.size)
        }
    }

    @Test fun `known cross origin notifies before redirect credentials are rejected`() {
        val events = Collections.synchronizedList(mutableListOf<String>())
        val sockets = FakeSockets { reply(302, "http://user:secret@other.test/private") }
        val client = client(sockets, dns { hostname -> events.add("dns:$hostname"); listOf(ip(LAN)) })
        val factory = NetworkPolicy.callFactory(client, ORIGIN, onOriginChange = { from, to ->
            events.add("origin:$from->$to")
        })
        assertThrows(NetworkPolicyException::class.java) { factory.newCall(request("$ORIGIN/start")).execute() }
        assertEquals(listOf("dns:source.test", "origin:$ORIGIN->http://other.test"), events)
        assertEquals(1, sockets.created.get())
    }

    @Test fun `bounded factory copies retain the callback before public redirect DNS`() {
        val changes = AtomicInteger()
        val sockets = FakeSockets { text ->
            if (text.startsWith("GET /start ")) reply(302, "http://public.test/final") else reply()
        }
        val client = client(sockets, dns { hostname ->
            if (hostname == "source.test") listOf(ip(LAN)) else {
                assertEquals(1, changes.get())
                listOf(ip(PUBLIC))
            }
        })
        val factory = NetworkPolicy.callFactory(client, ORIGIN, onOriginChange = { from, to ->
            assertEquals(ORIGIN, from)
            assertEquals("http://public.test", to)
            assertEquals(1, sockets.requests.size)
            changes.incrementAndGet()
        })
        val result = Http.getTextWithOrigin(factory, "$ORIGIN/start")
        assertEquals("ok", result.text)
        assertNull(result.localNetworkOrigin)
        assertEquals(1, changes.get())
        assertEquals(2, sockets.requests.size)
    }

    @Test fun `media session downgrades before rejected private or unknown host second hop`() {
        for (unknownHost in listOf(false, true)) {
            val sessionRef = AtomicReference<MediaHttp.Session>()
            val sockets = FakeSockets { reply(302, "http://other.test/private") }
            val client = client(sockets, dns { hostname ->
                if (hostname != "source.test") {
                    assertNull(sessionRef.get().localNetworkOrigin)
                    assertEquals(1L, sessionRef.get().authorizationVersion)
                    if (unknownHost) throw UnknownHostException("offline second hop")
                }
                listOf(ip(LAN))
            })
            MediaHttp.Session(ORIGIN, factoryForOrigin = { origin, changed ->
                NetworkPolicy.callFactory(client, origin, changed)
            }).use { session ->
                sessionRef.set(session)
                val pending = session.newCall(request("$ORIGIN/pending"))
                val crossing = session.newCall(request("$ORIGIN/start"))
                val failure = assertThrows(IOException::class.java) { crossing.execute() }
                if (unknownHost) assertTrue(failure is UnknownHostException) else assertTrue(failure is NetworkPolicyException)
                assertNull(session.localNetworkOrigin)
                assertEquals(1L, session.authorizationVersion)
                assertTrue(pending.isCanceled())
                assertEquals(1, sockets.created.get())
                assertThrows(NetworkPolicyException::class.java) {
                    session.newCall(request("$ORIGIN/return")).execute()
                }
                assertNull(session.localNetworkOrigin)
                assertEquals(1, sockets.created.get())
            }
        }
    }

    @Test fun `media session callback preserves crossing public body and cancels other local calls`() {
        val sessionRef = AtomicReference<MediaHttp.Session>()
        val changes = AtomicInteger()
        val sockets = FakeSockets { text ->
            if (text.startsWith("GET /start ")) reply(302, "http://public.test/final") else reply()
        }
        val client = client(sockets, dns { hostname ->
            if (hostname == "source.test") listOf(ip(LAN)) else {
                assertNull(sessionRef.get().localNetworkOrigin)
                assertEquals(1L, sessionRef.get().authorizationVersion)
                assertEquals(1, changes.get())
                listOf(ip(PUBLIC))
            }
        })
        val sourceGrant = NetworkPolicy.LocalNetworkGrant(ORIGIN)
        MediaHttp.Session(ORIGIN, factoryForOrigin = { origin, changed ->
            NetworkPolicy.callFactory(client, origin, onOriginChange = { from, to ->
                changes.incrementAndGet()
                changed(from, to)
            })
        }).use { session ->
            sessionRef.set(session)
            val pending = session.newCall(request("$ORIGIN/pending"))
            val local = session.newCall(request("$ORIGIN/local"))
            local.execute().use { localResponse ->
                val crossing = session.newCall(request("$ORIGIN/start"))
                crossing.execute().use { publicResponse ->
                    assertNull(session.localNetworkOrigin)
                    assertNull(NetworkPolicy.responseLocalNetworkOrigin(publicResponse))
                    assertEquals(1L, session.authorizationVersion)
                    assertTrue(pending.isCanceled())
                    assertTrue(local.isCanceled())
                    assertThrows(IOException::class.java) { localResponse.body!!.string() }
                    assertFalse(crossing.isCanceled())
                    assertEquals("http://public.test/final", publicResponse.request.url.toString())
                    assertEquals("ok", publicResponse.body!!.string())
                    assertFalse(crossing.isCanceled())
                }
            }
            assertFalse(sourceGrant.isRevoked)
            NetworkPolicy.callFactory(client, sourceGrant).newCall(request("$ORIGIN/source-request"))
                .execute().use {
                    assertEquals(ORIGIN, NetworkPolicy.responseLocalNetworkOrigin(it))
                    assertEquals("ok", it.body!!.string())
                }
            assertEquals(1, changes.get())
        }
    }

    @Test fun `a public detour cannot regain the LAN grant when returning to source`() {
        val sockets = FakeSockets { text -> if (text.contains("Host: source.test")) reply(302, "http://public.test/away") else reply(302, "$ORIGIN/return") }
        val client = client(sockets, dns { listOf(ip(if (it == "source.test") LAN else PUBLIC)) })
        assertThrows(NetworkPolicyException::class.java) {
            NetworkPolicy.callFactory(client, ORIGIN).newCall(request("$ORIGIN/start")).execute()
        }
        assertEquals(2, sockets.created.get())
    }

    @Test fun `redirect grant never returns even if origin resolved public throughout chain`() {
        val sockets = FakeSockets { text -> when {
            text.startsWith("GET /start ") -> reply(302, "http://public.test/away")
            text.startsWith("GET /away ") -> reply(302, "$ORIGIN/back")
            else -> reply()
        } }
        val client = client(sockets)
        NetworkPolicy.callFactory(client, ORIGIN).newCall(request("$ORIGIN/start")).execute().use {
            assertNull(it.request.tag(NetworkAccess::class.java)!!.localNetworkOrigin)
            assertNull(NetworkPolicy.responseLocalNetworkOrigin(it))
        }
    }

    @Test fun `same origin LAN response carries source provenance including buffered text`() {
        val sockets = FakeSockets { text -> if (text.startsWith("GET /first ")) reply(302, "/final") else reply() }
        val client = client(sockets, dns { listOf(ip(LAN)) })
        val factory = NetworkPolicy.callFactory(client, ORIGIN)
        factory.newCall(request("$ORIGIN/first")).execute().use {
            assertEquals(ORIGIN, NetworkPolicy.responseLocalNetworkOrigin(it))
            assertEquals(ORIGIN, it.request.tag(NetworkAccess::class.java)!!.localNetworkOrigin)
        }
        val text = Http.getTextWithOrigin(factory, "$ORIGIN/first")
        assertEquals("ok", text.text)
        assertEquals(ORIGIN, text.localNetworkOrigin)
    }

    @Test fun `five redirects are followed and sixth is rejected without following it`() {
        val sockets = FakeSockets { reply(302, "/again") }
        val client = client(sockets)
        assertThrows(NetworkPolicyException::class.java) { NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/again")).execute() }
        assertEquals(6, sockets.created.get())
        assertTrue(sockets.sockets.all { it.isClosed })
    }

    @Test fun `POST redirect semantics match browsers and HEAD is retained`() {
        for (code in listOf(301, 302, 303, 307, 308)) {
            val sockets = FakeSockets { text -> if (text.contains(" /start ")) reply(code, "/end") else reply() }
            val client = client(sockets)
            val sent = request("$ORIGIN/start").newBuilder().post(FormBody.Builder().add("q", "music").build()).build()
            NetworkPolicy.callFactory(client).newCall(sent).execute().close()
            val end = sockets.requests.last()
            if (code in listOf(301, 302, 303)) {
                assertTrue(end, end.startsWith("GET /end "))
                assertFalse(end.contains("Content-Type:"))
                assertFalse(end.contains("Content-Length:"))
            } else {
                assertTrue(end, end.startsWith("POST /end "))
                assertTrue(end.contains("q=music"))
            }
        }
        val sockets = FakeSockets { text -> if (text.contains(" /start ")) reply(303, "/end") else reply() }
        val client = client(sockets)
        NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/start").newBuilder().head().build()).execute().close()
        assertTrue(sockets.requests.last().startsWith("HEAD /end "))
    }

    @Test fun `authenticators proxy selectors and hidden status retries cannot bypass a hop`() {
        val authCalls = AtomicInteger()
        val proxyCalls = AtomicInteger()
        for (code in listOf(401, 407, 408, 421, 503)) {
            val sockets = FakeSockets { reply(code, headers = "Retry-After: 0\r\n") }
            val client = client(sockets).newBuilder()
                .authenticator { _, _ -> authCalls.incrementAndGet(); request("http://$LAN/private") }
                .proxyAuthenticator { _, _ -> authCalls.incrementAndGet(); request("http://$LAN/private") }
                .proxy(Proxy(Proxy.Type.HTTP, InetSocketAddress.createUnresolved("proxy.test", 8888)))
                .proxySelector(object : ProxySelector() {
                    override fun select(uri: java.net.URI): List<Proxy> { proxyCalls.incrementAndGet(); return listOf(Proxy.NO_PROXY) }
                    override fun connectFailed(uri: java.net.URI, sa: SocketAddress, ioe: IOException) = Unit
                }).build().also { clients.add(it) }
            val call = NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/status"))
            if (code == 407) {
                // OkHttp correctly rejects proxy authentication on a direct connection.
                assertThrows(java.net.ProtocolException::class.java) { call.execute() }
            } else call.execute().use {
                assertEquals(code, it.code)
                assertEquals("0", it.header("Retry-After"))
            }
            assertEquals(1, sockets.created.get())
            assertEquals(PUBLIC, sockets.endpoints.single().address.hostAddress)
        }
        assertEquals(0, authCalls.get())
        assertEquals(0, proxyCalls.get())
    }

    @Test fun `application interceptor destination rewrite fails before connect`() {
        val sockets = FakeSockets()
        val client = client(sockets).newBuilder().addInterceptor { chain ->
            chain.proceed(chain.request().newBuilder().url("http://$LAN/private").build())
        }.build().also { clients.add(it) }
        assertThrows(NetworkPolicyException::class.java) { NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/list")).execute() }
        assertEquals(0, sockets.created.get())
    }

    @Test fun `headers are bounded before DNS and transport`() {
        val dnsCalls = AtomicInteger()
        val sockets = FakeSockets()
        val client = client(sockets, dns { dnsCalls.incrementAndGet(); listOf(ip(PUBLIC)) })
        val bad = listOf(
            request("$ORIGIN/a").newBuilder().header("X-Huge", "x".repeat(8193)).build(),
            request("$ORIGIN/a").newBuilder().apply { repeat(101) { addHeader("X-$it", "x") } }.build(),
            request("$ORIGIN/a").newBuilder().apply { repeat(5) { addHeader("X-$it", "x".repeat(8000)) } }.build()
        )
        for (request in bad) assertThrows(NetworkPolicyException::class.java) { NetworkPolicy.callFactory(client).newCall(request).execute() }
        assertEquals(0, dnsCalls.get())
        assertEquals(0, sockets.created.get())
        NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a").newBuilder().header("X-Allowed", "x".repeat(8192)).build()).execute().close()
    }

    @Test fun `newCall is lazy clone is independent and execution is one shot`() {
        val dnsCalls = AtomicInteger()
        val sockets = FakeSockets()
        val client = client(sockets, dns { dnsCalls.incrementAndGet(); listOf(ip(PUBLIC)) })
        val original = request("$ORIGIN/a")
        val call = NetworkPolicy.callFactory(client).newCall(original)
        call.timeout().timeout(500, TimeUnit.MILLISECONDS)
        assertSame(original, call.request())
        assertFalse(call.isExecuted())
        assertFalse(call.isCanceled())
        assertEquals(0, dnsCalls.get())
        val clone = call.clone()
        assertEquals(call.timeout().timeoutNanos(), clone.timeout().timeoutNanos())
        call.execute().use { assertEquals("ok", it.body!!.string()) }
        assertTrue(call.isExecuted())
        assertFalse(clone.isExecuted())
        assertThrows(IllegalStateException::class.java) { call.execute() }
        clone.execute().use { assertEquals("ok", it.body!!.string()) }
        // 同一 factory 第二次同主机解析命中 30s DNS 短缓存：只查一次，但仍逐调用复检策略。
        assertEquals(1, dnsCalls.get())
    }

    @Test fun `enqueue resolves on a worker and invokes exactly one callback with the outer call`() {
        val dnsThread = AtomicReference<Thread>()
        val caller = Thread.currentThread()
        val sockets = FakeSockets()
        val client = client(sockets, dns { dnsThread.set(Thread.currentThread()); listOf(ip(PUBLIC)) })
        val call = NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a"))
        val done = CountDownLatch(1)
        val callbacks = AtomicInteger()
        val failure = AtomicReference<Throwable>()
        call.enqueue(object : Callback {
            override fun onFailure(actual: Call, e: IOException) { callbacks.incrementAndGet(); failure.set(e); done.countDown() }
            override fun onResponse(actual: Call, response: Response) {
                try {
                    assertSame(call, actual)
                    response.use { assertEquals("ok", it.body!!.string()) }
                } catch (e: Throwable) { failure.set(e) }
                finally { callbacks.incrementAndGet(); done.countDown() }
            }
        })
        assertTrue(done.await(2, TimeUnit.SECONDS))
        assertNull(failure.get())
        assertNotSame(caller, dnsThread.get())
        assertEquals(1, callbacks.get())
        assertThrows(IllegalStateException::class.java) { call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = Unit
            override fun onResponse(call: Call, response: Response) = response.close()
        }) }
    }

    @Test fun `cancellation and timeout unblock DNS without entering transport`() {
        for (timeout in listOf(false, true)) {
            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val sockets = FakeSockets()
            val client = client(sockets, dns {
                entered.countDown()
                release.await(3, TimeUnit.SECONDS)
                listOf(ip(PUBLIC))
            })
            val call = NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a"))
            call.timeout().timeout(if (timeout) 120 else 3000, TimeUnit.MILLISECONDS)
            val done = CountDownLatch(1)
            val failure = AtomicReference<IOException>()
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) { failure.set(e); done.countDown() }
                override fun onResponse(call: Call, response: Response) { response.close(); done.countDown() }
            })
            try {
                assertTrue(entered.await(2, TimeUnit.SECONDS))
                if (!timeout) call.cancel()
                assertTrue(done.await(2, TimeUnit.SECONDS))
                assertNotNull(failure.get())
                if (timeout) assertTrue(failure.get() is SocketTimeoutException)
                assertTrue(call.isCanceled())
                assertEquals(0, sockets.created.get())
            } finally { release.countDown() }
        }
    }

    @Test fun `setup deadline and cancellation release noncooperative DNS with no total call timeout`() {
        for (expire in listOf(false, true)) {
            val clock = AtomicLong(1)
            val entered = CountDownLatch(1)
            val interrupted = CountDownLatch(1)
            val release = CountDownLatch(1)
            val returned = CountDownLatch(1)
            val sockets = FakeSockets()
            val client = client(sockets, dns {
                entered.countDown()
                try {
                    // Like a native resolver, this work may outlive Future.cancel(true).
                    while (release.count != 0L) {
                        try { release.await() } catch (_: InterruptedException) { interrupted.countDown() }
                    }
                    listOf(ip(PUBLIC))
                } finally { returned.countDown() }
            }, callTimeoutMs = 0)
            val call = PolicyCallFactory(client, null, nanoTime = clock::get).newCall(request("$ORIGIN/a"))
            val result = FailureCallback()
            call.enqueue(result)
            try {
                assertTrue(entered.await(2, TimeUnit.SECONDS))
                if (expire) clock.addAndGet(PolicyCallFactory.HEADERS_TIMEOUT_NANOS) else call.cancel()
                assertTrue("A stuck resolver must not retain the request worker", result.done.await(2, TimeUnit.SECONDS))
                assertNotNull(result.failure.get())
                assertEquals(expire, result.failure.get() is SocketTimeoutException)
                assertTrue(call.isCanceled())
                assertTrue("The outstanding lookup must be cancelled", interrupted.await(2, TimeUnit.SECONDS))
                assertEquals(1L, returned.count)
                assertEquals(0, sockets.created.get())
            } finally { release.countDown() }
            assertTrue(returned.await(2, TimeUnit.SECONDS))
            assertEquals("Late DNS must not connect or invoke a second callback", 1, result.callbacks.get())
            assertEquals(0, sockets.created.get())
        }
    }

    @Test fun `DNS returned at the setup deadline cannot enter transport`() {
        val clock = AtomicLong(1)
        val sockets = FakeSockets()
        val client = client(sockets, dns {
            clock.addAndGet(PolicyCallFactory.HEADERS_TIMEOUT_NANOS)
            listOf(ip(PUBLIC))
        }, callTimeoutMs = 0)
        val call = PolicyCallFactory(client, null, nanoTime = clock::get).newCall(request("$ORIGIN/a"))
        assertThrows(SocketTimeoutException::class.java) { call.execute() }
        assertTrue(call.isCanceled())
        assertEquals(0, sockets.created.get())
    }

    @Test fun `setup watchdog covers TCP connect and response headers after DNS`() {
        for (duringConnect in listOf(false, true)) {
            val clock = AtomicLong(1)
            val entered = CountDownLatch(1)
            val closed = CountDownLatch(1)
            val block: () -> Unit = {
                clock.addAndGet(TimeUnit.SECONDS.toNanos(8))
                entered.countDown()
                if (!closed.await(2, TimeUnit.SECONDS)) throw IOException("fake socket was not cancelled")
                throw IOException("fake socket closed")
            }
            val sockets = FakeSockets(
                onConnect = { if (duringConnect) block() },
                onClose = { closed.countDown() },
                respond = { block(); reply() }
            )
            val client = client(sockets, dns {
                clock.addAndGet(TimeUnit.SECONDS.toNanos(4))
                listOf(ip(PUBLIC))
            }, callTimeoutMs = 0)
            val call = PolicyCallFactory(client, null, nanoTime = clock::get).newCall(request("$ORIGIN/a"))
            val result = FailureCallback()
            call.enqueue(result)
            try {
                assertTrue(entered.await(2, TimeUnit.SECONDS))
                assertTrue(result.done.await(2, TimeUnit.SECONDS))
                assertTrue(result.failure.get().toString(), result.failure.get() is SocketTimeoutException)
                assertTrue(call.isCanceled())
                assertEquals(1, result.callbacks.get())
                assertEquals(1, sockets.created.get())
                assertTrue(sockets.sockets.single().isClosed)
                assertEquals(if (duringConnect) 0 else 1, sockets.requests.size)
            } finally { call.cancel() }
        }
    }

    @Test fun `timely DNS preserves pinning and live bodies outlive setup deadline with fresh budgets per call`() {
        val clock = AtomicLong(1)
        val lookups = AtomicInteger()
        val sockets = FakeSockets(onConnect = { clock.addAndGet(TimeUnit.SECONDS.toNanos(4)) }) {
            clock.addAndGet(TimeUnit.SECONDS.toNanos(3))
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\n\r\n"
        }
        val client = client(sockets, dns {
            lookups.incrementAndGet()
            clock.addAndGet(TimeUnit.SECONDS.toNanos(4))
            listOf(ip(PUBLIC))
        }, callTimeoutMs = 0)
        val factory = PolicyCallFactory(client, null, nanoTime = clock::get)
        repeat(2) {
            val call = factory.newCall(request("$ORIGIN/live"))
            call.execute().use { response ->
                assertEquals(0L, call.timeout().timeoutNanos())
                assertFalse(call.timeout().hasDeadline())
                assertEquals(-1L, response.body!!.contentLength())
                clock.addAndGet(10 * PolicyCallFactory.HEADERS_TIMEOUT_NANOS)
                assertEquals("ok", response.body!!.string())
                assertFalse("The setup deadline must not become a live body deadline", call.isCanceled())
            }
        }
        // 第二个 call 命中 DNS 短缓存（仍逐调用复检）；仅断言至少真实解析过一次。
        assertTrue(lookups.get() >= 1)
        assertTrue(sockets.endpoints.all { it.address.hostAddress == PUBLIC })
        assertTrue(sockets.requests.all { it.contains("Host: source.test\r\n") })
    }

    @Test fun `redirects share the setup budget without revoking a source grant`() {
        for (scoped in listOf(false, true)) {
            val clock = AtomicLong(1)
            val lookups = AtomicInteger()
            val sockets = FakeSockets { reply(302, "/next") }
            val client = client(sockets, dns {
                lookups.incrementAndGet()
                clock.addAndGet(TimeUnit.SECONDS.toNanos(7))
                listOf(ip(if (scoped) LAN else PUBLIC))
            }, callTimeoutMs = 0)
            val grant = if (scoped) NetworkPolicy.LocalNetworkGrant(ORIGIN) else null
            val call = PolicyCallFactory(client, grant, nanoTime = clock::get).newCall(request("$ORIGIN/start"))
            assertThrows(SocketTimeoutException::class.java) { call.execute() }
            assertTrue(call.isCanceled())
            assertEquals(2, lookups.get())
            assertEquals("The second hop must not receive a fresh setup budget", 1, sockets.created.get())
            assertTrue(sockets.sockets.single().isClosed)
            if (grant != null) assertFalse(grant.isRevoked)
        }
    }

    @Test fun `pre-cancelled calls never resolve and clones start uncancelled`() {
        val dnsCalls = AtomicInteger()
        val client = client(FakeSockets(), dns { dnsCalls.incrementAndGet(); listOf(ip(PUBLIC)) })
        val call = NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a"))
        call.cancel()
        assertThrows(IOException::class.java) { call.execute() }
        assertTrue(call.isExecuted())
        assertEquals(0, dnsCalls.get())
        assertFalse(call.clone().isCanceled())
    }

    @Test fun `total call budget includes streaming body after response headers`() {
        val sockets = FakeSockets()
        val client = client(sockets)
        val call = NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a"))
        call.timeout().timeout(120, TimeUnit.MILLISECONDS)
        val response = call.execute()
        try {
            Thread.sleep(180)
            assertThrows(SocketTimeoutException::class.java) { response.body!!.string() }
            assertTrue(call.isCanceled())
        } finally { response.close() }
    }

    @Test fun `revocation cancels active scoped bodies and rejects future calls with the same grant`() {
        val sockets = FakeSockets()
        val client = client(sockets, dns { listOf(ip(LAN)) })
        val grant = NetworkPolicy.LocalNetworkGrant(ORIGIN)
        val factory = NetworkPolicy.callFactory(client, grant)
        val call = factory.newCall(request("$ORIGIN/a"))
        val response = call.execute()
        assertEquals(ORIGIN, NetworkPolicy.responseLocalNetworkOrigin(response))
        grant.revoke()
        assertTrue(grant.isRevoked)
        assertTrue(call.isCanceled())
        assertNull(NetworkPolicy.responseLocalNetworkOrigin(response))
        assertThrows(IOException::class.java) { response.body!!.string() }
        response.close()
        assertThrows(NetworkPolicyException::class.java) { factory.newCall(request("$ORIGIN/b")).execute() }
        assertEquals(1, sockets.created.get())
    }

    @Test fun `public redirected response detaches from scoped revocation`() {
        val sockets = FakeSockets { text -> if (text.contains("Host: source.test")) reply(302, "http://public.test/final") else reply() }
        val client = client(sockets, dns { listOf(ip(if (it == "source.test") LAN else PUBLIC)) })
        val grant = NetworkPolicy.LocalNetworkGrant(ORIGIN)
        val call = NetworkPolicy.callFactory(client, grant).newCall(request("$ORIGIN/a"))
        call.execute().use { response ->
            assertNull(NetworkPolicy.responseLocalNetworkOrigin(response))
            grant.revoke()
            assertFalse(call.isCanceled())
            assertEquals("ok", response.body!!.string())
        }
    }

    @Test fun `public pool reuses only validated stable destinations and separates raw clients and scoped LAN`() {
        val sockets = FakeSockets()
        val dnsCalls = AtomicInteger()
        val client = client(sockets, dns { dnsCalls.incrementAndGet(); listOf(ip(PUBLIC)) })
        val factory = NetworkPolicy.callFactory(client)
        repeat(2) { factory.newCall(request("$ORIGIN/a")).execute().use { it.body!!.string() } }
        assertEquals(1, sockets.created.get())
        // DNS 短缓存：同 factory 同主机只真实解析一次（第二次命中缓存仍复检策略）。
        assertEquals(1, dnsCalls.get())
        assertEquals(0, client.connectionPool.connectionCount())
        val sameClientFactory = NetworkPolicy.callFactory(client)
        sameClientFactory.newCall(request("$ORIGIN/b")).execute().use { it.body!!.string() }
        assertEquals(1, sockets.created.get())
        NetworkPolicy.callFactory(client, ORIGIN).newCall(request("$ORIGIN/c")).execute().use { it.body!!.string() }
        assertEquals(2, sockets.created.get())
        assertTrue(sockets.sockets.last().isClosed)
        val lanClient = client(sockets, dns { listOf(ip(LAN)) })
        val lanFactory = NetworkPolicy.callFactory(lanClient, ORIGIN)
        repeat(2) { lanFactory.newCall(request("$ORIGIN/a")).execute().use { it.body!!.string() } }
        assertEquals(4, sockets.created.get())
        assertTrue(sockets.sockets.takeLast(2).all { it.isClosed })
    }

    @Test fun `changed DNS cannot reuse an older public socket or a public cached response`() {
        val sockets = FakeSockets()
        val answers = AtomicReference(listOf(ip(PUBLIC)))
        val lookups = AtomicInteger()
        val cache = Cache(Files.createTempDirectory("libretv-policy-test").toFile(), 1024 * 1024).also { caches.add(it) }
        val client = client(sockets, dns { lookups.incrementAndGet(); answers.get() }).newBuilder().cache(cache).build().also { clients.add(it) }
        // 每个阶段用独立 factory：DNS 短缓存是 factory 级别的，跨 factory 必须重新解析并复检。
        NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a")).execute().use { it.body!!.string() }
        assertEquals(1, sockets.created.get())
        answers.set(listOf(ip(LAN)))
        assertThrows(NetworkPolicyException::class.java) { NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/a")).execute() }
        assertEquals(1, sockets.created.get())
        answers.set(listOf(ip("1.1.1.1")))
        NetworkPolicy.callFactory(client).newCall(request("$ORIGIN/b")).execute().use { it.body!!.string() }
        assertEquals(2, sockets.created.get())
        assertEquals("1.1.1.1", sockets.endpoints.last().address.hostAddress)
        // 三个独立 factory 各真实解析一次（无跨 factory 缓存共享）。
        assertEquals(3, lookups.get())
    }

    @Test fun `public cache remains usable after validation and LAN never reads or writes shared cache`() {
        val sockets = FakeSockets { reply(headers = "Cache-Control: public, max-age=86400\r\n") }
        val answers = AtomicReference(listOf(ip(PUBLIC)))
        val cache = Cache(Files.createTempDirectory("libretv-policy-cache").toFile(), 1024 * 1024).also { caches.add(it) }
        val client = client(sockets, dns { answers.get() }).newBuilder().cache(cache).build().also { clients.add(it) }
        val factory = NetworkPolicy.callFactory(client)
        repeat(2) { factory.newCall(request("$ORIGIN/a")).execute().use { assertEquals("ok", it.body!!.string()) } }
        assertEquals(1, sockets.requests.size)
        answers.set(listOf(ip(LAN)))
        val scoped = NetworkPolicy.callFactory(client, ORIGIN)
        repeat(2) { scoped.newCall(request("$ORIGIN/a")).execute().use {
            assertNull(it.cacheResponse)
            assertEquals("ok", it.body!!.string())
        } }
        assertEquals(3, sockets.requests.size)
    }

    @Test fun `relative redirect paths containing absolute URLs remain valid`() {
        val base = NetworkPolicy.checkedUrl("$ORIGIN/start")
        val next = NetworkPolicy.redirectUrl(base, "/resolve?url=https://user@example.test/video")
        assertEquals(ORIGIN, NetworkPolicy.origin(next))
        assertEquals("https://user@example.test/video", next.queryParameter("url"))
    }

    @Test fun `source registry scopes revocation by key and replaces changed origin grants`() {
        val first = NetworkPolicy.sourceGrant("policy-test-source-1", ORIGIN)
        val same = NetworkPolicy.sourceGrant("policy-test-source-1", "$ORIGIN:80/path")
        val independent = NetworkPolicy.sourceGrant("policy-test-source-2", ORIGIN)
        try {
            assertSame(first, same)
            assertNotSame(first, independent)
            val replacement = NetworkPolicy.sourceGrant("policy-test-source-1", "http://other.test")
            assertTrue(first.isRevoked)
            assertFalse(replacement.isRevoked)
            assertFalse(independent.isRevoked)
            NetworkPolicy.revokeSource("policy-test-source-1")
            assertTrue(replacement.isRevoked)
            assertFalse(independent.isRevoked)
        } finally {
            NetworkPolicy.revokeSource("policy-test-source-1")
            NetworkPolicy.revokeSource("policy-test-source-2")
        }
    }

    @Test fun `call deadline overrides unlimited timeout and exact known body completion releases timeout`() {
        val client = client(FakeSockets())
        val factory = NetworkPolicy.callFactory(client)
        val expired = factory.newCall(request("$ORIGIN/a"))
        expired.timeout().clearTimeout().deadlineNanoTime(System.nanoTime() - 1)
        assertThrows(SocketTimeoutException::class.java) { expired.execute() }
        val call = factory.newCall(request("$ORIGIN/b"))
        call.timeout().timeout(100, TimeUnit.MILLISECONDS)
        val response = call.execute()
        try {
            assertEquals(2, response.body!!.source().readByteArray(2).size)
            Thread.sleep(140)
            assertFalse("A completed body must release its call watchdog", call.isCanceled())
        } finally { response.close() }
    }

    private fun client(
        sockets: FakeSockets,
        dns: Dns = dns { listOf(ip(PUBLIC)) },
        callTimeoutMs: Long = 3000
    ): OkHttpClient = OkHttpClient.Builder().socketFactory(sockets).dns(dns).protocols(listOf(Protocol.HTTP_1_1))
        .callTimeout(callTimeoutMs, TimeUnit.MILLISECONDS).build().also { clients.add(it) }

    private class FailureCallback : Callback {
        val done = CountDownLatch(1)
        val failure = AtomicReference<IOException>()
        val callbacks = AtomicInteger()
        override fun onFailure(call: Call, e: IOException) {
            failure.set(e)
            callbacks.incrementAndGet()
            done.countDown()
        }
        override fun onResponse(call: Call, response: Response) {
            try { response.close() } finally { callbacks.incrementAndGet(); done.countDown() }
        }
    }

    private class FakeSockets(
        private val onConnect: () -> Unit = {},
        private val onClose: () -> Unit = {},
        private val respond: (String) -> String = { reply() }
    ) : SocketFactory() {
        val created = AtomicInteger()
        val endpoints = Collections.synchronizedList(mutableListOf<InetSocketAddress>())
        val requests = Collections.synchronizedList(mutableListOf<String>())
        val sockets = Collections.synchronizedList(mutableListOf<MemorySocket>())
        override fun createSocket(): Socket = MemorySocket().also { created.incrementAndGet(); sockets.add(it) }
        override fun createSocket(host: String, port: Int): Socket = throw AssertionError("Unexpected resolving socket overload")
        override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = throw AssertionError("Unexpected socket overload")
        override fun createSocket(host: InetAddress, port: Int): Socket = throw AssertionError("Unexpected socket overload")
        override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket = throw AssertionError("Unexpected socket overload")

        inner class MemorySocket : Socket() {
            @Volatile private var closed = false
            private var connected = false
            private var soTimeout = 0
            private var endpoint: InetSocketAddress? = null
            private val requestBytes = ByteArrayOutputStream()
            private var responseBytes = ByteArrayInputStream(ByteArray(0))
            private val output = object : OutputStream() {
                override fun write(b: Int) = requestBytes.write(b)
                override fun write(bytes: ByteArray, off: Int, len: Int) = requestBytes.write(bytes, off, len)
            }
            private val input = object : InputStream() {
                private fun prepare() {
                    if (responseBytes.available() > 0 || requestBytes.size() == 0) return
                    val sent = requestBytes.toString(Charsets.UTF_8.name())
                    requestBytes.reset()
                    requests.add(sent)
                    val response = respond(sent).let { if (sent.startsWith("HEAD ")) it.substringBefore("\r\n\r\n") + "\r\n\r\n" else it }
                    responseBytes = ByteArrayInputStream(response.toByteArray(Charsets.UTF_8))
                }
                override fun read(): Int { prepare(); return responseBytes.read() }
                override fun read(bytes: ByteArray, off: Int, len: Int): Int { prepare(); return responseBytes.read(bytes, off, len) }
                override fun available(): Int = responseBytes.available()
                override fun close() { this@MemorySocket.close() }
            }
            override fun connect(endpoint: SocketAddress, timeout: Int) {
                val address = endpoint as InetSocketAddress
                assertFalse("OkHttp must connect using the pinned numeric address", address.isUnresolved)
                endpoints.add(address)
                this.endpoint = address
                onConnect()
                connected = true
            }
            override fun getInputStream(): InputStream = input
            override fun getOutputStream(): OutputStream = output
            override fun setSoTimeout(timeout: Int) { soTimeout = timeout }
            override fun getSoTimeout(): Int = soTimeout
            override fun setTcpNoDelay(on: Boolean) = Unit
            override fun getTcpNoDelay(): Boolean = true
            override fun setKeepAlive(on: Boolean) = Unit
            override fun getInetAddress(): InetAddress = endpoint?.address ?: ip(PUBLIC)
            override fun getPort(): Int = endpoint?.port ?: 80
            override fun getRemoteSocketAddress(): SocketAddress? = endpoint
            override fun getLocalSocketAddress(): SocketAddress = InetSocketAddress(ip("127.0.0.1"), 12345)
            override fun isConnected(): Boolean = connected
            override fun isClosed(): Boolean = closed
            override fun isInputShutdown(): Boolean = closed
            override fun isOutputShutdown(): Boolean = closed
            override fun close() { closed = true; onClose() }
        }
    }

    companion object {
        private const val ORIGIN = "http://source.test"
        private const val PUBLIC = "93.184.216.34"
        private const val LAN = "192.168.1.20"
        private fun dns(lookup: (String) -> List<InetAddress>): Dns = object : Dns {
            override fun lookup(hostname: String): List<InetAddress> = lookup(hostname)
        }
        private fun ip(value: String): InetAddress = InetAddress.getByName(value)
        private fun request(url: String): Request = Request.Builder().url(url).build()
        private fun reply(code: Int = 200, location: String? = null, headers: String = ""): String =
            "HTTP/1.1 $code Test\r\n" + (location?.let { "Location: $it\r\n" } ?: "") +
                headers + "Content-Length: 2\r\n\r\nok"
    }
}
