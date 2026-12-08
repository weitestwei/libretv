import { describe, expect, it, vi } from 'vitest'
import { SegmentPrefetcher, parseRangeHeader } from './prefetch'
import type { PrefetchFetcher } from './prefetch'

const SEG = (i: number): string => `https://cdn.example.com/v/a/seg${i}.ts`
const KEY = 'https://cdn.example.com/v/a/key.bin'
const INIT = 'https://cdn.example.com/v/a/init.mp4'
const CTX = { referer: 'https://api.example.com/', userAgent: 'UA' }

/** 造一个可手动控制完成的假 fetcher */
function makeFetcher(): {
  fetcher: PrefetchFetcher
  calls: string[]
  signals: Map<string, AbortSignal | undefined>
  resolve: (url: string, body: string) => void
  reject: (url: string) => void
  waiters: Map<string, { resolve: (r: { body: Buffer } | null) => void; reject: (e: Error) => void }>
} {
  const calls: string[] = []
  const signals = new Map<string, AbortSignal | undefined>()
  const waiters = new Map<string, { resolve: (r: { body: Buffer } | null) => void; reject: (e: Error) => void }>()
  const fetcher: PrefetchFetcher = (url, _ctx, signal) => {
    calls.push(url)
    signals.set(url, signal)
    return new Promise((resolve, reject) => {
      waiters.set(url, {
        resolve: (r) => resolve(r ? { ...r, contentType: 'video/mp2t' } : null),
        reject
      })
    })
  }
  return {
    fetcher,
    calls,
    signals,
    waiters,
    resolve: (url, body) => {
      waiters.get(url)?.resolve({ body: Buffer.from(body) })
      waiters.delete(url)
    },
    reject: (url) => {
      waiters.get(url)?.reject(new Error('boom'))
      waiters.delete(url)
    }
  }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('SegmentPrefetcher', () => {
  it('登记 VOD 列表后立即预取开头分片，播放器命中后在途推进', async () => {
    const { fetcher, calls, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 2 })
    const uris = [SEG(0), SEG(1), SEG(2), SEG(3), SEG(4)]
    p.register('https://cdn.example.com/v/a/index.m3u8', uris, true, CTX)
    await flush()
    // 登记时不盲目预取开头；实际起播分片由 hint() 触发
    expect(calls).toEqual([])
    p.hint(SEG(0))
    await flush()
    expect(calls.slice(0, 2)).toEqual([SEG(0), SEG(1)])
    expect(calls.filter((url) => url === SEG(0))).toHaveLength(1)

    // 播放器请求 seg0：命中在途预取，加入同一次下载
    const promise0 = p.waitInflight(SEG(0))
    expect(promise0).toBeDefined()
    resolve(SEG(0), 'zero')
    await flush()
    expect((await promise0)?.body.toString()).toBe('zero')
    // seg0 完成后腾出一个并发位 → 启动 seg2
    expect(calls).toEqual([SEG(0), SEG(1), SEG(2)])

    // 播放器命中 seg0 的缓存 → 代理路径会 hint(seg0)；seg1/seg2 已在途无新变化
    expect(p.get(SEG(0))?.body.toString()).toBe('zero')
    p.hint(SEG(0))
    resolve(SEG(1), 'one')
    await flush()
    expect(p.get(SEG(1))?.body.toString()).toBe('one')

    // 播放器命中 seg1 → hint(seg1) → 窗口前移排队 seg3；seg2 完成后空出并发位，seg3 启动
    p.hint(SEG(1))
    resolve(SEG(2), 'two')
    await flush()
    expect(calls).toContain(SEG(3))
    expect(p.get(SEG(2))?.body.toString()).toBe('two')

    resolve(SEG(3), 'three')
    await flush()
    expect(p.get(SEG(3))?.body.toString()).toBe('three')

    // 继续推进到 seg4
    p.hint(SEG(3))
    await flush()
    expect(calls).toContain(SEG(4))
  })

  it('seek 大跨度跳转：清空旧窗口排队并中止在途预取', async () => {
    const { fetcher, calls, signals } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 2 })
    const uris = Array.from({ length: 12 }, (_, i) => SEG(i))
    p.register('https://cdn.example.com/v/a/index.m3u8', uris, true, CTX)
    p.hint(SEG(0))
    await flush()
    expect(calls).toEqual([SEG(0), SEG(1)])

    // 跳到 seg8：旧窗口的 seg2/seg3 不再预取，新窗口 seg9/seg10 立即开拉
    p.onPlayerRequest(SEG(8))
    p.hint(SEG(8), false)
    await flush()
    expect(calls).toEqual([SEG(0), SEG(1), SEG(9), SEG(10)])
    expect(calls).not.toContain(SEG(2))
    expect(calls).not.toContain(SEG(3))
    // 旧位置的在途下载已被中止，不再占用源站带宽
    expect(signals.get(SEG(0))?.aborted).toBe(true)
    expect(signals.get(SEG(1))?.aborted).toBe(true)
  })

  it('非 VOD（直播）不登记、不缓存', async () => {
    const { fetcher, calls } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher)
    p.register('https://cdn.example.com/live/index.m3u8', [SEG(0), SEG(1)], false, CTX)
    expect(p.isKnownSegment(SEG(0))).toBe(false)
    p.hint(SEG(0))
    await flush()
    expect(calls).toEqual([])
  })

  it('会话未登记的分片不触发预取', async () => {
    const { fetcher, calls } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher)
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    // register 自带冷启动预取；记录下来，未知分片的提示不应增加预取
    const afterRegister = calls.length
    p.hint('https://other.example.com/unknown.ts')
    await flush()
    expect(calls.length).toBe(afterRegister)
  })

  it('登记列表后不盲目预取，实际起播分片才启动窗口', async () => {
    const { fetcher, calls, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 2 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1), SEG(2), SEG(3)], true, CTX)
    await flush()
    expect(calls).toEqual([])
    p.hint(SEG(0))
    await flush()
    expect(calls).toEqual([SEG(0), SEG(1)])
    resolve(SEG(0), 'x')
    await flush()
    expect(calls).toEqual([SEG(0), SEG(1), SEG(2)])
  })

  it('预取失败不进入缓存，等下一位再试', async () => {
    const { fetcher, calls, reject, waiters } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1), SEG(2)], true, CTX)
    await flush()
    // 登记时等待起播请求
    expect(calls).toEqual([])
    p.hint(SEG(0))
    await flush()
    expect(calls).toEqual([SEG(0), SEG(1)])

    reject(SEG(1))
    await flush()
    expect(p.get(SEG(1))).toBeUndefined()
    expect(waiters.has(SEG(1))).toBe(false)

    // 再提示一次仍会重试（不在缓存也不在途）
    p.hint(SEG(0))
    await flush()
    expect(calls.filter((c) => c === SEG(1)).length).toBe(2)
  })

  it('LRU：超过字节上限时逐出最旧', async () => {
    const { fetcher, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 1, maxCacheBytes: 10, maxConcurrent: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1), SEG(2), SEG(3)], true, CTX)
    await flush()
    p.hint(SEG(0)) // 从实际起播片开始窗口：只启动 seg0（并发 1）
    await flush()
    resolve(SEG(0), '0000') // 4 字节
    await flush()
    expect(p.get(SEG(0))?.body.length).toBe(4)

    resolve(SEG(1), '1111') // 再 4 字节 → 共 8 ≤ 10
    await flush()
    p.hint(SEG(1)) // 窗口前移 → 预取 seg2
    await flush()
    resolve(SEG(2), '2222') // 再 4 字节 → 共 12 > 10，逐出最旧（seg0）
    await flush()
    expect(p.get(SEG(0))).toBeUndefined()
    expect(p.get(SEG(1))?.body.toString()).toBe('1111')
    expect(p.get(SEG(2))?.body.toString()).toBe('2222')
    expect(p.stats().cacheBytes).toBe(8)
  })

  it('waitInflight 返回进行中预取的 Promise，完成后结果进缓存', async () => {
    const { fetcher, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    await flush()
    p.hint(SEG(0)) // 从实际起播片开始预取
    await flush()
    const promise = p.waitInflight(SEG(1))
    expect(promise).toBeDefined()
    resolve(SEG(1), 'data')
    const result = await promise
    expect(result?.body.toString()).toBe('data')
    expect(p.get(SEG(1))?.body.toString()).toBe('data')
    // 完成后不再存在在途记录
    expect(p.waitInflight(SEG(1))).toBeUndefined()
  })

  it('换影片时注销旧会话，避免跨影片匹配缓存', async () => {
    const { fetcher } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher)
    for (let i = 0; i < 6; i++) {
      p.register(`https://cdn.example.com/v/${i}/index.m3u8`, [`${SEG(i)}?f=${i}`], true, CTX)
    }
    expect(p.stats().sessions).toBe(1)
    expect(p.isKnownSegment(`${SEG(0)}?f=0`)).toBe(false)
    expect(p.isKnownSegment(`${SEG(5)}?f=5`)).toBe(true)
  })

  it('同影片不同清晰度列表不会清除旧分片缓存', async () => {
    const { fetcher, signals } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher)
    p.register('https://cdn.example.com/v/a/720.m3u8', [SEG(0), SEG(1)], true, CTX)
    p.put(SEG(0), Buffer.from('ready'))
    p.hint(SEG(0))
    await flush()
    p.register('https://cdn.example.com/v/a/1080.m3u8', [`${SEG(0)}?q=1080`], true, CTX)
    expect(p.get(SEG(0))?.body.toString()).toBe('ready')
    expect(signals.get(SEG(0))?.aborted).not.toBe(true)
    expect(signals.get(SEG(1))?.aborted).not.toBe(true)
  })

  it('超过 maxSegmentBytes 的分片不缓存', async () => {
    const { fetcher, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 1, maxSegmentBytes: 4 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    p.hint(SEG(0))
    await flush()
    resolve(SEG(1), '12345678')
    await flush()
    expect(p.get(SEG(1))).toBeUndefined()
    p.clear()
    expect(p.stats().cacheBytes).toBe(0)
  })

  it('clear 后旧的在途预取结果不会写回缓存', async () => {
    const { fetcher, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 1, maxConcurrent: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    p.hint(SEG(0))
    await flush()
    p.clear()
    resolve(SEG(0), 'stale')
    await flush()
    expect(p.get(SEG(0))).toBeUndefined()
    expect(p.stats().inflight).toBe(0)
  })

  it('换集登记新列表时清空旧缓存，避免跨线路复用错误字节', async () => {
    const { fetcher, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 1, maxConcurrent: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    p.hint(SEG(0))
    await flush()
    resolve(SEG(0), 'ep1')
    await flush()
    expect(p.get(SEG(0))?.body.toString()).toBe('ep1')

    p.register('https://cdn.example.com/v/b/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    expect(p.get(SEG(0))).toBeUndefined()
  })

  it('重复登记相同列表和请求头时保留缓存及在途任务', async () => {
    const { fetcher, calls, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 2 })
    const uris = [SEG(0), SEG(1), SEG(2)]
    p.register('https://cdn.example.com/v/a/index.m3u8', uris, true, CTX)
    p.hint(SEG(0))
    await flush()
    resolve(SEG(0), 'cached')
    await flush()

    p.register('https://cdn.example.com/v/a/index.m3u8', [...uris], true, { ...CTX })
    expect(p.get(SEG(0))?.body.toString()).toBe('cached')
    expect(p.waitInflight(SEG(1))).toBeDefined()
    expect(calls.filter((url) => url === SEG(0))).toHaveLength(1)
    expect(calls.filter((url) => url === SEG(1))).toHaveLength(1)
  })

  it('取消当前分片预取会中止信号并清理排队', async () => {
    const { fetcher, signals } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    p.hint(SEG(0))
    await flush()
    p.cancelInflight(SEG(0))
    expect(signals.get(SEG(0))?.aborted).toBe(true)
    // 在途任务要走到 finally 才释放槽位，不能立即造成两个并行请求。
    expect(p.waitInflight(SEG(0))).toBeDefined()
  })

  it('取消后才返回的预取结果不回写缓存', async () => {
    const { fetcher, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    p.hint(SEG(0))
    await flush()
    p.cancelInflight(SEG(0))
    // 上游不响应 abort（真实 fetch 也可能在 abort 同时完成）：结果必须作废。
    resolve(SEG(0), 'late')
    await flush()
    expect(p.get(SEG(0))).toBeUndefined()
    // 旧任务收尾后释放自己的槽位；排队的下一片仍可继续。
    expect(p.waitInflight(SEG(0))).toBeUndefined()
  })

  it('登记 key/init 后优先预取并可命中缓存', async () => {
    const { fetcher, calls, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 1 })
    p.register(
      'https://cdn.example.com/v/a/index.m3u8',
      [SEG(0), SEG(1), SEG(2)],
      true,
      CTX,
      [4, 4, 4],
      [{ url: KEY, kind: 'key' }, { url: INIT, kind: 'map' }]
    )
    await flush()
    // 辅助资源优先占用并发槽，媒体分片不会抢先开始
    expect(calls).toEqual([KEY])
    resolve(KEY, 'key-bytes')
    await flush()
    expect(calls).toEqual([KEY, INIT])
    resolve(INIT, 'init-bytes')
    await flush()

    expect(p.get(KEY)?.body.toString()).toBe('key-bytes')
    expect(p.get(INIT)?.body.toString()).toBe('init-bytes')
    expect(p.isKnownSegment(KEY)).toBe(true)
    expect(p.auxKind(INIT)).toBe('map')
    expect(p.auxKind(SEG(0))).toBeUndefined()
    // 不把 key/init 当成分片推进窗口
    expect(calls).toEqual([KEY, INIT])
  })

  it('seek 大跨度只放弃媒体窗口，在途 key/init 继续完成', async () => {
    const { fetcher, calls, signals, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 2 })
    const uris = Array.from({ length: 10 }, (_, i) => SEG(i))
    p.register(
      'https://cdn.example.com/v/a/index.m3u8',
      uris,
      true,
      CTX,
      Array(10).fill(10),
      [{ url: KEY, kind: 'key' }]
    )
    await flush()
    p.hint(SEG(0))
    await flush()
    expect(calls).toContain(SEG(0))

    p.hint(SEG(8))
    await flush()
    expect(signals.get(KEY)?.aborted).not.toBe(true)
    expect(signals.get(SEG(0))?.aborted).toBe(true)

    resolve(KEY, 'key-bytes')
    await flush()
    expect(p.get(KEY)?.body.toString()).toBe('key-bytes')
  })

  it('重复登记时辅助资源变化会重新排队', async () => {
    const { fetcher, calls, resolve } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 1, maxConcurrent: 1 })
    const otherKey = 'https://cdn.example.com/v/a/key2.bin'
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX, [4, 4], [{ url: KEY, kind: 'key' }])
    await flush()
    resolve(KEY, 'k1')
    await flush()

    p.register(
      'https://cdn.example.com/v/a/index.m3u8',
      [SEG(0), SEG(1)],
      true,
      CTX,
      [4, 4],
      [{ url: otherKey, kind: 'key' }]
    )
    await flush()
    expect(calls).toContain(otherKey)
  })

  it('按秒预热 seek：立即从目标分片开始拉取并放弃旧窗口', async () => {
    const { fetcher, calls } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 2 })
    // 10 个分片，每片 10 秒 → 第 55 秒落在第 6 片
    const uris = Array.from({ length: 10 }, (_, i) => SEG(i))
    p.register('https://cdn.example.com/v/a/index.m3u8', uris, true, CTX, Array(10).fill(10))
    p.hint(SEG(0))
    await flush()

    expect(p.warmForTime('https://cdn.example.com/v/a/index.m3u8', 55, 2)).toBe(true)
    await flush()
    // 旧位置的在途下载被中止，新窗口从第 6 片开始
    expect(calls).toContain(SEG(5))
    expect(calls).toContain(SEG(6))
  })

  it('缺少分片时长时按秒预热不生效', async () => {
    const { fetcher } = makeFetcher()
    const p = new SegmentPrefetcher(fetcher)
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1)], true, CTX)
    expect(p.warmForTime('https://cdn.example.com/v/a/index.m3u8', 30)).toBe(false)
  })

  it('fetcher 同步抛错也不影响后续预取', async () => {
    const calls: string[] = []
    const fetcher: PrefetchFetcher = vi.fn((url: string) => {
      calls.push(url)
      if (url.endsWith('seg1.ts')) throw new Error('sync boom')
      return Promise.resolve({ body: Buffer.from('ok') })
    })
    const p = new SegmentPrefetcher(fetcher, { ahead: 2, maxConcurrent: 1 })
    p.register('https://cdn.example.com/v/a/index.m3u8', [SEG(0), SEG(1), SEG(2)], true, CTX)
    p.hint(SEG(0))
    await flush()
    await flush()
    // seg1 同步抛错被吞掉，seg2 正常完成；seg1 被重新排队后再失败一次也已清理
    expect(calls).toContain(SEG(2))
    expect(p.get(SEG(2))?.body.toString()).toBe('ok')
    expect(p.stats().inflight).toBe(0)
  })
})

describe('parseRangeHeader', () => {
  it('解析标准 Range', () => {
    expect(parseRangeHeader('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
    expect(parseRangeHeader('bytes=100-', 1000)).toEqual({ start: 100, end: 999 })
    expect(parseRangeHeader('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
  })

  it('越界时修正 end，起点越界返回 null', () => {
    expect(parseRangeHeader('bytes=0-99999', 1000)).toEqual({ start: 0, end: 999 })
    expect(parseRangeHeader('bytes=1000-', 1000)).toBeNull()
    expect(parseRangeHeader('bytes=500-100', 1000)).toBeNull()
  })

  it('非法输入返回 null', () => {
    expect(parseRangeHeader(undefined, 1000)).toBeNull()
    expect(parseRangeHeader('items=0-1', 1000)).toBeNull()
    expect(parseRangeHeader('bytes=abc-def', 1000)).toBeNull()
  })
})
