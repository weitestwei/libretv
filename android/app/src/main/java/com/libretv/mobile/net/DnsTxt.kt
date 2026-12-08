package com.libretv.mobile.net

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.Locale

/** Bounded DNS wire-format TXT messages for the standard HTTPS resolver endpoint. */
internal object DnsTxt {
    private const val MAX_BYTES = 65_535
    private const val MAX_RECORDS = 256

    fun query(domain: String): ByteArray {
        val output = ByteArrayOutputStream()
        // DoH uses ID zero for cacheability; request one recursive IN/TXT question.
        output.write(byteArrayOf(0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0))
        require(domain.length in 1..253)
        for (label in domain.split('.')) {
            require(label.length in 1..63 && label.all { it.isLetterOrDigit() && it.code < 128 || it == '-' })
            output.write(label.length)
            output.write(label.toByteArray(Charsets.US_ASCII))
        }
        output.write(byteArrayOf(0, 0, 16, 0, 1))
        return output.toByteArray()
    }

    fun records(bytes: ByteArray, domain: String): List<List<String>> {
        require(bytes.size in 12..MAX_BYTES) { "DNS 响应长度无效" }
        val reader = Reader(bytes)
        require(reader.u16() == 0) { "DNS 响应 ID 无效" }
        val flags = reader.u16()
        require(flags and 0x8000 != 0 && flags and 0x7a0f == 0) { "DNS 响应状态无效" }
        require(reader.u16() == 1) { "DNS 问题数量无效" }
        val answers = reader.u16()
        val authorities = reader.u16()
        val additional = reader.u16()
        val total = answers + authorities + additional
        require(total <= MAX_RECORDS) { "DNS 记录过多" }
        require(reader.name() == domain.lowercase(Locale.ROOT) && reader.u16() == 16 && reader.u16() == 1) {
            "DNS 响应问题不匹配"
        }
        val records = mutableListOf<Pair<String, List<String>>>()
        val aliases = mutableListOf<Pair<String, String>>()
        repeat(total) { index ->
            val owner = reader.name()
            val type = reader.u16()
            val recordClass = reader.u16()
            reader.skip(4) // TTL is not used: discoveries are refreshed explicitly.
            val length = reader.u16()
            val end = reader.position + length
            require(end <= bytes.size) { "DNS 记录长度无效" }
            if (index < answers && recordClass == 1 && type == 16) {
                val chunks = mutableListOf<String>()
                while (reader.position < end) {
                    val chunkLength = reader.u8()
                    require(reader.position + chunkLength <= end) { "TXT 片段长度无效" }
                    chunks += reader.text(chunkLength)
                    require(chunks.size <= DyxiaDiscovery.MAX_TXT_CHUNKS) { "TXT 片段过多" }
                }
                require(length <= DyxiaDiscovery.MAX_TXT_VALUE_LENGTH) { "TXT 内容超限" }
                records += owner to chunks
            } else if (index < answers && recordClass == 1 && type == 5) {
                aliases += owner to reader.name()
                require(reader.position == end) { "CNAME 记录长度无效" }
            }
            reader.position = end
        }
        require(reader.position == bytes.size) { "DNS 响应包含多余数据" }
        val names = mutableSetOf(domain.lowercase(Locale.ROOT))
        repeat(aliases.size) {
            for ((owner, target) in aliases) if (owner in names) names += target
        }
        return records.filter { it.first in names }.map { it.second }
    }

    private class Reader(private val bytes: ByteArray) {
        var position = 0

        fun u8(): Int {
            require(position < bytes.size) { "DNS 响应被截断" }
            return bytes[position++].toInt() and 255
        }

        fun u16(): Int = (u8() shl 8) or u8()

        fun skip(count: Int) {
            require(count >= 0 && position + count <= bytes.size) { "DNS 响应被截断" }
            position += count
        }

        fun text(count: Int): String {
            require(position + count <= bytes.size) { "DNS 响应被截断" }
            val value = Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes, position, count)).toString()
            position += count
            return value
        }

        fun name(): String {
            val labels = mutableListOf<String>()
            val visited = mutableSetOf<Int>()
            var cursor = position
            var next: Int? = null
            var nameLength = 0
            while (true) {
                require(cursor < bytes.size && visited.add(cursor) && visited.size <= 128) { "DNS 名称压缩无效" }
                val length = bytes[cursor++].toInt() and 255
                if (length and 0xc0 == 0xc0) {
                    require(cursor < bytes.size) { "DNS 名称被截断" }
                    val target = ((length and 0x3f) shl 8) or (bytes[cursor++].toInt() and 255)
                    if (next == null) next = cursor
                    cursor = target
                } else {
                    require(length <= 63 && cursor + length <= bytes.size) { "DNS 名称无效" }
                    if (length == 0) {
                        position = next ?: cursor
                        return labels.joinToString(".").lowercase(Locale.ROOT)
                    }
                    val label = bytes.copyOfRange(cursor, cursor + length)
                    require(label.all { (it.toInt() and 255) in 33..126 && it != '.'.code.toByte() }) { "DNS 标签无效" }
                    labels += String(label, Charsets.US_ASCII)
                    cursor += length
                    nameLength += length + 1
                    require(nameLength <= 254) { "DNS 名称过长" }
                }
            }
        }
    }
}
