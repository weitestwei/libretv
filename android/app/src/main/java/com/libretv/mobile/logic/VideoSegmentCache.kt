package com.libretv.mobile.logic

import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** Process-wide cache management. Pass the application's cacheDir, including from Bridge. */
object VideoCacheRegistry {
    private val caches = LinkedHashMap<String, VideoSegmentCache>()

    @Synchronized
    fun get(cacheDir: File, maxBytes: Long = VideoSegmentCache.DEFAULT_MAX_BYTES): VideoSegmentCache {
        val directory = File(cacheDir, "video-segments-v1")
        return caches.getOrPut(directory.canonicalPath) { VideoSegmentCache(directory, maxBytes) }
            .also { it.maxBytes = maxBytes.coerceAtLeast(1L) }
    }

    @Synchronized
    fun stats(cacheDir: File): Map<String, Any> = cacheForManagement(cacheDir).stats()

    fun clearAll(cacheDir: File): Map<String, Any> {
        val cache = synchronized(this) { cacheForManagement(cacheDir) }
        cache.clearAll()
        return cache.stats()
    }

    private fun cacheForManagement(cacheDir: File): VideoSegmentCache {
        val directory = File(cacheDir, "video-segments-v1")
        return caches.getOrPut(directory.canonicalPath) { VideoSegmentCache(directory) }
    }
}

class VideoCacheSpaceException : IOException("视频缓存空间不足")

/**
 * Complete resources are published by a same-directory rename. Partial resources are shared spools,
 * never cache hits. Keys contain a playback owner and authorization revision, not just a URL.
 * No URL, credential, or grant is persisted. Old process files can only be reclaimed, never served.
 */
