package com.libretv.mobile.net

import com.libretv.mobile.logic.Catalog
import com.libretv.mobile.model.AppSettings
import com.libretv.mobile.model.SourceConfig
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Offline tests for the confirmed dyxia contract: signing, envelope decryption and field mapping. */
class DyxiaApiTest {

    private fun source(
        id: String = "probe",
        createdAt: Long = 1_700_000_000_000L,
        routeLogic: String = "https://logic.example.com"
    ) = SourceConfig(
        id = id,
        name = "电影侠线路",
        api = "",
        provider = "dyxia",
        routeLogic = routeLogic,
        createdAt = createdAt
    )

    private fun hex(value: String): ByteArray =
        ByteArray(value.length / 2) { value.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    @Test
    fun `签名对相同输入稳定且覆盖时间戳`() {
        val source = source()
        val path = "/vod/search/query"
        val rawQuery = "channelId=&k=测试&next="
        val ts = "1700000000000"
        val first = DyxiaApi.signatureForTest(source, path, rawQuery, ts)

        assertEquals("5d1fcc13a9f12c26", DyxiaApi.deviceId(source))
        assertEquals("4781e872be725ff06d7e9221a9aec9f5c5863730", first)
        assertTrue(Regex("^[0-9a-f]{40}$").matches(first))
        assertEquals(first, DyxiaApi.signatureForTest(source, path, rawQuery, ts))
        assertNotEquals(first, DyxiaApi.signatureForTest(source, path, rawQuery, "1700000000001"))
    }

    @Test
    fun `匿名会话建立后签名包含 userId`() {
        val source = source()
        val path = "/vod/search/query"
        val rawQuery = "channelId=0&k=测试&next="
        val ts = "1700000000000"
        val anonymous = DyxiaApi.signatureForTest(source, path, rawQuery, ts)
        val signedIn = DyxiaApi.signatureForTest(source, path, rawQuery, ts, "56776026")
        assertNotEquals(anonymous, signedIn)
        assertEquals(signedIn, DyxiaApi.signatureForTest(source, path, rawQuery, ts, "56776026"))
        assertTrue(Regex("^[0-9a-f]{40}$").matches(signedIn))
    }

    @Test
    fun `解密 APK 抓包得到的加密外壳`() {
        val ciphertext = hex(
            "67921c7c9a609cbbf2be9b78e891e2e2bc9509fd044df463e6067a824f921946" +
                "600e6d0b490d9f5120977a8b8af65160"
        )
        val parsed = JSONObject(DyxiaApi.decryptForTest(ciphertext))
        assertEquals(40100, parsed.getInt("code"))
        assertEquals("header error", parsed.getString("message"))
    }

    @Test
    fun `首页块映射为 VodItem 且忽略非内容块`() {
        val data = JSONObject(
            """
            {
              "blocks": [
                {
                  "_vod": "section1",
                  "header": {"title": "推荐"},
                  "data": [
                    {
                      "id": 101,
                      "url": "vod/detail?vodId=101",
                      "title": "影片A",
                      "bottomLabel": "更新至10集",
                      "labels": [{"name": "悬疑"}, {"name": "犯罪"}],
                      "channelName": "电影",
                      "summary": "简介A",
                      "year": "2025",
                      "imagePath": "https://img.example/a.jpg"
                    },
                    {"id": 102, "url": "vod/detail?vodId=102", "title": "影片B", "imagePath": "http://img.example/b.jpg"},
                    {"id": 103, "url": "vod/detail?vodId=103", "title": "相对图", "imagePath": "/img/c.jpg"},
                    {"id": 104, "url": "vod/detail?vodId=104", "bottomLabel": "无标题"},
                    {"id": 1252, "url": "article/detail?articleId=1252", "title": "文章不应出现"},
                    {"id": 1260, "title": "缺少详情链接", "imagePath": "https://img.example/d.jpg"}
                  ]
                },
                {
                  "_vod": "section2",
                  "data": [{"id": 201, "url": "vod/detail?vodId=201", "title": "直播A", "channelName": "直播"}]
                },
                {
                  "_vod": "banner",
                  "header": {"title": "广告"},
                  "data": [{"id": 999, "url": "vod/detail?vodId=999", "title": "忽略"}]
                },
                {
                  "_vod": "vod_hot",
                  "header": {"title": "热门"},
                  "data": [{"id": 301, "url": "vod/detail?vodId=301", "title": "影片C"}]
                }
              ]
            }
            """.trimIndent()
        )

        val home = DyxiaApi.parseHome("src-1", data)
        assertEquals(3, home.rows.size)
        assertEquals("src-1:section1:0", home.rows[0].key)
        assertEquals("推荐", home.rows[0].title)
        assertEquals("实时观看", home.rows[1].title)
        assertEquals("热门", home.rows[2].title)
        assertEquals(5, home.items.size)
        assertEquals(3, home.rows[0].items.size)
        assertTrue(home.items.none { it.vodId == "1252" })
        assertTrue(home.items.none { it.vodId == "1260" })

        val first = home.rows[0].items[0]
        assertEquals("101", first.vodId)
        assertEquals("影片A", first.vodName)
        assertEquals("https://img.example/a.jpg", first.pic)
        assertEquals("更新至10集", first.remarks)
        assertEquals("2025", first.year)
        assertEquals("电影", first.typeName)
        assertEquals("简介A", first.raw.optString("vod_content"))
        assertEquals("悬疑 / 犯罪", first.raw.optString("vod_tag"))

        assertEquals("http://img.example/b.jpg", home.rows[0].items[1].pic)
        assertNull(home.rows[0].items[2].pic)
        assertEquals("", home.rows[0].items[2].raw.optString("vod_pic"))
        assertEquals("直播", home.rows[1].items[0].typeName)
    }

    @Test
    fun `首页最多十行且每行最多二十四项`() {
        val blocks = JSONArray()
        repeat(11) { blockIndex ->
            val items = JSONArray()
            repeat(25) { itemIndex ->
                val id = blockIndex * 1000 + itemIndex
                items.put(
                    JSONObject()
                        .put("id", id)
                        .put("url", "vod/detail?vodId=$id")
                        .put("title", "影片$blockIndex-$itemIndex")
                )
            }
            blocks.put(JSONObject().put("_vod", "section$blockIndex").put("data", items))
        }
        val home = DyxiaApi.parseHome("src", JSONObject().put("blocks", blocks))
        assertEquals(10, home.rows.size)
        assertEquals(24, home.rows[0].items.size)
        assertEquals(25 * 11, home.items.size)
    }

    @Test
    fun `详情映射多线路与剧集并保留签名直链`() {
        val data = JSONObject(
            """
            {
              "id": 501,
              "title": "详情影片",
              "imagePath": "https://img.example/p.jpg",
              "topLeftLabel": "9.0",
              "year": "2025",
              "channelName": "电影",
              "summary": "简介",
              "actors": [{"name": "演员甲"}, {"name": "演员乙"}, {"name": ""}],
              "directors": [{"name": "导演甲"}],
              "playSources": [
                {
                  "name": "线路A${'$'}",
                  "list": [
                    {"title": "第1集", "playUrls": [{"url": "https://cdn.example/1.m3u8?sign=a%2Fb"}]},
                    {
                      "title": "第2集",
                      "playUrls": [{"url": "not-a-url"}, {"url": "https://cdn.example/2.m3u8?sign=c"}]
                    },
                    {"title": "无地址", "playUrls": []}
                  ]
                },
                {
                  "name": "备用",
                  "list": [
                    {"playUrls": [{"url": "https://cdn.example/3.m3u8?sign=d"}]}
                  ]
                },
                {"name": "空线路", "list": []}
              ]
            }
            """.trimIndent()
        )

        val vod = DyxiaApi.parseDetail("fallback", data)
        assertEquals("501", vod.vodId)
        assertEquals("详情影片", vod.vodName)
        assertEquals("https://img.example/p.jpg", vod.pic)
        assertEquals("9.0", vod.remarks)
        assertEquals("2025", vod.year)
        assertEquals("电影", vod.typeName)
        assertEquals("简介", vod.raw.optString("vod_content"))
        assertEquals("演员甲,演员乙", vod.raw.optString("vod_actor"))
        assertEquals("导演甲", vod.raw.optString("vod_director"))
        assertEquals("线路A＄\$\$\$备用", vod.playFrom)
        val lines = vod.playUrl!!.split("$$$")
        assertEquals(2, lines.size)
        assertEquals(
            "第1集\$https://cdn.example/1.m3u8?sign=a%2Fb#第2集\$https://cdn.example/2.m3u8?sign=c",
            lines[0]
        )
        assertEquals("第1集\$https://cdn.example/3.m3u8?sign=d", lines[1])
    }

    @Test
    fun `搜索页映射去高亮、过滤文章并带分页信息`() {
        val data = JSONObject(
            """
            {
              "total": 416,
              "tabs": [
                {"text": "全部", "channelId": 0},
                {"text": "剧集", "channelId": 2}
              ],
              "items": [
                {
                  "id": 317638,
                  "channelId": 2,
                  "title": "<font color=\"#FF7700\">两</font>京十五日",
                  "url": "vod/detail?vodId=317638",
                  "imagePath": "/vod/upload/a.webp",
                  "bottomLabel": "全26集",
                  "year": {"id": "2026", "name": "2026"},
                  "labels": [{"name": "剧情"}],
                  "actors": [{"name": "吴幸键"}],
                  "directors": []
                },
                {
                  "id": 1252,
                  "channelId": 1,
                  "title": "文章不是影片",
                  "url": "article/detail?articleId=1252"
                }
              ]
            }
            """.trimIndent()
        )
        val page = DyxiaApi.parseSearchPage(data, 1)
        assertEquals(416, page.total)
        assertEquals(20, page.pageCount)
        assertEquals(2, page.classes.size)
        assertEquals("剧集", page.classes[1].name)
        assertEquals(1, page.items.size)
        val item = page.items[0]
        assertEquals("317638", item.vodId)
        assertEquals("两京十五日", item.vodName)
        assertEquals("全26集", item.remarks)
        assertEquals("2026", item.year)
        assertEquals("剧集", item.typeName)
        assertEquals("吴幸键", item.raw.optString("vod_actor"))
    }

    @Test
    fun `缺少线路时搜索立即失败且不发请求`() {
        val source = source(id = "dyxia-1", routeLogic = "")
        val settings = AppSettings()

        val thrown = try {
            CmsClient.search(source, "测试", settings)
            null
        } catch (error: Exception) {
            error.message
        }
        assertEquals(DyxiaApi.ROUTE_REQUIRED_MESSAGE, thrown)

        val raw = CmsClient.aggregateSearch("测试", listOf(source), settings)
        assertEquals(1, raw.length())
        val entry = raw.getJSONObject(0)
        assertEquals("dyxia-1", entry.getString("sourceId"))
        assertEquals(DyxiaApi.ROUTE_REQUIRED_MESSAGE, entry.getString("error"))
        assertEquals(0, entry.getJSONArray("items").length())

        val page = Catalog.searchPage("测试", 1, listOf(source), settings)
        assertEquals(0, page.getJSONArray("items").length())
        val stats = page.getJSONArray("stats")
        assertEquals(1, stats.length())
        assertFalse(stats.getJSONObject(0).getBoolean("ok"))
        assertEquals(DyxiaApi.ROUTE_REQUIRED_MESSAGE, stats.getJSONObject(0).getString("error"))
    }
}
