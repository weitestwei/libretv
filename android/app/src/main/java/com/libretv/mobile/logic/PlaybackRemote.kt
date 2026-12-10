package com.libretv.mobile.logic

/** Remote input policy without Android views, so key ownership and repeats are testable. */
class PlaybackRemote {
    enum class Key { CONFIRM, UP, DOWN, LEFT, RIGHT, BACK, MENU, TOGGLE, PLAY, PAUSE, NEXT, PREVIOUS, FORWARD, REWIND }
    enum class Scope { SURFACE, CONTROLS, SEEK, PANEL }
    enum class Action {
        DEFAULT, CONSUME, TOGGLE, PLAY, PAUSE, NEXT, PREVIOUS, SEEK_FORWARD, SEEK_BACK,
        FOCUS_CONTROLS, OPEN_PANEL, CLOSE_PANEL, UNLOCK, HIDE_CONTROLS, EXIT
    }
    data class State(
        val scope: Scope = Scope.SURFACE,
        val controlsVisible: Boolean = false,
        val locked: Boolean = false,
        val live: Boolean = false,
        val remoteNavigation: Boolean = true,
        val hasEpisodes: Boolean = false,
        val canNext: Boolean = false,
        val canPrevious: Boolean = false
    )

    private val ownedKeys = mutableSetOf<Key>()

    fun handle(key: Key, down: Boolean, repeat: Int, state: State, cancelled: Boolean = false): Action {
        if (!down) return if (ownedKeys.remove(key)) Action.CONSUME else Action.DEFAULT
        if (cancelled) return if (key in ownedKeys) Action.CONSUME else Action.DEFAULT
        val action = decide(key, state)
        if (action == Action.DEFAULT) return if (key in ownedKeys) Action.CONSUME else Action.DEFAULT
        ownedKeys.add(key)
        return if (repeat > 0 && action != Action.SEEK_FORWARD && action != Action.SEEK_BACK) Action.CONSUME else action
    }

    fun reset() = ownedKeys.clear()

    private fun decide(key: Key, state: State): Action {
        if (key == Key.BACK) return when {
            state.scope == Scope.PANEL -> Action.CLOSE_PANEL
            state.locked -> Action.UNLOCK
            state.remoteNavigation && state.controlsVisible -> Action.HIDE_CONTROLS
            else -> Action.EXIT
        }
        when (key) {
            Key.TOGGLE -> return Action.TOGGLE
            Key.PLAY -> return Action.PLAY
            Key.PAUSE -> return Action.PAUSE
            Key.NEXT -> return if (!state.live && state.canNext) Action.NEXT else Action.CONSUME
            Key.PREVIOUS -> return if (!state.live && state.canPrevious) Action.PREVIOUS else Action.CONSUME
            Key.FORWARD -> return if (state.live) Action.CONSUME else Action.SEEK_FORWARD
            Key.REWIND -> return if (state.live) Action.CONSUME else Action.SEEK_BACK
            else -> Unit
        }
        if (state.locked) return Action.CONSUME
        if (key == Key.MENU) return when {
            state.scope == Scope.PANEL -> Action.CLOSE_PANEL
            state.hasEpisodes -> Action.OPEN_PANEL
            else -> Action.FOCUS_CONTROLS
        }
        if (state.scope == Scope.PANEL) return Action.DEFAULT
        if (state.scope == Scope.SEEK && (key == Key.LEFT || key == Key.RIGHT)) {
            return if (state.live) Action.CONSUME else if (key == Key.LEFT) Action.SEEK_BACK else Action.SEEK_FORWARD
        }
        if (state.scope != Scope.SURFACE) return Action.DEFAULT
        return when (key) {
            Key.CONFIRM -> Action.TOGGLE
            Key.UP, Key.DOWN -> Action.FOCUS_CONTROLS
            Key.LEFT -> if (state.live) Action.FOCUS_CONTROLS else Action.SEEK_BACK
            Key.RIGHT -> if (state.live) Action.FOCUS_CONTROLS else Action.SEEK_FORWARD
            else -> Action.DEFAULT
        }
    }

    companion object {
        fun seekPosition(positionMs: Long, durationMs: Long, deltaMs: Long): Long? {
            if (durationMs <= 0L) return null
            val position = positionMs.coerceIn(0L, durationMs)
            return if (deltaMs >= 0L) position + deltaMs.coerceAtMost(durationMs - position)
                else position + deltaMs.coerceAtLeast(-position)
        }
    }
}
