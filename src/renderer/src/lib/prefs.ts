/** 本地偏好（与后端设置分离：只影响界面，不进 libretv-data.json） */

export type AccentName = 'cinema' | 'blue' | 'cyan' | 'violet' | 'rose'

export const ACCENTS: Array<{ id: AccentName; label: string; color: string }> = [
  { id: 'cinema', label: '暖焰', color: '#e44c34' },
  { id: 'blue', label: '星蓝', color: '#3b9dff' },
  { id: 'cyan', label: '青碧', color: '#22d3ee' },
  { id: 'violet', label: '暮紫', color: '#8b5cf6' },
  { id: 'rose', label: '玫红', color: '#f43f5e' }
]

const KEY_ACCENT = 'libretv.accent'
const KEY_SEARCH_HISTORY = 'libretv.search-history'
const KEY_RECENT_CHANNELS = 'libretv.recent-channels'
const KEY_RATE = 'libretv.playback-rate'
const KEY_LIBRARY_VIEW = 'libretv.library-view'
const KEY_HERO_HIDDEN = 'libretv.hero-hidden'
const KEY_VIDEO_FIT = 'libretv.video-fit'

/** 画面缩放：适应（保持比例）/ 铺满（裁剪）/ 拉伸（变形）/ 原始尺寸 */
export type VideoFit = 'contain' | 'cover' | 'fill' | 'none'

export const VIDEO_FITS: Array<{ id: VideoFit; label: string; hint: string }> = [
  { id: 'contain', label: '适应', hint: '完整画面，自动留黑边' },
  { id: 'cover', label: '铺满', hint: '保持比例，裁掉多余边缘' },
  { id: 'fill', label: '拉伸', hint: '强行铺满，可能变形' },
  { id: 'none', label: '原始', hint: '按视频原始尺寸显示' }
]

export interface RecentChannel {
  name: string
  url: string
  group: string
  sourceId: string
  logo?: string
  playedAt: number
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 隐私模式/配额不足时静默失败 */
  }
}

export function getAccent(): AccentName {
  const value = read<string>(KEY_ACCENT, 'cinema')
  return ACCENTS.some((a) => a.id === value) ? (value as AccentName) : 'cinema'
}

export function applyAccent(accent: AccentName = getAccent()): void {
  document.documentElement.dataset.accent = accent
}

export function setAccent(accent: AccentName): void {
  write(KEY_ACCENT, accent)
  applyAccent(accent)
}

export function getSearchHistory(): string[] {
  const list = read<string[]>(KEY_SEARCH_HISTORY, [])
  return Array.isArray(list) ? list.filter((x) => typeof x === 'string').slice(0, 20) : []
}

export function addSearchHistory(keyword: string): void {
  const kw = keyword.trim()
  if (!kw) return
  const next = [kw, ...getSearchHistory().filter((x) => x !== kw)].slice(0, 20)
  write(KEY_SEARCH_HISTORY, next)
}

export function removeSearchHistory(keyword: string): void {
  write(
    KEY_SEARCH_HISTORY,
    getSearchHistory().filter((x) => x !== keyword)
  )
}

export function clearSearchHistory(): void {
  write(KEY_SEARCH_HISTORY, [])
}

export function getRecentChannels(): RecentChannel[] {
  const list = read<RecentChannel[]>(KEY_RECENT_CHANNELS, [])
  return Array.isArray(list) ? list.filter((x) => x && x.url) : []
}

export function addRecentChannel(channel: Omit<RecentChannel, 'playedAt'>): void {
  const next = [
    { ...channel, playedAt: Date.now() },
    ...getRecentChannels().filter((x) => x.url !== channel.url)
  ].slice(0, 12)
  write(KEY_RECENT_CHANNELS, next)
}

export function getPlaybackRate(): number {
  const rate = read<number>(KEY_RATE, 1)
  return Number.isFinite(rate) && rate >= 0.5 && rate <= 2 ? rate : 1
}

export function setPlaybackRate(rate: number): void {
  write(KEY_RATE, rate)
}

export type LibraryView = 'grid' | 'list'

export function getLibraryView(): LibraryView {
  return read<LibraryView>(KEY_LIBRARY_VIEW, 'grid') === 'list' ? 'list' : 'grid'
}

export function setLibraryView(view: LibraryView): void {
  write(KEY_LIBRARY_VIEW, view)
}

export function getHeroHidden(): boolean {
  return read<boolean>(KEY_HERO_HIDDEN, false)
}

export function setHeroHidden(hidden: boolean): void {
  write(KEY_HERO_HIDDEN, hidden)
}

export function getVideoFit(): VideoFit {
  const value = read<string>(KEY_VIDEO_FIT, 'contain')
  return VIDEO_FITS.some((fit) => fit.id === value) ? (value as VideoFit) : 'contain'
}

export function setVideoFit(fit: VideoFit): void {
  write(KEY_VIDEO_FIT, fit)
}

export function nextVideoFit(current: VideoFit): VideoFit {
  const index = VIDEO_FITS.findIndex((fit) => fit.id === current)
  return VIDEO_FITS[(index + 1) % VIDEO_FITS.length].id
}
