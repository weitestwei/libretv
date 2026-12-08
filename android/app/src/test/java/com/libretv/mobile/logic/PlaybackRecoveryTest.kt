package com.libretv.mobile.logic

import com.libretv.mobile.model.Episode
import com.libretv.mobile.model.PlayLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackRecoveryTest {
    private fun line(name: String, vararg episodes: String) = PlayLine(name,
        episodes.map { Episode(it, "https://media.example/$it") })
    private val saved = PlaybackRecovery.Selection(1, 2, "主线", "第3集", 125_500L)

    @Test fun `line and episode reorder follows names and keeps position`() {
        val result = PlaybackRecovery.recover(listOf(line("主线", "第3集", "第1集"), line("备用", "第1集")), saved)
        assertEquals(0, result.lineIndex)
        assertEquals(0, result.episodeIndex)
        assertTrue(result.sameEpisode)
        assertEquals(125_500L, result.positionMs)
    }

    @Test fun `deleted line finds named episode but never inherits a different timeline`() {
        val result = PlaybackRecovery.recover(listOf(line("备用", "第1集", "第3集")), saved)
        assertEquals(1, result.episodeIndex)
        assertFalse(result.sameEpisode)
        assertEquals(0L, result.positionMs)
        assertNotNull(result.notice)
    }

    @Test fun `removed episode and invalid indexes choose playable entries from zero`() {
        val lines = listOf(line("主线", "第1集", "第2集"))
        val reduced = PlaybackRecovery.recover(lines, saved)
        assertEquals(1, reduced.episodeIndex)
        assertEquals(0L, reduced.positionMs)
        val invalid = PlaybackRecovery.recover(lines, PlaybackRecovery.Selection(-100, -20, positionMs = 80_000))
        assertEquals(0, invalid.lineIndex)
        assertEquals(0, invalid.episodeIndex)
        assertEquals(0L, invalid.positionMs)
        val overflow = PlaybackRecovery.recover(lines, PlaybackRecovery.Selection(Int.MAX_VALUE, Int.MAX_VALUE))
        assertEquals(0, overflow.lineIndex)
        assertEquals(1, overflow.episodeIndex)
    }

    @Test fun `old indexes and duplicate names do not establish identity`() {
        val cases = listOf(
            listOf(line("主线", "第3集")) to PlaybackRecovery.Selection(0, 0, positionMs = 80_000),
            listOf(line("主线", "第3集", "第3集")) to saved,
            listOf(line("主线", "第3集"), line("主线", "第3集")) to saved
        )
        cases.forEach { (lines, input) ->
            val result = PlaybackRecovery.recover(lines, input)
            assertFalse(result.sameEpisode)
            assertEquals(0L, result.positionMs)
        }
    }

    @Test fun `missing playlists produce actionable failure`() {
        try {
            PlaybackRecovery.recover(listOf(line("空")), saved)
            throw AssertionError("Expected no-playable-episode failure")
        } catch (failure: IllegalArgumentException) {
            assertTrue(failure.message.orEmpty().contains("刷新详情"))
            assertTrue(failure.message.orEmpty().contains("切换来源"))
        }
    }

    @Test fun `remember setting and invalid position are respected at reconstruction`() {
        val lines = listOf(line("主线", "第3集"))
        assertEquals(0L, PlaybackRecovery.recover(lines, saved, false).positionMs)
        assertEquals(0L, PlaybackRecovery.recover(lines, saved.copy(positionMs = -1)).positionMs)
        val normalized = PlaybackRecovery.recover(listOf(line(" ＭＡＩＮ ", " EP03 ")),
            PlaybackRecovery.Selection(lineName = "main", episodeName = "ep03", positionMs = 20_000))
        assertTrue(normalized.sameEpisode)
        assertEquals(20_000L, normalized.positionMs)
    }

    @Test fun `newer checkpoint preserves current switched episode and never restores old episode progress`() {
        val switched = PlaybackRecovery.Selection(0, 3, "主线", "第4集", 32_000L)
        val oldEpisode = switched.copy(episodeIndex = 2, episodeName = "第3集", positionMs = 120_000L)
        assertEquals(switched, PlaybackRecovery.newerCheckpoint(switched, 100L, oldEpisode, 200L))
        assertEquals(switched.copy(positionMs = 44_000L), PlaybackRecovery.newerCheckpoint(switched, 100L,
            switched.copy(positionMs = 44_000L), 200L))
        assertEquals(switched, PlaybackRecovery.newerCheckpoint(switched, 200L,
            switched.copy(positionMs = 44_000L), 100L))
        assertEquals(switched, PlaybackRecovery.newerCheckpoint(switched, 100L,
            switched.copy(lineName = "备用", positionMs = 44_000L), 200L))
    }
}
