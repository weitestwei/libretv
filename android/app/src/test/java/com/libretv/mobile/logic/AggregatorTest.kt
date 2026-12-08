package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Test
import org.json.JSONArray
import org.json.JSONObject

class AggregatorTest {

    @Test
    fun `normalizeTitle 去括号 季部 符号并小写`() {
        assertEquals("水饺皇后", Aggregator.normalizeTitle("水饺皇后【HD国语】"))
        assertEquals("某某", Aggregator.normalizeTitle("某某 第一季"))
        assertEquals("abc", Aggregator.normalizeTitle("A·B-C"))
    }

    @Test
    fun `aggregateResults 同名跨源合并、同源只留一个`() {
        val r = JSONArray()

        fun vod(id: String, name: String, pic: String?): JSONObject = JSONObject().apply {
            put("vod_id", id)
            put("vod_name", name)
            pic?.let { put("vod_pic", it) }
        }

        r.put(JSONObject().apply {
            put("sourceId", "s1"); put("sourceName", "源1"); put("api", "https://a")
            put("items", JSONArray().apply {
                put(vod("1", "哪吒之魔童闹海【HD】", "//img/a.jpg"))
                put(vod("2", "哪吒之魔童闹海（高清）", "//img/b.jpg"))
            })
        })
        r.put(JSONObject().apply {
            put("sourceId", "s2"); put("sourceName", "源2"); put("api", "https://b")
            put("items", JSONArray().apply { put(vod("3", "哪吒之魔童闹海【国语】", null)) })
        })

        val out = Aggregator.aggregateResults(r)
        assertEquals(1, out.length())
        val card = out.getJSONObject(0)
        assertEquals(2, card.getJSONArray("sources").length())
        assertEquals("https://img/a.jpg", card.getString("pic"))
    }
}
