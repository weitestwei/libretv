package com.libretv.mobile.logic

import com.libretv.mobile.model.PlayLine
import java.text.Normalizer
import java.util.Locale

/** Pure counterpart of src/shared/playbackRecovery.ts; indexes and old URLs are not identity. */
object PlaybackRecovery {
    data class Selection(
        val lineIndex: Int = 0,
        val episodeIndex: Int = 0,
        val lineName: String? = null,
        val episodeName: String? = null,
        val positionMs: Long = 0L
    )

    data class Recovered(
        val lineIndex: Int,
        val episodeIndex: Int,
        val sameEpisode: Boolean,
        val positionMs: Long,
        val notice: String? = null
    )

    private fun nameKey(value: String?): String =
        Normalizer.normalize(value.orEmpty(), Normalizer.Form.NFKC).trim().lowercase(Locale.ROOT)

    fun recover(lines: List<PlayLine>, requested: Selection, rememberProgress: Boolean = true): Recovered {
        val playable = lines.withIndex().filter { (_, line) -> line.episodes.any { it.url.isNotBlank() } }
        require(playable.isNotEmpty()) { "该影片已没有可播放的剧集，请刷新详情或返回详情页切换来源。" }
        val lineName = nameKey(requested.lineName)
        val episodeName = nameKey(requested.episodeName)
        val namedLines = playable.filter { (_, line) -> lineName.isNotBlank() && nameKey(line.name) == lineName }
        val lineMatched = namedLines.size == 1
        var selected = if (lineMatched) namedLines[0]
            else playable.find { it.index == requested.lineIndex } ?: playable[0]
        fun namedEpisodes(line: PlayLine): List<Int> = line.episodes.withIndex().filter { (_, episode) ->
            episode.url.isNotBlank() && episodeName.isNotBlank() && nameKey(episode.name) == episodeName
        }.map { it.index }
        if (!lineMatched && episodeName.isNotBlank() && namedEpisodes(selected.value).size != 1) {
            selected = playable.find { namedEpisodes(it.value).size == 1 } ?: selected
        }
        val matches = namedEpisodes(selected.value)
        val playableEpisodes = selected.value.episodes.indices.filter { selected.value.episodes[it].url.isNotBlank() }
        val fallback = if (requested.episodeIndex < 0) playableEpisodes.first()
            else playableEpisodes.find { it == requested.episodeIndex } ?: playableEpisodes.last()
        val episodeIndex = matches.singleOrNull() ?: fallback
        val sameEpisode = lineMatched && matches.size == 1
        val position = if (rememberProgress && sameEpisode) requested.positionMs.coerceAtLeast(0L) else 0L
        val changed = (lineName.isNotBlank() || episodeName.isNotBlank() || requested.positionMs > 0L) && !sameEpisode
        val invalid = requested.lineIndex < 0 || requested.episodeIndex < 0 ||
            (!lineMatched && selected.index != requested.lineIndex) ||
            (matches.isEmpty() && requested.episodeIndex != episodeIndex)
        return Recovered(
            selected.index, episodeIndex, sameEpisode, position,
            if (changed) "原线路或剧集已变化，无法确认相同剧集；已选择可用剧集并从头播放，请核对选集。"
            else if (invalid) "播放索引无效，已选择可用剧集，请核对选集。" else null
        )
    }

    /** A later history checkpoint can update position only for this exact session identity. */
    fun newerCheckpoint(saved: Selection, savedAt: Long, history: Selection?, historyAt: Long): Selection {
        if (history == null || historyAt <= savedAt || nameKey(saved.lineName).isBlank() ||
            nameKey(saved.episodeName).isBlank() || nameKey(saved.lineName) != nameKey(history.lineName) ||
            nameKey(saved.episodeName) != nameKey(history.episodeName)) return saved
        return saved.copy(positionMs = history.positionMs.coerceAtLeast(0L))
    }
}
