package com.libretv.mobile.logic

import com.libretv.mobile.model.VodItem
import org.json.JSONArray
import org.json.JSONObject

/**
 * 跨源聚合 —— 与桌面端 src/main/aggregator.ts 保持等价。
 * 同名影片合并为一张卡片，来源可切换。
 */
object Aggregator {

    /** 标题归一化：去括号、季/部序号、符号空格，全角转半角 */
    fun normalizeTitle(name: String): String {
        if (name.isEmpty()) return ""
        var s = java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFKC)
        s = s.replace(Regex("[（(【\\[][^）)】\\]]*[）)】\\]]"), "")
        s = s.replace(Regex("第[一二三四五六七八九十百零\\d]+[季部篇]"), "")
        s = s.replace(Regex("[\\s\\u3000·・:：\\-—_!！?？,，.。'\"“”‘’|丨~～]+"), "")
        return s.lowercase()
    }

    /**
     * 输入各源搜索结果（每项含 sourceId/sourceName/api/items/error/tookMs），
     * 输出聚合成卡片数组的 JSON。
     */
    fun aggregateResults(results: JSONArray): JSONArray {
        data class SourceRef(
            val sourceId: String,
            val sourceName: String,
            val api: String,
            val vod: JSONObject
        )

        class Card(
            val key: String,
            var name: String,
            var year: String?,
            var pic: String?,
            var typeName: String?,
            var remarks: String?,
            val sources: MutableList<SourceRef> = mutableListOf()
        )

        val map = LinkedHashMap<String, Card>()

        for (ri in 0 until results.length()) {
            val r = results.optJSONObject(ri) ?: continue
            val sourceId = r.optString("sourceId")
            val sourceName = r.optString("sourceName")
            val api = r.optString("api")
            val items = r.optJSONArray("items") ?: continue
            for (ii in 0 until items.length()) {
                val o = items.optJSONObject(ii) ?: continue
                val vod = VodItem.fromJson(o)
                val key = normalizeTitle(vod.vodName)
                if (key.isEmpty()) continue
                val card = map.getOrPut(key) {
                    Card(
                        key = key,
                        name = vod.vodName,
                        year = vod.year,
                        pic = pickPic(vod.pic),
                        typeName = vod.typeName,
                        remarks = vod.remarks
                    )
                }
                if (card.pic == null) card.pic = pickPic(vod.pic)
                if (card.year == null) card.year = vod.year
                if (card.remarks == null) card.remarks = vod.remarks
                // 同一源内同名去重（只保留第一个）
                if (card.sources.none { it.sourceId == sourceId }) {
                    card.sources.add(SourceRef(sourceId, sourceName, api, o))
                }
            }
        }

        val out = JSONArray()
        for (card in map.values) {
            val sourcesArr = JSONArray()
            for (src in card.sources) {
                sourcesArr.put(JSONObject().apply {
                    put("sourceId", src.sourceId)
                    put("sourceName", src.sourceName)
                    put("api", src.api)
                    put("vod", src.vod)
                })
            }
            out.put(JSONObject().apply {
                put("key", card.key)
                put("name", card.name)
                card.year?.let { put("year", it) }
                card.pic?.let { put("pic", it) }
                card.typeName?.let { put("typeName", it) }
                card.remarks?.let { put("remarks", it) }
                put("sources", sourcesArr)
            })
        }
        return out
    }

    private fun pickPic(pic: String?): String? {
        val trimmed = pic?.trim() ?: return null
        if (trimmed.isEmpty()) return null
        if (trimmed.startsWith("//")) return "https:$trimmed"
        return trimmed
    }
}
