/** 播放队列推进规则（纯函数，便于单测） */
import type { RepeatMode } from './types'

export interface QueueStepOptions {
  shuffle: boolean
  repeat: RepeatMode
  /** true = 自然播完自动推进；false = 用户点击下一首 */
  auto: boolean
  random?: () => number
}

/**
 * 计算下一首。
 * - 自动播完且 repeat=off 时返回 null（停止）。
 * - 单曲循环只在自动推进时生效；用户点“下一首”仍然切歌。
 * - 随机模式优先选择与当前不同的曲目。
 */
export function nextTrackId(
  queue: string[],
  currentId: string | null,
  options: QueueStepOptions
): string | null {
  if (queue.length === 0) return null
  const index = currentId ? queue.indexOf(currentId) : -1
  if (index === -1) return queue[0]

  if (options.auto && options.repeat === 'one') return currentId

  if (options.shuffle && queue.length > 1) {
    const random = options.random ?? Math.random
    let next = index
    // 避免极端情况下死循环；最多尝试 12 次后顺序推进
    for (let attempt = 0; attempt < 12 && next === index; attempt += 1) {
      next = Math.floor(random() * queue.length) % queue.length
    }
    if (next === index) next = (index + 1) % queue.length
    return queue[next]
  }

  if (index + 1 < queue.length) return queue[index + 1]
  if (options.auto && options.repeat === 'off') return null
  return queue[0]
}

/** 上一首：队首回绕到队尾 */
export function prevTrackId(queue: string[], currentId: string | null): string | null {
  if (queue.length === 0) return null
  const index = currentId ? queue.indexOf(currentId) : -1
  if (index === -1) return queue[0]
  return queue[(index - 1 + queue.length) % queue.length]
}

/** 在队列中把某首歌插到当前曲目之后（下一首播放） */
export function insertNext(queue: string[], currentId: string | null, trackId: string): string[] {
  const without = queue.filter((id) => id !== trackId)
  const index = currentId ? without.indexOf(currentId) : -1
  if (index === -1) return [trackId, ...without]
  return [...without.slice(0, index + 1), trackId, ...without.slice(index + 1)]
}
