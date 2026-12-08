package com.libretv.mobile.logic

import android.content.Context
import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.FavoriteItem
import com.libretv.mobile.model.HistoryItem
import com.libretv.mobile.model.LiveChannel
import com.libretv.mobile.model.LiveFavorite
import com.libretv.mobile.model.LiveSourceConfig
import com.libretv.mobile.model.SourceConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Future
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * 本地持久化 —— 与桌面端 src/main/store.ts 同 schema。
 * 文件：/data/data/com.libretv.mobile/files/libretv-data.json
 *
 * 内置默认源版本化迁移与桌面端一致：
 * 升级只补「比用户数据版本新」的默认源，用户删除过的旧源不会被加回。
 */
class Store internal constructor(private val directory: File) {

    constructor(context: Context) : this(context.filesDir)

    data class Db(
        var sources: MutableList<SourceConfig> = mutableListOf(),
        var liveSources: MutableList<LiveSourceConfig> = mutableListOf(),
        var favorites: MutableList<FavoriteItem> = mutableListOf(),
        var history: MutableList<HistoryItem> = mutableListOf(),
        var liveFavorites: MutableList<LiveFavorite> = mutableListOf(),
        var settings: AppSettings = AppSettings(),
        var liveCache: MutableMap<String, LiveCacheEntry> = mutableMapOf(),
        /** User-owned manual/imported channels, independent of the refreshable remote cache. */
        var inlineChannels: MutableMap<String, List<LiveChannel>> = mutableMapOf(),
        var defaultsVersion: Int = 0,
        var liveDefaultsVersion: Int = 0
    )

    data class LiveCacheEntry(
        val channels: List<LiveChannel>,
        val updatedAt: Long,
        /** Only a successfully fetched same-origin subscription may authorize its channels. */
        val localNetworkOrigin: String? = null,
        val authorizationRevision: Long = 0L
    )

    private val file = File(directory, "libretv-data.json")
    private var db: Db? = null
    private val writer = ScheduledThreadPoolExecutor(1) { task ->
        Thread(task, "libretv-store-writer").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }
    private var pendingSave: ScheduledFuture<*>? = null
    private var saveGeneration = 0L

    @Synchronized
    fun get(): Db {
        if (db == null) {
            db = load()
            // Persist schema migrations even when the first session only reads data.
            persist()
        }
        return db!!
    }

    /** Only return immutable values/copies; callbacks must not wait for network or disk I/O. */
    @Synchronized
    fun <T> read(block: (Db) -> T): T = block(get())

    /** All mutations and JSON snapshots share this monitor. Keep transactions short. */
    @Synchronized
    fun <T> transaction(block: (Db) -> T): T = block(get())

    @Synchronized
    fun <T> transactionAndPersist(block: (Db) -> T): T {
        val result = block(get())
        persist()
        return result
    }

    /** Queue an immediate snapshot; completion/failure can be observed without blocking the UI. */
    @Synchronized
    fun save(): Future<*>? {
        val current = db ?: return null
        val snapshot = serialize(current)
        saveGeneration++
        pendingSave?.cancel(false)
        pendingSave = null
        return writer.submit { writeSnapshot(file, snapshot) }
    }

    // ---------- 首页快照：与主数据分开，避免每次设置变更都重写大 JSON ----------

    private val homeCacheFile = File(directory, "home-cache.json")

    /** 读取上次启动的首页快照；源集合不匹配或过期时返回 null */
    @Synchronized
    fun loadHomeCache(sources: List<SourceConfig>): JSONObject? {
        if (!homeCacheFile.exists()) return null
        return try {
            val root = JSONObject(homeCacheFile.readText(Charsets.UTF_8))
            val key = sources.map { it.id }.sorted().joinToString(",")
            if (root.optString("key") != key) return null
            val age = System.currentTimeMillis() - root.optLong("savedAt", 0L)
            if (age > HOME_CACHE_MAX_AGE) return null
            val data = root.optJSONObject("data") ?: return null
            if (data.optJSONArray("rows") == null) return null
            if (homeItemCount(data) == 0) return null
            data.put("cached", true)
            if (age > HOME_CACHE_FRESH_AGE) data.put("stale", true) else data.remove("stale")
            data
        } catch (e: Exception) {
            null
        }
    }

