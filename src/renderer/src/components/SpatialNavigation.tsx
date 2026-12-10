import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isEditableTarget, moveSpatialFocus, openDialog, type SpatialDirection } from '../lib/spatialNavigation'
import { getTvLayoutEnabled, getTvNavigationEnabled } from '../lib/tvMode'
import { useStealthStore } from '../state/stealth'

const ARROWS: Record<string, SpatialDirection> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right'
}

/**
 * 全局 D-pad 导航。播放页的方向键由 PlayerPage 处理；
 * 但播放器内的选集侧栏/底部控制栏仍可继续用方向键移动焦点。
 */
export default function SpatialNavigation(): null {
  const location = useLocation()
  const nav = useNavigate()

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (!getTvNavigationEnabled()) return
      if (isEditableTarget(event.target)) return
      const stealth = useStealthStore.getState()
      if (stealth.active || stealth.previewTemplate) return

      const dialog = openDialog()
      const onWatch = location.pathname.startsWith('/watch/') || location.pathname.startsWith('/live-watch')
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      // 播放页没有弹层时，方向键优先控制播放；只有焦点已进入控制栏/选集侧栏才继续空间导航。
      if (onWatch && !dialog && (!active || active === document.body || active.closest('[data-player-surface]'))) return

      const direction = ARROWS[event.key]
      if (direction) {
        if (moveSpatialFocus(direction)) {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }

      // Esc 作为桌面/HTPC 遥控器的返回键；Android 原生返回键仍走 __androidBack。
      if (event.key === 'Escape' && !dialog && !onWatch && location.pathname !== '/' && location.pathname !== '/music/now') {
        event.preventDefault()
        nav(-1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [location.pathname, nav])

  // 电视模式进入新页面时，如果焦点还在 BODY，自动落到主内容/弹层的第一项。
  useEffect(() => {
    if (getTvLayoutEnabled()) document.querySelector('main')?.scrollTo({ top: 0, left: 0 })
    if (!getTvNavigationEnabled()) return
    const onWatch = location.pathname.startsWith('/watch/') || location.pathname.startsWith('/live-watch')
    if (onWatch) return
    let disposed = false
    const focusDefault = (): void => {
      if (disposed || document.activeElement !== document.body) return
      moveSpatialFocus('down')
    }
    const first = window.setTimeout(focusDefault, 180)
    // 数据异步到达时补一次；用户已自行移动焦点则不会抢。
    const second = window.setTimeout(focusDefault, 700)
    return () => {
      disposed = true
      window.clearTimeout(first)
      window.clearTimeout(second)
    }
  }, [location.pathname])

  return null
}
