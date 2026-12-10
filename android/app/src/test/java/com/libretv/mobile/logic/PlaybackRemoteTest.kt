package com.libretv.mobile.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlaybackRemoteTest {
    private val surface = PlaybackRemote.State(scope = PlaybackRemote.Scope.SURFACE)

    @Test
    fun `surface confirm toggles once and owns its release`() {
        val remote = PlaybackRemote()

        assertEquals(
            PlaybackRemote.Action.TOGGLE,
            remote.handle(PlaybackRemote.Key.CONFIRM, down = true, repeat = 0, state = surface)
        )
        assertEquals(
            PlaybackRemote.Action.CONSUME,
            remote.handle(PlaybackRemote.Key.CONFIRM, down = true, repeat = 1, state = surface)
        )
        assertEquals(
            PlaybackRemote.Action.CONSUME,
            remote.handle(
                PlaybackRemote.Key.CONFIRM,
                down = false,
                repeat = 0,
                state = surface.copy(scope = PlaybackRemote.Scope.CONTROLS)
            )
        )
        assertEquals(
            PlaybackRemote.Action.DEFAULT,
            remote.handle(PlaybackRemote.Key.CONFIRM, down = false, repeat = 0, state = surface)
        )
    }

    @Test
    fun `repeated confirm menu and back are consumed without retriggering`() {
        val cases = listOf(
            PlaybackRemote.Key.CONFIRM to surface,
            PlaybackRemote.Key.MENU to surface.copy(hasEpisodes = true),
            PlaybackRemote.Key.BACK to surface
        )

        cases.forEach { (key, state) ->
            val remote = PlaybackRemote()
            val first = remote.handle(key, down = true, repeat = 0, state = state)
            assertEquals("initial $key", expectedInitialAction(key), first)
            assertEquals(
                "repeat $key",
                PlaybackRemote.Action.CONSUME,
                remote.handle(key, down = true, repeat = 1, state = state)
            )
            assertEquals(
                "release $key",
                PlaybackRemote.Action.CONSUME,
                remote.handle(key, down = false, repeat = 0, state = state)
            )
        }
    }

    @Test
    fun `seek repeats remain seek actions and release stays owned after focus changes`() {
        listOf(
            PlaybackRemote.Key.LEFT to PlaybackRemote.Action.SEEK_BACK,
            PlaybackRemote.Key.RIGHT to PlaybackRemote.Action.SEEK_FORWARD
        ).forEach { (key, expected) ->
            val remote = PlaybackRemote()
            assertEquals(expected, remote.handle(key, down = true, repeat = 0, state = surface))
            assertEquals(expected, remote.handle(key, down = true, repeat = 1, state = surface))
            assertEquals(
                PlaybackRemote.Action.CONSUME,
                remote.handle(
                    key,
                    down = false,
                    repeat = 0,
                    state = surface.copy(scope = PlaybackRemote.Scope.CONTROLS)
                )
            )
            assertEquals(
                PlaybackRemote.Action.DEFAULT,
                remote.handle(key, down = false, repeat = 0, state = surface)
            )
        }
    }

    @Test
    fun `controls and panel leave native arrows and confirm default`() {
        listOf(PlaybackRemote.Scope.CONTROLS, PlaybackRemote.Scope.PANEL).forEach { scope ->
            val remote = PlaybackRemote()
            val state = surface.copy(scope = scope)
            listOf(
                PlaybackRemote.Key.UP,
                PlaybackRemote.Key.DOWN,
                PlaybackRemote.Key.LEFT,
                PlaybackRemote.Key.RIGHT,
                PlaybackRemote.Key.CONFIRM
            ).forEach { key ->
                assertEquals(
                    "$scope $key down",
                    PlaybackRemote.Action.DEFAULT,
                    remote.handle(key, down = true, repeat = 0, state = state)
                )
                assertEquals(
                    "$scope $key up",
                    PlaybackRemote.Action.DEFAULT,
                    remote.handle(key, down = false, repeat = 0, state = state)
                )
            }
        }
    }

    @Test
    fun `seek scope arrows seek while panel arrows never seek`() {
        val seek = surface.copy(scope = PlaybackRemote.Scope.SEEK)
        val panel = surface.copy(scope = PlaybackRemote.Scope.PANEL)
        val remote = PlaybackRemote()

        assertEquals(
            PlaybackRemote.Action.SEEK_BACK,
            remote.handle(PlaybackRemote.Key.LEFT, down = true, repeat = 0, state = seek)
        )
        assertEquals(
            PlaybackRemote.Action.CONSUME,
            remote.handle(PlaybackRemote.Key.LEFT, down = false, repeat = 0, state = seek)
        )
        assertEquals(
            PlaybackRemote.Action.SEEK_FORWARD,
            remote.handle(PlaybackRemote.Key.RIGHT, down = true, repeat = 0, state = seek)
        )
        assertEquals(
            PlaybackRemote.Action.CONSUME,
            remote.handle(PlaybackRemote.Key.RIGHT, down = false, repeat = 0, state = seek)
        )

        listOf(
            PlaybackRemote.Key.UP,
            PlaybackRemote.Key.DOWN,
            PlaybackRemote.Key.LEFT,
            PlaybackRemote.Key.RIGHT
        ).forEach { key ->
            assertEquals(PlaybackRemote.Action.DEFAULT, remote.handle(key, true, 0, panel))
            assertEquals(PlaybackRemote.Action.DEFAULT, remote.handle(key, false, 0, panel))
        }
    }

    @Test
    fun `back closes panel unlocks hides remote controls then exits`() {
        val remote = PlaybackRemote()
        val panel = surface.copy(scope = PlaybackRemote.Scope.PANEL)
        val locked = surface.copy(locked = true)
        val visible = surface.copy(controlsVisible = true, remoteNavigation = true)
        val hidden = visible.copy(controlsVisible = false)

        assertPress(remote, PlaybackRemote.Key.BACK, panel, PlaybackRemote.Action.CLOSE_PANEL)
        assertPress(remote, PlaybackRemote.Key.BACK, locked, PlaybackRemote.Action.UNLOCK)
        assertPress(remote, PlaybackRemote.Key.BACK, visible, PlaybackRemote.Action.HIDE_CONTROLS)
        assertPress(remote, PlaybackRemote.Key.BACK, hidden, PlaybackRemote.Action.EXIT)

        val phone = visible.copy(remoteNavigation = false)
        assertPress(remote, PlaybackRemote.Key.BACK, phone, PlaybackRemote.Action.EXIT)
    }

    @Test
    fun `live playback has no seek or episode next actions`() {
        val live = surface.copy(live = true, canNext = true, canPrevious = true, hasEpisodes = true)
        val cases = listOf(
            PlaybackRemote.Key.FORWARD to PlaybackRemote.Action.CONSUME,
            PlaybackRemote.Key.REWIND to PlaybackRemote.Action.CONSUME,
            PlaybackRemote.Key.LEFT to PlaybackRemote.Action.FOCUS_CONTROLS,
            PlaybackRemote.Key.RIGHT to PlaybackRemote.Action.FOCUS_CONTROLS,
            PlaybackRemote.Key.NEXT to PlaybackRemote.Action.CONSUME,
            PlaybackRemote.Key.PREVIOUS to PlaybackRemote.Action.CONSUME
        )

        cases.forEach { (key, expected) ->
            val remote = PlaybackRemote()
            assertEquals(expected, remote.handle(key, true, 0, live))
            assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(key, false, 0, live))
        }

        val seekScope = live.copy(scope = PlaybackRemote.Scope.SEEK)
        listOf(PlaybackRemote.Key.LEFT, PlaybackRemote.Key.RIGHT).forEach { key ->
            val remote = PlaybackRemote()
            assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(key, true, 0, seekScope))
            assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(key, false, 0, seekScope))
        }
    }

    @Test
    fun `next and previous honor episode limits`() {
        val remote = PlaybackRemote()
        assertEquals(
            PlaybackRemote.Action.NEXT,
            remote.handle(PlaybackRemote.Key.NEXT, true, 0, surface.copy(canNext = true))
        )
        assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(PlaybackRemote.Key.NEXT, false, 0, surface))
        assertEquals(
            PlaybackRemote.Action.CONSUME,
            remote.handle(PlaybackRemote.Key.NEXT, true, 0, surface.copy(canNext = false))
        )
        assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(PlaybackRemote.Key.NEXT, false, 0, surface))

        assertEquals(
            PlaybackRemote.Action.PREVIOUS,
            remote.handle(PlaybackRemote.Key.PREVIOUS, true, 0, surface.copy(canPrevious = true))
        )
        assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(PlaybackRemote.Key.PREVIOUS, false, 0, surface))
        assertEquals(
            PlaybackRemote.Action.CONSUME,
            remote.handle(PlaybackRemote.Key.PREVIOUS, true, 0, surface.copy(canPrevious = false))
        )
        assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(PlaybackRemote.Key.PREVIOUS, false, 0, surface))

        val live = surface.copy(live = true, canNext = true, canPrevious = true)
        assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(PlaybackRemote.Key.NEXT, true, 0, live))
        assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(PlaybackRemote.Key.NEXT, false, 0, live))
    }

    @Test
    fun `locked state consumes nonmedia input`() {
        val remote = PlaybackRemote()
        val locked = surface.copy(locked = true, hasEpisodes = true)
        listOf(
            PlaybackRemote.Key.CONFIRM,
            PlaybackRemote.Key.MENU,
            PlaybackRemote.Key.UP,
            PlaybackRemote.Key.DOWN,
            PlaybackRemote.Key.LEFT,
            PlaybackRemote.Key.RIGHT
        ).forEach { key ->
            assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(key, true, 0, locked))
            assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(key, false, 0, locked))
        }
    }

    @Test
    fun `cancelled down never activates or claims a key`() {
        val cases = listOf(
            PlaybackRemote.Key.CONFIRM,
            PlaybackRemote.Key.MENU,
            PlaybackRemote.Key.BACK,
            PlaybackRemote.Key.LEFT,
            PlaybackRemote.Key.RIGHT
        )
        cases.forEach { key ->
            val remote = PlaybackRemote()
            assertEquals(
                PlaybackRemote.Action.DEFAULT,
                remote.handle(key, true, 0, surface.copy(hasEpisodes = true), cancelled = true)
            )
            assertEquals(
                PlaybackRemote.Action.DEFAULT,
                remote.handle(key, false, 0, surface.copy(hasEpisodes = true))
            )
        }
    }

    @Test
    fun `seek position clamps negatives unknown durations and long overflow`() {
        assertEquals(0L, PlaybackRemote.seekPosition(-500L, 1_000L, -100L))
        assertEquals(1_000L, PlaybackRemote.seekPosition(2_000L, 1_000L, 100L))
        assertEquals(950L, PlaybackRemote.seekPosition(2_000L, 1_000L, -50L))
        assertEquals(1_000L, PlaybackRemote.seekPosition(500L, 1_000L, Long.MAX_VALUE))
        assertEquals(0L, PlaybackRemote.seekPosition(500L, 1_000L, Long.MIN_VALUE))

        assertNull(PlaybackRemote.seekPosition(500L, 0L, 100L))
        assertNull(PlaybackRemote.seekPosition(500L, -1L, 100L))
        assertNull(PlaybackRemote.seekPosition(500L, Long.MIN_VALUE, Long.MAX_VALUE))

        assertEquals(
            Long.MAX_VALUE,
            PlaybackRemote.seekPosition(Long.MAX_VALUE - 1L, Long.MAX_VALUE, Long.MAX_VALUE)
        )
        assertEquals(0L, PlaybackRemote.seekPosition(1L, Long.MAX_VALUE, Long.MIN_VALUE))
        assertEquals(0L, PlaybackRemote.seekPosition(Long.MAX_VALUE, Long.MAX_VALUE, Long.MIN_VALUE))
    }

    private fun expectedInitialAction(key: PlaybackRemote.Key): PlaybackRemote.Action = when (key) {
        PlaybackRemote.Key.CONFIRM -> PlaybackRemote.Action.TOGGLE
        PlaybackRemote.Key.MENU -> PlaybackRemote.Action.OPEN_PANEL
        PlaybackRemote.Key.BACK -> PlaybackRemote.Action.EXIT
        else -> error("Unexpected test key: $key")
    }

    private fun assertPress(
        remote: PlaybackRemote,
        key: PlaybackRemote.Key,
        state: PlaybackRemote.State,
        expected: PlaybackRemote.Action
    ) {
        assertEquals(expected, remote.handle(key, down = true, repeat = 0, state = state))
        assertEquals(PlaybackRemote.Action.CONSUME, remote.handle(key, down = false, repeat = 0, state = state))
    }
}
