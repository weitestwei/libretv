package com.libretv.mobile

import java.net.URI

/** Native page identities and handshake policy, without Android dependencies. */
internal class BridgePageSessions<Reply : Any>(private val workload: BridgeWorkload) {
    class Candidate<Reply : Any> internal constructor(
        internal val workSession: BridgeWorkload.Session,
        val prefix: String,
        val reply: Reply
    )

    class Page<Reply : Any> internal constructor(
        val workSession: BridgeWorkload.Session,
        val prefix: String,
        val reply: Reply
    )

    private var trustedPage = false
    private var committedPage = false
    private var active: Page<Reply>? = null

    /** Called for top-level navigation/reload and destruction. */
    @Synchronized
    fun navigate(trusted: Boolean) {
        trustedPage = trusted
        committedPage = false
        active = null
        workload.advanceSession()
    }

    /** The outgoing document must not establish a session while the next page is provisional. */
    @Synchronized
    fun commit(trusted: Boolean): BridgeWorkload.Session? {
        if (!trustedPage || !trusted) return null
        committedPage = true
        return workload.session
    }

    /** Origin and main-frame identity come from WebView, never from the JSON payload. */
    @Synchronized
    fun prepare(prefix: String?, sourceOrigin: String, isMainFrame: Boolean, reply: Reply): Candidate<Reply>? {
        if (!trustedPage || !committedPage || !isMainFrame || !isTrustedOrigin(sourceOrigin) || !acceptsPrefix(prefix)) return null
        val session = workload.session ?: return null
        return Candidate(session, prefix!!, reply)
    }

    /**
     * A probe of the actual current document must echo the prefix before it can be bound. A delayed
     * registration from an old frame cannot bind itself to the current native navigation generation.
     */
    @Synchronized
    fun activate(candidate: Candidate<Reply>, currentDocumentPrefix: String?): Page<Reply>? {
        if (!trustedPage || !committedPage || !workload.isCurrent(candidate.workSession) ||
            currentDocumentPrefix != candidate.prefix
        ) return null
        val current = active
        if (current != null && current.prefix == candidate.prefix && current.reply === candidate.reply) return current
        val session = workload.advanceSession() ?: return null
        return Page(session, candidate.prefix, candidate.reply).also { active = it }
    }

    @Synchronized
    fun current(): Page<Reply>? = active?.takeIf { trustedPage && committedPage && workload.isCurrent(it.workSession) }

    @Synchronized
    fun request(callbackId: String?, reply: Reply? = null): Page<Reply>? {
        val page = current() ?: return null
        if (reply != null && page.reply !== reply) return null
        if (!BridgeInputLimits.acceptsCallback(callbackId)) return null
        val expected = "cb_${page.prefix}_"
        if (!callbackId!!.startsWith(expected)) return null
        val sequence = callbackId.substring(expected.length)
        return page.takeIf { sequence.isNotEmpty() && sequence.all { it in '0'..'9' } }
    }

    @Synchronized
    fun hide(prefix: String?, reply: Reply): Boolean {
        val page = current() ?: return false
        if (page.reply !== reply || page.prefix != prefix) return false
        active = null
        workload.advanceSession()
        return true
    }

    companion object {
        const val TRUSTED_ORIGIN = "https://appassets.androidplatform.net"
        const val ENTRY_URL = "$TRUSTED_ORIGIN/assets/web/index.html"

        fun acceptsPrefix(prefix: String?): Boolean =
            prefix != null && prefix.length == 32 && prefix.all { it in '0'..'9' || it in 'a'..'f' }

        fun isTrustedOrigin(url: String): Boolean = trustedUri(url)?.let {
            it.rawPath.isNullOrEmpty() || it.rawPath == "/"
        } == true

        fun isTrustedPage(url: String): Boolean =
            trustedUri(url)?.rawPath == "/assets/web/index.html"

        fun isSameDocumentNavigation(current: String?, target: String): Boolean = try {
            if (current == null) false else {
                val previous = URI(current)
                val next = URI(target)
                previous.rawFragment != next.rawFragment &&
                    current.substringBefore('#') == target.substringBefore('#')
            }
        } catch (_: Exception) {
            false
        }

        private fun trustedUri(url: String): URI? = try {
            URI(url).takeIf {
                it.scheme == "https" && it.host == "appassets.androidplatform.net" &&
                    it.port in listOf(-1, 443) && it.rawUserInfo == null
            }
        } catch (_: Exception) {
            null
        }
    }
}