class VideoSegmentCache(
    private val directory: File,
    maxBytes: Long = DEFAULT_MAX_BYTES,
    private val reserveBytes: Long = DEFAULT_RESERVE_BYTES,
    private val usableSpace: () -> Long = { directory.usableSpace },
    private val noProgressTimeoutMs: Long = 15_000L
) {
    companion object {
        const val DEFAULT_MAX_BYTES = 4L * 1024 * 1024 * 1024
        const val DEFAULT_RESERVE_BYTES = 512L * 1024 * 1024
        private const val LIVE_BUFFER_BYTES = 256 * 1024
    }

    interface Playback : Closeable {
        val length: Long
        val finalUrl: String?
        val headers: Map<String, List<String>>
        fun awaitResponse()
        fun seekTo(position: Long)
        fun read(buffer: ByteArray, offset: Int, length: Int): Int
    }

    private data class Entry(
        val key: String,
        val file: File,
        val size: Long,
        var reclaimable: Boolean,
        var readers: Int = 0,
        var accessed: Long = System.nanoTime()
    )

    private val lock = java.lang.Object()
    private val entries = LinkedHashMap<String, Entry>()
    private val downloads = LinkedHashSet<Download>()
    private val clearListeners = LinkedHashSet<() -> Unit>()
    private var epoch = 0L
    private var bytes = 0L
    private var partialBytes = 0L
    @Volatile var spaceLimited = false
        private set
    @Volatile var maxBytes: Long = maxBytes.coerceAtLeast(1L)

    init {
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("无法创建视频缓存目录")
        directory.listFiles()?.forEach { file ->
            when {
                file.name.endsWith(".part") -> file.delete()
                file.isFile && file.name.matches(Regex("[a-f0-9]{64}\\.seg")) -> {
                    // A previous process has no surviving media-session authorization.
                    val key = "orphan:${file.name}"
                    entries[key] = Entry(key, file, file.length(), reclaimable = true)
                    bytes += file.length()
                }
            }
        }
    }

    fun contains(key: String): Boolean {
        // isFile 是文件系统查询，放锁外；锁内只取 File 引用快照。
        val file = synchronized(lock) { entries[key]?.file }
        return file?.isFile == true
    }

    fun open(key: String, allowed: () -> Boolean): Playback? = synchronized(lock) {
        val entry = entries[key] ?: return@synchronized null
        if (!allowed() || !entry.file.isFile) return@synchronized null
        val stream = entry.file.inputStream()
        val openedEpoch = epoch
        entry.readers++
        entry.accessed = System.nanoTime()
        object : Playback {
            private var closed = false
            override val length = entry.size
            override val finalUrl: String? = null
            override val headers: Map<String, List<String>> = emptyMap()
            override fun awaitResponse() = Unit
            override fun seekTo(position: Long) = synchronized(lock) {
                if (position < 0L || position > entry.size) throw IOException("分片读取位置越界")
                stream.channel.position(position)
                Unit
            }
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int = synchronized(lock) {
                if (closed || epoch != openedEpoch || !allowed()) throw IOException("视频缓存会话已失效")
                if (length == 0) 0 else stream.read(buffer, offset, length)
            }
            override fun close() = synchronized(lock) {
                if (!closed) {
                    closed = true
                    stream.close()
                    entry.readers--
                    if (epoch != openedEpoch) entry.file.delete()
                }
            }
        }
    }

    fun begin(key: String, allowed: () -> Boolean, cancel: () -> Unit): Download = synchronized(lock) {
        if (!allowed()) throw IOException("视频缓存会话已失效")
        val hash = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        val temp = File.createTempFile("$hash-", ".part", directory)
        Download(key, temp, File(directory, "$hash.seg"), epoch, allowed, cancel).also { downloads.add(it) }
    }

    fun markReclaimable(key: String, reclaimable: Boolean = true) = synchronized(lock) {
        entries[key]?.reclaimable = reclaimable
    }

    fun releaseOwner(prefix: String) = synchronized(lock) {
        entries.values.filter { it.key.startsWith(prefix) }.forEach { it.reclaimable = true }
    }

    fun resumeIfPossible(): Boolean = synchronized(lock) {
        if (spaceLimited && ensureSpaceLocked(64 * 1024L)) spaceLimited = false
        !spaceLimited
    }

    fun stats(): Map<String, Any> = synchronized(lock) {
        mapOf(
            "bytes" to bytes, "files" to entries.size, "inflightBytes" to partialBytes,
            "inflight" to downloads.size, "maxBytes" to maxBytes,
            "reserveBytes" to reserveBytes, "spaceLimited" to spaceLimited
        )
    }

    fun addClearListener(listener: () -> Unit): Closeable {
        synchronized(lock) { clearListeners.add(listener) }
        return Closeable { synchronized(lock) { clearListeners.remove(listener) } }
    }

    /** Invalidate first; callbacks are deliberately run without the cache lock. */
    fun clearAll() {
        val callbacks = synchronized(lock) {
            epoch++
            val active = downloads.toList()
            active.forEach { it.failLocked(IOException("视频缓存已清理")) }
            entries.values.forEach { it.file.delete() }
            entries.clear()
            bytes = 0L
            spaceLimited = false
            lock.notifyAll()
            clearListeners.toList() + active.map { it.cancel }
        }
        callbacks.forEach { try { it() } catch (_: Exception) { /* Cancel every writer. */ } }
    }

    private fun ensureSpaceLocked(additional: Long): Boolean {
        fun enough() = bytes + partialBytes + additional <= maxBytes &&
            usableSpace() - additional >= reserveBytes
        if (enough()) return true
        val candidates = entries.values.filter { it.reclaimable && it.readers == 0 }.sortedBy { it.accessed }
        for (entry in candidates) {
            if (entry.file.delete() || !entry.file.exists()) {
                entries.remove(entry.key)
                bytes -= entry.size
            }
            if (enough()) return true
        }
        return false
    }

    inner class Download internal constructor(
        private val key: String,
        private var file: File,
        private val destination: File,
        private val openedEpoch: Long,
        private val allowed: () -> Boolean,
        internal val cancel: () -> Unit
    ) {
        private var output: RandomAccessFile? = RandomAccessFile(file, "rw")
        private var received = 0L
        private var diskBytes = 0L
        private var expectedLength = -1L
        private var responseUrl: String? = null
        private var responseHeaders: Map<String, List<String>> = emptyMap()
        private var done = false
        private var committed = false
        private var failure: IOException? = null
        private var volatileTail: ByteArray? = null
        private var tailStart = 0L
        private val readers = LinkedHashSet<Reader>()
        // 细粒度锁：此 Download 一个串行域。同文件 append 写 / Reader 磁盘读 / complete 的
        // sync+rename 都在此锁内执行（仍保证同文件顺序），但不再持有全局 lock。
        // 不同 Download 各有独立 fileLock，可真正并行。全局 lock 只保护元数据。
        private val fileLock = java.lang.Object()
        // 根因说明：正常 append 与 Reader 磁盘 read 不再共用全局锁，而是各自在本文件
        // fileLock 域内（同文件串行、不同文件并行）；全局 lock 只护 received/done 等元数据计数。

        val isComplete: Boolean get() = synchronized(lock) { committed }
        val readerCount: Int get() = synchronized(lock) { readers.size }

        fun response(url: String, headers: Map<String, List<String>>, length: Long) = synchronized(lock) {
            checkActiveLocked()
            responseUrl = url
            responseHeaders = headers
            expectedLength = length
            lock.notifyAll()
        }

        fun open(): Playback = synchronized(lock) {
            checkActiveLocked(allowDone = true)
            // A position retry may only need the retained suffix. Let it attach and seek before
            // reading; seekTo/read still reject any bytes already discarded from the live tail.
            Reader().also { readers.add(it) }
        }

        fun append(buffer: ByteArray, offset: Int, length: Int) {
            // 决策（与 report 一致）：全局锁内只登记配额/区间并校验状态；真正的 write 在
            // fileLock 内执行。不同 Download 并行写；同一 Download 的 append 串行保序
            // （fileLock 互斥）。Reader 磁盘读同样走 fileLock，故读写不裸奔竞态。
            var consumed = 0
            synchronized(lock) {
                checkActiveLocked()
                if (volatileTail == null && !ensureSpaceLocked(length.toLong())) {
                    spaceLimited = true
                    // Playback must survive a full disk without restarting the HTTP request. Only
                    // its unread tail uses RAM, bounded to 256 KiB with reader backpressure.
                    if (readers.isEmpty()) throw VideoCacheSpaceException()
                    volatileTail = ByteArray(LIVE_BUFFER_BYTES)
                    tailStart = diskBytes
                }
                if (volatileTail == null) {
                    // 锁外写：先在 fileLock 内落盘，再回全局锁更新计数（区间已预留）。
                    synchronized(fileLock) {
                        checkActiveLocked()
                        output!!.seek(diskBytes)
                        output!!.write(buffer, offset, length)
                    }
                    diskBytes += length
                    partialBytes += length
                    received += length
                    lock.notifyAll()
                    return
                }
                var deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(noProgressTimeoutMs)
                while (consumed < length) {
                    checkActiveLocked()
                    if (readers.isEmpty()) throw VideoCacheSpaceException()
                    val oldest = readers.minOf { it.position }.coerceIn(diskBytes, received)
                    if (oldest > tailStart) {
                        tailStart = oldest
                        deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(noProgressTimeoutMs)
                    }
                    val free = LIVE_BUFFER_BYTES - (received - tailStart).toInt()
                    if (free == 0) {
                        awaitLocked(deadline)
                        continue
                    }
                    val ringOffset = (received % LIVE_BUFFER_BYTES).toInt()
                    val count = minOf(length - consumed, free, LIVE_BUFFER_BYTES - ringOffset)
                    System.arraycopy(buffer, offset + consumed, volatileTail!!, ringOffset, count)
                    received += count
                    consumed += count
                    lock.notifyAll()
                }
            }
        }

        fun complete(): Boolean {
            // 预检在全局锁内（元数据），fd.sync + rename 在 fileLock 内（同文件串行域），
            // 最后回全局锁提交索引。原子性不变：sync 后 rename，rename 失败抛异常不登记。
            var targetSize = 0L
            var useTail = false
            synchronized(lock) {
                checkActiveLocked()
                if (received == 0L || (expectedLength >= 0L && received != expectedLength)) {
                    throw IOException("分片未完整下载")
                }
                targetSize = received
                useTail = volatileTail != null
            }
            if (!useTail) {
                synchronized(fileLock) {
                    synchronized(lock) { checkActiveLocked() }
                    output!!.fd.sync()
                    output!!.close()
                    output = null
                    // Both paths are in one directory. renameTo is atomic on Android (including API 24).
                    if (!file.renameTo(destination)) throw IOException("视频缓存原子提交失败")
                    // 同步更新 file 变量（在 fileLock 内）：Reader 在 fileLock 内抓路径才一致，
                    // 否则会抓到已改名的 .part 路径而 FileNotFound。
                    synchronized(lock) { file = destination }
                }
            }
            return synchronized(lock) {
                checkActiveLocked(allowDone = true)
                if (!useTail) {
                    file = destination
                    entries.remove(key)?.let { bytes -= it.size }
                    entries[key] = Entry(key, destination, targetSize, reclaimable = false, readers = readers.size)
                    partialBytes -= diskBytes
                    bytes += targetSize
                    committed = true
                }
                done = true
                downloads.remove(this)
                cleanTemporaryLocked()
                lock.notifyAll()
                committed
            }
        }

        fun fail(error: IOException) = synchronized(lock) { failLocked(error) }

        internal fun failLocked(error: IOException) {
            if (done) return
            failure = error
            done = true
            downloads.remove(this)
            cleanTemporaryLocked()
            lock.notifyAll()
        }

        private fun checkActiveLocked(allowDone: Boolean = false) {
            if (openedEpoch != epoch || !allowed()) throw IOException("视频缓存会话已失效")
            failure?.let { throw it }
            if (done && !allowDone) throw IOException("分片下载已结束")
        }

        private fun cleanTemporaryLocked() {
            if (committed || readers.isNotEmpty()) return
            output?.close()
            output = null
            if (file.delete() || !file.exists()) {
                partialBytes -= diskBytes
                diskBytes = 0L
            }
        }

        private inner class Reader : Playback {
            var position = 0L
            private var closed = false
            override val length: Long get() = synchronized(lock) { expectedLength }
            override val finalUrl: String? get() = synchronized(lock) { responseUrl }
            override val headers: Map<String, List<String>> get() = synchronized(lock) { responseHeaders }

            override fun seekTo(position: Long) = synchronized(lock) {
                if (position < 0L || (expectedLength >= 0L && position > expectedLength) ||
                    (volatileTail != null && position >= diskBytes && position < tailStart)) {
                    throw IOException("分片读取位置越界")
                }
                this.position = position
                lock.notifyAll()
            }

            override fun awaitResponse() = synchronized(lock) {
                val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(noProgressTimeoutMs)
                while (responseUrl == null) {
                    checkActiveLocked(allowDone = true)
                    if (done) throw IOException("分片未收到响应")
                    awaitLocked(deadline)
                }
            }

            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (length == 0) return 0
                var deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(noProgressTimeoutMs)
                var observed = 0L
                while (true) {
                    var diskCount = 0
                    var readPos = 0L
                    val snapshot: Any = synchronized(lock) {
                        if (closed) throw IOException("分片读取已关闭")
                        checkActiveLocked(allowDone = true)
                        val available = received - position
                        if (available <= 0) {
                            if (done) return@synchronized -1
                            if (received != observed) {
                                observed = received
                                deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(noProgressTimeoutMs)
                            }
                            awaitLocked(deadline)
                            return@synchronized 0
                        }
                        if (position < diskBytes) {
                            // 磁盘段快照：位置+可读长度+文件对象，真正 readFully 在锁外/fileLock 内。
                            readPos = position
                            diskCount = minOf(length.toLong(), available, diskBytes - position).toInt()
                            Pair(output, diskCount)
                        } else {
                            if (position < tailStart) throw IOException("分片流已被消费")
                            val count = minOf(length.toLong(), available).toInt()
                            val ringOffset = (position % LIVE_BUFFER_BYTES).toInt()
                            val ringCount = minOf(count, LIVE_BUFFER_BYTES - ringOffset)
                            val copy = ByteArray(ringCount)
                            System.arraycopy(volatileTail!!, ringOffset, copy, 0, ringCount)
                            readPos = position
                            copy
                        }
                    }
                    when (snapshot) {
                        is Int -> if (snapshot == -1) return -1
                        is ByteArray -> {
                            System.arraycopy(snapshot, 0, buffer, offset, snapshot.size)
                            synchronized(lock) {
                                if (closed) throw IOException("分片读取已关闭")
                                checkActiveLocked(allowDone = true)
                                position = readPos + snapshot.size
                                lock.notifyAll()
                            }
                            return snapshot.size
                        }
                        is Pair<*, *> -> {
                            // 共享 RandomAccessFile 的文件指针会与 append 的 seek 竞态：
                            // 锁外一律开独立只读 RandomAccessFile（甚至给 committed 后的
                            // destination），不把共享 writer 句柄带出全局锁。
                            val read = synchronized(fileLock) {
                                // 路径在 fileLock 内抓：complete 的 rename 也在本锁内，
                                // 故抓到的路径此刻必存在（rename 前 .part / rename 后 .seg）。
                                val readFile = synchronized(lock) { file }
                                RandomAccessFile(readFile, "r").use { input ->
                                    input.seek(readPos)
                                    input.readFully(buffer, offset, diskCount)
                                }
                                diskCount
                            }
                            synchronized(lock) {
                                if (closed) throw IOException("分片读取已关闭")
                                checkActiveLocked(allowDone = true)
                                position = readPos + read
                                lock.notifyAll()
                            }
                            return read
                        }
                    }
                }
                @Suppress("UNREACHABLE_CODE") return -1
            }

            override fun close() = synchronized(lock) {
                if (!closed) {
                    closed = true
                    readers.remove(this)
                    if (committed) entries[key]?.let { it.readers-- }
                    if (done) cleanTemporaryLocked()
                    lock.notifyAll()
                }
            }
        }
    }

    private fun awaitLocked(deadline: Long) {
        val remaining = deadline - System.nanoTime()
        if (remaining <= 0L) throw InterruptedIOException("分片读取长时间无进展")
        try {
            lock.wait(minOf(250L, TimeUnit.NANOSECONDS.toMillis(remaining).coerceAtLeast(1L)))
        } catch (interrupted: InterruptedException) {
            Thread.currentThread().interrupt()
            throw InterruptedIOException("分片读取已取消")
        }
    }
}
