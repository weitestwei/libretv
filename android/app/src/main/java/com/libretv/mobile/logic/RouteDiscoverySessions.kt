package com.libretv.mobile.logic

import com.libretv.mobile.model.RouteDiscoveryResult
import com.libretv.mobile.model.SourceConfig
import com.libretv.mobile.net.DyxiaApi
import java.util.concurrent.CompletableFuture

/** Only native results bound to the current saved source may supply a selectable route ID. */
internal class RouteDiscoverySessions {
    class Request(val source: SourceConfig) {
        val result = CompletableFuture<RouteDiscoveryResult>()
        fun isCancelled(): Boolean = result.isCompletedExceptionally || Thread.currentThread().isInterrupted
    }

    data class Lease(val request: Request, val owner: Boolean)
    private data class Cached(val source: SourceConfig, val result: RouteDiscoveryResult)
    private val requests = mutableMapOf<String, Request>()
    private val results = mutableMapOf<String, Cached>()

    @Synchronized
    fun begin(source: SourceConfig): Lease {
        require(source.provider == "dyxia" && source.enabled) { "请启用已保存的线路发现源" }
        requests[source.id]?.let { return Lease(it, false) }
        check(requests.size < 3) { "线路发现任务过多，请稍后重试" }
        results.remove(source.id)
        val request = Request(source)
        requests[source.id] = request
        return Lease(request, true)
    }

    /** Call while holding the Store monitor, after reading the current source. */
    @Synchronized
    fun complete(request: Request, current: SourceConfig?, result: RouteDiscoveryResult) {
        check(requests[request.source.id] === request && current === request.source && !request.isCancelled()) {
            "源配置已变更，请重新获取线路"
        }
        results[request.source.id] = Cached(request.source, result)
        requests.remove(request.source.id)
        request.result.complete(result)
    }

    @Synchronized
    fun fail(request: Request, error: Throwable) {
        if (requests[request.source.id] === request) requests.remove(request.source.id)
        request.result.completeExceptionally(error)
    }

    /** Call inside the same Store transaction that replaces the saved source. */
    @Synchronized
    fun select(source: SourceConfig, routeId: String, now: Long = System.currentTimeMillis()): SourceConfig {
        require(SourceConfig.isValidRouteId(routeId)) { "线路选择参数无效" }
        val found = results[source.id] ?: error("请先刷新线路，再从本次发现结果中选择")
        check(source.provider == "dyxia" && source.enabled && found.source === source &&
            now - found.result.fetchedAt in 0..(10 * 60 * 1000L) &&
            found.result.routes.any { it.id == routeId }) {
            "请先刷新线路，再从本次发现结果中选择"
        }
        val selected = found.result.routes.firstOrNull { it.id == routeId }
            ?: error("请先刷新线路，再从本次发现结果中选择")
        val updated = source.copy(
            preferredRouteId = routeId,
            routeLogic = selected.logic,
            routeCache = selected.cache,
            routeName = selected.name
        )
        results[source.id] = Cached(updated, found.result)
        DyxiaApi.clearSessions()
        return updated
    }

    @Synchronized
    fun retire(id: String) {
        results.remove(id)
        requests.remove(id)?.result?.completeExceptionally(IllegalStateException("源配置已变更，请重新获取线路"))
    }

    @Synchronized
    fun clear() {
        requests.values.forEach {
            it.result.completeExceptionally(IllegalStateException("页面或源配置已变更，请重新获取线路"))
        }
        requests.clear()
        results.clear()
    }
}
