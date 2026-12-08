package com.libretv.mobile.logic

import com.libretv.mobile.net.CmsClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CatalogTest {

    private val classes = listOf(
        CmsClient.CmsClass("1", "动作片"),
        CmsClient.CmsClass("2", "喜剧片"),
        CmsClient.CmsClass("3", "国产剧"),
        CmsClient.CmsClass("4", "综艺"),
        CmsClient.CmsClass("5", "日本动漫"),
        CmsClient.CmsClass("6", "纪录片")
    )

    @Test
    fun `电影分类匹配片类并排除纪录片`() {
        assertEquals("1", Catalog.matchTypeId(classes, "movie"))
    }

    @Test
    fun `剧集分类不会误匹配喜剧片`() {
        assertEquals("3", Catalog.matchTypeId(classes, "tv"))
    }

    @Test
    fun `综艺动漫纪录片分类`() {
        assertEquals("4", Catalog.matchTypeId(classes, "variety"))
        assertEquals("5", Catalog.matchTypeId(classes, "anime"))
        assertEquals("6", Catalog.matchTypeId(classes, "doc"))
    }

    @Test
    fun `最新不使用分类参数`() {
        assertNull(Catalog.matchTypeId(classes, "latest"))
    }

    @Test
    fun `解析数组形式的分类`() {
        val raw = JSONArray()
            .put(JSONObject().put("type_id", 1).put("type_name", "电影"))
            .put(JSONObject().put("type_id", "2").put("type_name", "电视剧"))
        val parsed = CmsClient.parseClasses(raw)
        assertEquals(2, parsed.size)
        assertEquals("1", parsed[0].id)
        assertEquals("电视剧", parsed[1].name)
    }

    @Test
    fun `解析对象映射并去重`() {
        val raw = JSONObject().put("1", "电影").put("2", "动漫").put("x", "电影")
        val parsed = CmsClient.parseClasses(raw)
        assertEquals(2, parsed.size)
        assertEquals("动漫", parsed[1].name)
    }
}
