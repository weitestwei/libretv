/**
 * 遥控器/键盘空间焦点导航。
 * 只做「几何最近邻」：方向键选当前焦点在指定方向上的最近可交互元素，
 * 不依赖页面结构，因此侧栏、海报网格、横向片单、弹层都能复用。
 */

export type SpatialDirection = 'up' | 'down' | 'left' | 'right'

export interface FocusRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface SpatialCandidate<T> {
  element: T
  rect: FocusRect
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[role="button"]:not([aria-disabled="true"])',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

function center(rect: FocusRect): { x: number; y: number } {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function overlap(firstStart: number, firstEnd: number, secondStart: number, secondEnd: number): number {
  return Math.max(0, Math.min(firstEnd, secondEnd) - Math.max(firstStart, secondStart))
}

/**
 * 在候选元素中选出当前焦点在 direction 方向上最合适的下一站。
 * 同排/同列优先：主轴距离 + 次轴偏移，并对齐重叠区域加权。
 */
export function chooseSpatialCandidate<T>(
  current: FocusRect,
  candidates: readonly SpatialCandidate<T>[],
  direction: SpatialDirection
): T | null {
  const from = center(current)
  const horizontal = direction === 'left' || direction === 'right'
  let best: { element: T; score: number; primary: number } | null = null

  for (const candidate of candidates) {
    const rect = candidate.rect
    if (rect.width <= 1 || rect.height <= 1) continue
    if (direction === 'right' && rect.left < current.right - 2) continue
    if (direction === 'left' && rect.right > current.left + 2) continue
    if (direction === 'down' && rect.top < current.bottom - 2) continue
    if (direction === 'up' && rect.bottom > current.top + 2) continue

    const to = center(rect)
    const primary = horizontal ? Math.abs(to.x - from.x) : Math.abs(to.y - from.y)
    const secondary = horizontal ? Math.abs(to.y - from.y) : Math.abs(to.x - from.x)
    if (primary <= 1) continue
    const aligned = horizontal
      ? overlap(current.top, current.bottom, rect.top, rect.bottom)
      : overlap(current.left, current.right, rect.left, rect.right)
    // 主轴距离优先；次轴偏移惩罚；同排/同列重叠最多抵扣 120px。
    const score = primary + secondary * 1.8 - Math.min(aligned, 120) * 0.8
    if (!best || score < best.score || (score === best.score && primary < best.primary)) {
      best = { element: candidate.element, score, primary }
    }
  }

  return best?.element ?? null
}

function isVisible(element: HTMLElement): boolean {
  if (element.tabIndex < 0 && !element.matches('[role="button"]')) return false
  if (element.getAttribute('aria-disabled') === 'true') return false
  if (element.closest('[inert], [aria-hidden="true"], [data-dpad-skip]')) return false
  const style = window.getComputedStyle(element)
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false
  const rect = element.getBoundingClientRect()
  return rect.width > 1 && rect.height > 1
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)
}

export function focusableElements(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(isVisible)
}

export function openDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')
}

function candidateFor(element: HTMLElement): SpatialCandidate<HTMLElement> {
  const rect = element.getBoundingClientRect()
  return {
    element,
    rect: {
      left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      width: rect.width, height: rect.height
    }
  }
}

function defaultFocus(candidates: HTMLElement[]): HTMLElement | null {
  const preferred = candidates.find((element) => element.hasAttribute('data-tv-autofocus'))
  if (preferred) return preferred
  const mainCandidates = candidates.filter((element) => element.closest('main'))
  return [...(mainCandidates.length > 0 ? mainCandidates : candidates)].sort((first, second) => {
    const a = first.getBoundingClientRect()
    const b = second.getBoundingClientRect()
    return a.top - b.top || a.left - b.left
  })[0] ?? null
}

function focusElement(element: HTMLElement): void {
  element.focus({ preventScroll: true })
  // 横向片单/弹层内部也要跟随焦点滚动，但不把整个页面强制居中。
  element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/**
 * 把焦点移动到方向键对应的下一站；返回 false 时调用方应保留默认滚动行为。
 */
export function moveSpatialFocus(direction: SpatialDirection): boolean {
  if (typeof document === 'undefined') return false
  const dialog = openDialog()
  const scope: ParentNode = dialog ?? document
  const candidates = focusableElements(scope)
  if (candidates.length === 0) return false

  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const current = active && candidates.includes(active) ? active : null
  if (!current) {
    const target = defaultFocus(candidates)
    if (!target) return false
    focusElement(target)
    return true
  }

  const target = chooseSpatialCandidate(
    candidateFor(current).rect,
    candidates.filter((element) => element !== current).map(candidateFor),
    direction
  )
  if (!target) return false
  focusElement(target)
  return true
}