    @Synchronized
    fun saveHomeCache(sources: List<SourceConfig>, data: JSONObject) {
        // 空首页不落盘：否则一次网络抖动会让下次启动直接显示空页面
        if (homeItemCount(data) == 0) return
        try {
            val key = sources.map { it.id }.sorted().joinToString(",")
            val root = JSONObject().apply {
                put("key", key)
                put("savedAt", System.currentTimeMillis())
                put("data", data)
            }
            // Detach caller-owned JSON before handing it to the writer.
            val snapshot = JSONObject(root.toString())
            writer.execute { writeSnapshot(homeCacheFile, snapshot) }
        } catch (e: Exception) {
            /* 缓存写失败不影响主流程 */
        }
    }

    @Synchronized
    fun clearHomeCache() {
        // Order deletion after earlier cache writes so a queued save cannot resurrect it.
        writer.execute {
            try {
                if (homeCacheFile.exists()) homeCacheFile.delete()
            } catch (_: Exception) {
                /* ignore */
            }
        }
    }

    private fun homeItemCount(data: JSONObject): Int {
        val rows = data.optJSONArray("rows") ?: return 0
        var total = 0
        for (i in 0 until rows.length()) {
            total += rows.optJSONObject(i)?.optJSONArray("items")?.length() ?: 0
        }
        return total
    }

    /** 300ms 节流合并：持续更新也会定期落盘，序列化和写入都不占用主线程。 */
    @Synchronized
    fun persist() {
        if (db == null || pendingSave != null) return
        val generation = ++saveGeneration
        pendingSave = writer.schedule({
            val snapshot = synchronized(this@Store) {
                if (generation != saveGeneration) return@schedule
                pendingSave = null
                db?.let { serialize(it) }
            }
            snapshot?.let { writeSnapshot(file, it) }
        }, 300, TimeUnit.MILLISECONDS)
    }

    /** Called only by the single writer; failed replacements leave the previous file recoverable. */
    private fun writeSnapshot(target: File, snapshot: JSONObject) {
        val tmp = File(directory, "${target.name}.tmp")
        val backup = File(directory, "${target.name}.bak")
        try {
            tmp.writeText(snapshot.toString(2), Charsets.UTF_8)
            if (!tmp.renameTo(target)) {
                // Android replaces atomically via rename. The backup also supports file systems
                // that refuse to rename over an existing destination (e.g. JVM tests on Windows).
                if (backup.exists() && target.exists() && !backup.delete()) {
                    throw IOException("Cannot remove stale backup for ${target.name}")
                }
                if (target.exists() && !target.renameTo(backup)) {
                    throw IOException("Cannot back up ${target.name}")
                }
                if (!tmp.renameTo(target)) {
                    if (backup.exists() && !backup.renameTo(target)) {
                        throw IOException("Cannot replace or restore ${target.name}")
                    }
                    throw IOException("Cannot replace ${target.name}")
                }
            }
            if (backup.exists()) backup.delete()
        } catch (e: Exception) {
            // Scheduled tasks keep running after a failure, and save() exposes it via its Future.
            System.err.println("Store write failed for ${target.name}: ${e.message}")
            throw e
        } finally {
            if (tmp.exists()) tmp.delete()
        }
    }

    private fun load(): Db {
        val source = if (file.exists()) file else File(directory, "${file.name}.bak")
        if (!source.exists()) return fresh()
        return try {
            val text = source.readText(Charsets.UTF_8)
            migrate(JSONObject(text))
        } catch (e: Exception) {
            fresh()
        }
    }

    private fun fresh(): Db = Db(
        sources = DEFAULT_SOURCES.mapIndexed { i, def ->
            SourceConfig(
                id = UUID.randomUUID().toString(),
                name = def.name,
                api = def.api,
                enabled = true,
                createdAt = System.currentTimeMillis() + i
            )
        }.toMutableList(),
        liveSources = mutableListOf(
            LiveSourceConfig(
                id = BUILTIN_LIVE_SOURCE_ID,
                name = BuiltinLive.NAME,
                url = BuiltinLive.URL,
                enabled = true,
                createdAt = System.currentTimeMillis()
            )
        ),
        defaultsVersion = CURRENT_DEFAULTS_VERSION,
        liveDefaultsVersion = CURRENT_LIVE_DEFAULTS_VERSION
    )

