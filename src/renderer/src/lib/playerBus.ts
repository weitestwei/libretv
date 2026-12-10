/**
 * 播放器控制总线：隐私模式需要在任意页面暂停/隐藏当前播放器，
 * 但 Artplayer 实例只存在于 Player 组件内部，所以由 Player 注册一组控制函数。
 */

export interface PlayerSnapshot {
  position: number
  duration: number
  /** 进入伪装前是否正在播放 */
  wasPlaying: boolean
  muted: boolean
  volume: number
  live: boolean
}

export interface PlayerControls {
  /** 读取当前进度并立即暂停（进度会绕过节流强制保存） */
  pauseAndSnapshot: () => PlayerSnapshot
  /** 仅暂停（锁屏/休眠时使用） */
  pause: () => void
  /** 退出伪装后恢复进入前的播放状态 */
  resume: (snapshot: PlayerSnapshot | null) => void
  /** 隐藏视频画面，避免硬件叠加层透过伪装界面 */
  setVideoVisible: (visible: boolean) => void
  /** 立即保存一次进度 */
  forceReport: () => void
  /** 尽力恢复进入前的全屏状态 */
  restoreFullscreen: () => void
  /** 遥控器：播放/暂停 */
  togglePlayback?: () => void
  /** 遥控器：相对当前进度快进/快退（秒） */
  seekBy?: (seconds: number) => void
  /** 遥控器：显示控制栏，便于方向键继续进入控制栏 */
  showControls?: () => void
  /** 遥控器：切换全屏 */
  toggleFullscreen?: () => void
}

let current: PlayerControls | null = null

export function registerPlayerControls(controls: PlayerControls): () => void {
  current = controls
  return () => {
    if (current === controls) current = null
  }
}

export function getPlayerControls(): PlayerControls | null {
  return current
}