    private fun migrate(o: JSONObject): Db {
        val base = fresh()
        val db = Db(
            sources = mutableListOf(),
            liveSources = mutableListOf(),
            favorites = mutableListOf(),
            history = mutableListOf(),
            liveFavorites = mutableListOf(),
            settings = AppSettings.fromJson(o.optJSONObject("settings")),
            liveCache = mutableMapOf(),
            defaultsVersion = o.optInt("defaultsVersion", 0),
            liveDefaultsVersion = o.optInt("liveDefaultsVersion", 0)
        )

        o.optJSONArray("sources")?.let { arr ->
            for (i in 0 until arr.length()) {
                val record = arr.optJSONObject(i) ?: continue
                readSource(record)?.let { db.sources.add(it) }
            }
        }.also { if (!o.has("sources")) db.sources = base.sources.toMutableList() }

        o.optJSONArray("liveSources")?.let { arr ->
            for (i in 0 until arr.length()) db.liveSources.add(LiveSourceConfig.fromJson(arr.getJSONObject(i)))
        }.also { if (!o.has("liveSources")) db.liveSources = base.liveSources.toMutableList() }
        o.optJSONArray("favorites")?.let { arr ->
            for (i in 0 until arr.length()) db.favorites.add(FavoriteItem.fromJson(arr.getJSONObject(i)))
        }
        o.optJSONArray("history")?.let { arr ->
            for (i in 0 until arr.length()) {
                val record = arr.optJSONObject(i) ?: continue
                // Reject only the bad history record, preserving the rest of the user's data.
                val item = try {
                    StoreInputs.history(record, record.optLong("updatedAt", 0L))
                } catch (_: IllegalArgumentException) {
                    continue
                }
                db.history.add(item)
            }
        }
        o.optJSONArray("liveFavorites")?.let { arr ->
            for (i in 0 until arr.length()) db.liveFavorites.add(LiveFavorite.fromJson(arr.getJSONObject(i)))
        }
        o.optJSONObject("liveCache")?.let { cache ->
            cache.keys().forEach { key ->
                val entry = cache.optJSONObject(key) ?: return@forEach
                val channels = mutableListOf<LiveChannel>()
                entry.optJSONArray("channels")?.let { arr ->
                    for (i in 0 until arr.length()) channels.add(LiveChannel.fromJson(arr.getJSONObject(i)))
                }
                val localNetworkOrigin = entry.optString("localNetworkOrigin", "").ifBlank { null }
                db.liveCache[key] = LiveCacheEntry(
                    channels,
                    entry.optLong("updatedAt", 0L),
                    localNetworkOrigin,
                    entry.optLong("authorizationRevision", 0L).coerceAtLeast(0L)
                )
            }
        }
        o.optJSONObject("inlineChannels")?.let { inline ->
            inline.keys().forEach { key ->
                val arr = inline.optJSONArray(key) ?: return@forEach
                db.inlineChannels[key] = (0 until arr.length()).map {
                    LiveChannel.fromJson(arr.getJSONObject(it))
                }
            }
        }
        migrateInlineChannels(db)

        // 版本升级：只补「比用户数据版本新」的默认源（按 API 去重）
        db.defaultsVersion = migrateDefaults(db.sources, db.defaultsVersion)
        db.liveDefaultsVersion = migrateLiveDefaults(db.liveSources, db.liveDefaultsVersion)
        return db
    }

    private fun serialize(db: Db): JSONObject = JSONObject().apply {
        require(db.settings.videoCacheMaxMb in AppSettings.MIN_VIDEO_CACHE_MB..AppSettings.MAX_VIDEO_CACHE_MB) {
            "视频缓存磁盘额度必须为 ${AppSettings.MIN_VIDEO_CACHE_MB} 至 ${AppSettings.MAX_VIDEO_CACHE_MB} MiB 的整数"
        }
        put("sources", JSONArray().apply {
            db.sources.forEach {
                require(isValidSourceProvider(it)) { "点播源类型或线路配置无效" }
                put(it.toJson())
            }
        })
        put("liveSources", JSONArray().apply { db.liveSources.forEach { put(it.toJson()) } })
        put("favorites", JSONArray().apply { db.favorites.forEach { put(it.toJson()) } })
        put("history", JSONArray().apply { db.history.forEach { put(it.toJson()) } })
        put("liveFavorites", JSONArray().apply { db.liveFavorites.forEach { put(it.toJson()) } })
        put("settings", db.settings.toJson())
        put("liveCache", JSONObject().apply {
            db.liveCache.forEach { (key, entry) ->
                put(key, JSONObject().apply {
                    put("channels", JSONArray().apply { entry.channels.forEach { put(it.toJson()) } })
                    put("updatedAt", entry.updatedAt)
                    entry.localNetworkOrigin?.let { put("localNetworkOrigin", it) }
                    put("authorizationRevision", entry.authorizationRevision)
                })
            }
        })
        put("inlineChannels", JSONObject().apply {
            db.inlineChannels.forEach { (key, channels) ->
                put(key, JSONArray().apply { channels.forEach { put(it.toJson()) } })
            }
        })
        put("defaultsVersion", db.defaultsVersion)
        put("liveDefaultsVersion", db.liveDefaultsVersion)
    }

    companion object {
        private const val CURRENT_DEFAULTS_VERSION = 4
        private const val CURRENT_LIVE_DEFAULTS_VERSION = 1
        private const val BUILTIN_LIVE_SOURCE_ID = "builtin-live"
        private const val HOME_CACHE_MAX_AGE = 24 * 60 * 60 * 1000L
        private const val HOME_CACHE_FRESH_AGE = 10 * 60 * 1000L

        private data class DefaultSource(val name: String, val api: String, val introducedIn: Int)

        internal fun isValidSourceProvider(source: SourceConfig): Boolean {
            if (source.provider != null && source.provider !in listOf("cms", "dyxia")) return false
            if (source.provider != "dyxia") {
                return source.preferredRouteId == null && source.routeLogic == null &&
                    source.routeCache == null && source.routeName == null
            }
            return source.api.isEmpty() && !source.allowLocalNetwork && source.headers == null &&
                (source.preferredRouteId == null || SourceConfig.isValidRouteId(source.preferredRouteId)) &&
                (source.routeLogic == null || SourceConfig.isValidRouteOrigin(source.routeLogic)) &&
                (source.routeCache == null || SourceConfig.isValidRouteOrigin(source.routeCache)) &&
                (source.routeName == null || SourceConfig.isValidRouteName(source.routeName))
        }

        internal fun readSource(record: JSONObject): SourceConfig? {
            if (record.has("provider") && record.opt("provider") !in listOf("cms", "dyxia")) return null
            val dyxia = record.opt("provider") == "dyxia"
            val routeFields = listOf("preferredRouteId", "routeLogic", "routeCache", "routeName")
            if (!dyxia && routeFields.any { record.has(it) }) return null
            for (field in routeFields) {
                if (!record.has(field)) continue
                val value = record.opt(field)
                if (value !is String) return null
                val valid = when (field) {
                    "preferredRouteId" -> SourceConfig.isValidRouteId(value)
                    "routeName" -> SourceConfig.isValidRouteName(value)
                    else -> SourceConfig.isValidRouteOrigin(value)
                }
                if (!valid) return null
            }
            if (dyxia &&
                (record.opt("api") != "" || record.opt("allowLocalNetwork") == true ||
                    (record.has("headers") && !record.isNull("headers")))) return null
            val source = SourceConfig.fromJson(record)
            return source.takeIf { isValidSourceProvider(it) }
        }

        /**
         * 内置默认源（与桌面端 v4 一致）。
         * 2026-11 实测（25 个候选源 × 8 部片，单连接吞吐 ÷ 实际码率）：
         * 选源标准是「可播率高 + 最差倍数 > 2 + 卡片数 0」，而不是只看峰值速度。
         */
        private val DEFAULT_SOURCES = listOf(
            DefaultSource("非凡API", "https://cj.ffzyapi.com/api.php/provide/vod", 1),
            DefaultSource("光速资源", "https://api.guangsuapi.com/api.php/provide/vod", 2),
            DefaultSource("魔都资源", "https://www.mdzyapi.com/api.php/provide/vod", 2),
            DefaultSource("创享资源", "https://ys.cxkjg.cn/api/provide/vod", 3),
            // v4：2026-11 横评胜出——全程 0 卡片的稳定源
            DefaultSource("速播资源", "https://subocaiji.com/api.php/provide/vod", 4),
            DefaultSource("新浪资源", "https://api.xinlangapi.com/xinlangapi.php/provide/vod", 4)
        )

        /** 自动停用的失效默认源（累计列表）：API 不可达或播放地址大面积 404 */
        private val RETIRED_DEFAULT_APIS = listOf(
            "https://cj.lziapi.com/api.php/provide/vod",
            "https://bfzyapi.com/api.php/provide/vod",
            "https://www.hongniuzy2.com/api.php/provide/vod",
            "https://ikunzyapi.com/api.php/provide/vod"
        )

        /**
         * 版本迁移（纯函数，可单测）：补齐新增默认源、停用失效默认源。
         * @return 迁移后的 defaultsVersion
         */
        internal fun migrateDefaults(sources: MutableList<SourceConfig>, currentVersion: Int): Int {
            if (currentVersion >= CURRENT_DEFAULTS_VERSION) return currentVersion
            // RETIRED_DEFAULT_APIS 是累计列表，任何跨版本升级都统一应用一次
            val retired = RETIRED_DEFAULT_APIS.map { it.lowercase() }.toSet()
            for (i in sources.indices) {
                val s = sources[i]
                if (retired.contains(s.api.lowercase())) sources[i] = s.copy(enabled = false)
            }
            val existing = sources.map { it.api.lowercase() }.toMutableSet()
            for (def in DEFAULT_SOURCES) {
                if (def.introducedIn > currentVersion && !existing.contains(def.api.lowercase())) {
                    sources.add(
                        SourceConfig(
                            id = UUID.randomUUID().toString(),
                            name = def.name,
                            api = def.api,
                            enabled = true,
                            createdAt = System.currentTimeMillis()
                        )
                    )
                    existing.add(def.api.lowercase())
                }
            }
            return CURRENT_DEFAULTS_VERSION
        }

        /** 内置直播源迁移：只补一次，用户删除后版本号已推进，不会被反复加回 */
        internal fun migrateLiveDefaults(
            liveSources: MutableList<LiveSourceConfig>,
            currentVersion: Int
        ): Int {
            if (currentVersion >= CURRENT_LIVE_DEFAULTS_VERSION) return currentVersion
            if (liveSources.none { it.url == BuiltinLive.URL }) {
                liveSources.add(
                    0,
                    LiveSourceConfig(
                        id = BUILTIN_LIVE_SOURCE_ID,
                        name = BuiltinLive.NAME,
                        url = BuiltinLive.URL,
                        enabled = true,
                        createdAt = System.currentTimeMillis()
                    )
                )
            }
            return CURRENT_LIVE_DEFAULTS_VERSION
        }

        /** Preserve source/channel IDs, including disabled inline sources. Existing user data wins. */
        internal fun migrateInlineChannels(db: Db) {
            for (source in db.liveSources) {
                if (source.url.isNotBlank()) continue
                val cached = db.liveCache.remove(source.id) ?: continue
                if (!db.inlineChannels.containsKey(source.id)) {
                    db.inlineChannels[source.id] = cached.channels.toList()
                }
            }
        }

        internal fun updateLiveSource(
            db: Db,
            id: String,
            update: (LiveSourceConfig) -> LiveSourceConfig
        ): LiveSourceConfig? {
            val index = db.liveSources.indexOfFirst { it.id == id }
            if (index == -1) return null
            val old = db.liveSources[index]
            val updated = update(old)
            db.liveSources[index] = updated
            if (!updated.enabled || updated.url != old.url || updated.headers != old.headers ||
                updated.allowLocalNetwork != old.allowLocalNetwork ||
                updated.authorizationRevision != old.authorizationRevision) {
                db.liveCache.remove(id)
            }
            return updated
        }

        /** Shared history policy; invoke inside a transaction when working with a Store. */
        internal fun upsertHistory(db: Db, item: HistoryItem): Boolean {
            if (!db.settings.rememberProgress || !StoreInputs.isValidHistory(item)) return false
            db.history.removeAll { it.key == item.key }
            db.history.add(0, item)
            while (db.history.size > 200) db.history.removeAt(db.history.lastIndex)
            return true
        }

        internal fun saveProgress(db: Db, item: HistoryItem, live: Boolean = false): Boolean {
            if (live || !item.position.isFinite() || item.position < 1) return false
            return upsertHistory(db, item)
        }
    }
}
