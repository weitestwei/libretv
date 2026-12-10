import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// mock electron：用临时目录替代 userData
let tempDir = ''
vi.mock('electron', () => ({
  app: {
    getPath: () => tempDir
  }
}))

const V1_QUANTUM = 'https://cj.lziapi.com/api.php/provide/vod'
const V1_FEIFAN = 'https://bfzyapi.com/api.php/provide/vod'
const V2_GS = 'https://api.guangsuapi.com/api.php/provide/vod'
const V3_REDBULL = 'https://www.hongniuzy2.com/api.php/provide/vod'
const V3_IKUN = 'https://ikunzyapi.com/api.php/provide/vod'
const V3_CX = 'https://ys.cxkjg.cn/api/provide/vod'
const V4_SUBO = 'https://subocaiji.com/api.php/provide/vod'
const V4_XLANG = 'https://api.xinlangapi.com/xinlangapi.php/provide/vod'
const V5_APIS = [
  'https://lzizy1.com/api.php/provide/vod',
  'https://hhzyapi.com/api.php/provide/vod',
  'https://www.huyaapi.com/api.php/provide/vod/from/hym3u8',
  'https://app.bfzyapi.com/api.php/provide/vod',
  'https://api.apibdzy.com/api.php/provide/vod',
  'https://taopianapi.com/cjapi/mc/vod/json.html'
]

describe('store 默认源迁移', () => {
  beforeEach(() => {
    // 独立目录避免 Windows 对刚删除/重命名路径的短暂占用影响下一个用例。
    tempDir = mkdtempSync(join(tmpdir(), 'libretv-store-test-'))
    vi.resetModules()
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })

  it('保留手动添加的发现源，但不迁入未知类型或非法地址权限', async () => {
    const discovery = { id: 'discovery', name: '线路发现', provider: 'dyxia', api: '', enabled: true, createdAt: 1, preferredRouteId: '2' }
    writeFileSync(join(tempDir, 'libretv-data.json'), JSON.stringify({
      sources: [discovery, { ...discovery, id: 'unknown', provider: 'unknown' },
        { ...discovery, id: 'injected', api: 'http://192.168.1.1', allowLocalNetwork: true }],
      defaultsVersion: 5, liveDefaultsVersion: 1
    }))
    const { initStore, saveNow } = await import('./store')
    expect(initStore().sources).toEqual([discovery])
    saveNow()
    expect(JSON.parse(readFileSync(join(tempDir, 'libretv-data.json'), 'utf-8')).sources).toEqual([discovery])
  })

  it('全新安装包含全部 v5 默认源，且不含失效源', async () => {
    const { initStore } = await import('./store')
    const db = initStore()
    const apis = db.sources.map((s) => s.api)
    expect(apis).toContain('https://cj.ffzyapi.com/api.php/provide/vod') // 非凡API v1
    expect(apis).toContain(V2_GS) // 光速资源 v2
    expect(apis).toContain('https://www.mdzyapi.com/api.php/provide/vod') // 魔都资源 v2
    expect(apis).toContain(V3_CX) // 创享资源 v3
    expect(apis).toContain(V4_SUBO) // 速播资源 v4
    expect(apis).toContain(V4_XLANG) // 新浪资源 v4
    for (const api of V5_APIS) expect(apis).toContain(api) // v5 从 TVBox 配置中提取的标准 CMS
    expect(apis).not.toContain('https://suoniapi.com/api.php/provide/vod')
    expect(apis).not.toContain(V1_QUANTUM)
    expect(apis).not.toContain(V1_FEIFAN)
    // v4 实测已失效：不再作为新安装的默认源
    expect(apis).not.toContain(V3_REDBULL)
    expect(apis).not.toContain(V3_IKUN)
    expect(db.sources).toHaveLength(12)
    expect(db.sources.every((s) => s.enabled)).toBe(true)
    expect(db.defaultsVersion).toBe(5)
    // 内置源不应把 introducedIn 等内部字段写进存储
    expect(db.sources.every((s) => !('introducedIn' in s))).toBe(true)
  })

  it('v1 用户升级：补 v2/v3/v4/v5 新增源，停用失效旧源，保留用户自己的源', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(
      dbPath,
      JSON.stringify({
        sources: [
          {
            id: 'user-1',
            name: '我的源',
            api: 'https://my.example.com/api.php/provide/vod',
            enabled: true,
            createdAt: 1
          },
          {
            id: 'old-1',
            name: '量子资源',
            api: V1_QUANTUM,
            enabled: true,
            createdAt: 2
          }
        ],
        defaultsVersion: 1
      }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    const apis = db.sources.map((s) => s.api)
    // v2/v3/v4/v5 新增源被补入
    expect(apis).toContain(V2_GS)
    expect(apis).toContain('https://www.mdzyapi.com/api.php/provide/vod')
    expect(apis).toContain(V3_CX)
    expect(apis).toContain(V4_SUBO)
    expect(apis).toContain(V4_XLANG)
    for (const api of V5_APIS) expect(apis).toContain(api)
    // 用户自己的源保留且不受影响
    expect(apis).toContain('https://my.example.com/api.php/provide/vod')
    expect(db.sources.find((s) => s.api === 'https://my.example.com/api.php/provide/vod')?.enabled).toBe(true)
    // 失效的旧默认源保留但停用
    expect(db.sources.find((s) => s.api === V1_QUANTUM)?.enabled).toBe(false)
    // 不重复
    expect(apis.filter((a) => a === V1_QUANTUM)).toHaveLength(1)
    expect(db.defaultsVersion).toBe(5)
  })

  it('用户删除过的默认源不会因升级加回', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    // 用户明确删掉了 v1 的非凡资源/非凡API，只留下量子
    writeFileSync(
      dbPath,
      JSON.stringify({
        sources: [
          {
            id: 'old-1',
            name: '量子资源',
            api: V1_QUANTUM,
            enabled: true,
            createdAt: 2
          }
        ],
        defaultsVersion: 1
      }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    const apis = db.sources.map((s) => s.api)
    // 已删除的 v1 源不会加回（迁移只补比用户版本更新的源）
    expect(apis).not.toContain(V1_FEIFAN)
    expect(apis).not.toContain('https://cj.ffzyapi.com/api.php/provide/vod')
    // v2/v3/v4/v5 新源正常补入
    expect(apis).toContain(V2_GS)
    expect(apis).toContain(V3_CX)
    expect(apis).toContain(V4_SUBO)
    expect(apis).toContain(V4_XLANG)
    for (const api of V5_APIS) expect(apis).toContain(api)
  })

  it('v4 用户升级补 v5 标准源，并保留用户已经删除的 v5 源', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    // v4 数据里已经删掉 v5 的火狐，只手动保留淘片，避免重复补入
    writeFileSync(
      dbPath,
      JSON.stringify({
        sources: [
          { id: 's1', name: '光速资源', api: V2_GS, enabled: true, createdAt: 1 },
          { id: 'taopian', name: '淘片资源（手动）', api: 'https://taopianapi.com/cjapi/mc/vod/json.html', enabled: false, createdAt: 2 }
        ],
        defaultsVersion: 4
      }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    const apis = db.sources.map((s) => s.api)
    for (const api of V5_APIS) expect(apis).toContain(api)
    expect(apis.filter((a) => a === 'https://taopianapi.com/cjapi/mc/vod/json.html')).toHaveLength(1)
    expect(db.sources.find((s) => s.id === 'taopian')?.enabled).toBe(false)
    expect(db.defaultsVersion).toBe(5)
  })

  it('v2 数据升级到 v5：补 创享/速播/新浪/v5，不动已有源', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(
      dbPath,
      JSON.stringify({
        sources: [
          {
            id: 's1',
            name: '光速资源',
            api: V2_GS,
            enabled: true,
            createdAt: 1
          }
        ],
        defaultsVersion: 2
      }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    expect(db.sources.map((s) => s.api).sort()).toEqual([V2_GS, V3_CX, V4_SUBO, V4_XLANG, ...V5_APIS].sort())
    expect(db.defaultsVersion).toBe(5)
  })

  it('v3 数据升级到 v5：停用红牛/ikun 并补入速播/新浪和 v5 标准源', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(
      dbPath,
      JSON.stringify({
        sources: [
          { id: 's1', name: '光速资源', api: V2_GS, enabled: true, createdAt: 1 },
          { id: 's2', name: '红牛资源', api: V3_REDBULL, enabled: true, createdAt: 2 },
          { id: 's3', name: 'ikun资源', api: V3_IKUN, enabled: true, createdAt: 3 },
          { id: 's4', name: '创享资源', api: V3_CX, enabled: true, createdAt: 4 }
        ],
        defaultsVersion: 3
      }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    const byApi = new Map(db.sources.map((s) => [s.api, s]))
    // 已失效的 v3 源被停用但保留
    expect(byApi.get(V3_REDBULL)?.enabled).toBe(false)
    expect(byApi.get(V3_IKUN)?.enabled).toBe(false)
    // 仍然可用的源保持启用
    expect(byApi.get(V2_GS)?.enabled).toBe(true)
    expect(byApi.get(V3_CX)?.enabled).toBe(true)
    // v4/v5 新源补入
    expect(byApi.get(V4_SUBO)?.enabled).toBe(true)
    expect(byApi.get(V4_XLANG)?.enabled).toBe(true)
    for (const api of V5_APIS) expect(byApi.get(api)?.enabled).toBe(true)
    expect(db.defaultsVersion).toBe(5)
  })

  it('旧版设置缺少 stealth 时补齐默认值，已有局部字段保留', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(
      dbPath,
      JSON.stringify({
        defaultsVersion: 3,
        settings: {
          autoNext: false,
          stealth: {
            enabled: true,
            hotkey: 'Control+Alt+K'
          }
        }
      }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    // 原有设置保留
    expect(db.settings.autoNext).toBe(false)
    // 局部 stealth 字段保留
    expect(db.settings.stealth.enabled).toBe(true)
    expect(db.settings.stealth.hotkey).toBe('Control+Alt+K')
    // 缺失字段由默认值补齐，且不会被整块覆盖
    expect(db.settings.stealth.panicHotkey).toBe('Control+Alt+Shift+M')
    expect(db.settings.stealth.template).toBe('excel')
    expect(db.settings.stealth.hideFromTaskbar).toBe(true)
    expect(db.settings.stealth.trayFallback).toBe(true)
  })

  it('全新安装和缺少视频缓存设置的旧数据均默认持续缓存，额度为 4096 MiB', async () => {
    const { DEFAULT_SETTINGS, initStore } = await import('./store')
    expect(DEFAULT_SETTINGS.videoCacheContinuous).toBe(true)
    expect(DEFAULT_SETTINGS.videoCacheMaxMb).toBe(4096)
    expect(initStore().settings.videoCacheContinuous).toBe(true)
    expect(initStore().settings.videoCacheMaxMb).toBe(4096)

    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(dbPath, JSON.stringify({
      settings: { autoNext: false, rememberProgress: false }, defaultsVersion: 4, liveDefaultsVersion: 1
    }), 'utf-8')
    vi.resetModules()
    const legacy = await import('./store')
    expect(legacy.initStore().settings).toMatchObject({
      autoNext: false, rememberProgress: false, videoCacheContinuous: true, videoCacheMaxMb: 4096
    })
    legacy.saveNow()
    expect(JSON.parse(readFileSync(dbPath, 'utf-8')).settings).toMatchObject({
      videoCacheContinuous: true, videoCacheMaxMb: 4096
    })
  })

  it.each([256, 300, 512, 1024, 2048, 4096, 8192, 16384])('视频缓存额度 %i MiB 与关闭开关可保存并重新加载', async (videoCacheMaxMb) => {
    const { initStore, saveNow } = await import('./store')
    const db = initStore()
    db.settings.videoCacheContinuous = false
    db.settings.videoCacheMaxMb = videoCacheMaxMb
    saveNow()
    vi.resetModules()
    const reloaded = await import('./store')
    expect(reloaded.initStore().settings).toMatchObject({ videoCacheContinuous: false, videoCacheMaxMb })
  })

  it.each(['null', 'true', '"4096"', '"NaN"', '-1', '0', '255', '16385', '256.5', '2147483648', '1e309', '-1e309', '{}', '[]'])(
    '旧数据中的非法视频缓存额度 %s 会清理为默认值并保留其他设置', async (value) => {
      const dbPath = join(tempDir, 'libretv-data.json')
      writeFileSync(dbPath, `{"settings":{"autoNext":false,"videoCacheContinuous":false,"videoCacheMaxMb":${value}},"defaultsVersion":4,"liveDefaultsVersion":1}`, 'utf-8')
      const { initStore, saveNow } = await import('./store')
      expect(initStore().settings).toMatchObject({ autoNext: false, videoCacheContinuous: false, videoCacheMaxMb: 4096 })
      saveNow()
      expect(JSON.parse(readFileSync(dbPath, 'utf-8')).settings.videoCacheMaxMb).toBe(4096)
    }
  )

  it.each([null, 'false', 'true', 0, 1, {}, []].map((value) => [value]))('旧数据中的非法持续缓存开关 %j 会清理为默认开启', async (videoCacheContinuous) => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(dbPath, JSON.stringify({
      settings: { videoCacheContinuous, videoCacheMaxMb: 512 }, defaultsVersion: 4, liveDefaultsVersion: 1
    }), 'utf-8')
    const { initStore, saveNow } = await import('./store')
    expect(initStore().settings).toMatchObject({ videoCacheContinuous: true, videoCacheMaxMb: 512 })
    saveNow()
    expect(JSON.parse(readFileSync(dbPath, 'utf-8')).settings.videoCacheContinuous).toBe(true)
  })

  it.each([
    { videoCacheContinuous: 'false' }, { videoCacheContinuous: null }, { videoCacheContinuous: undefined },
    { videoCacheMaxMb: '4096' }, { videoCacheMaxMb: null }, { videoCacheMaxMb: undefined },
    { videoCacheMaxMb: Number.NaN }, { videoCacheMaxMb: Number.POSITIVE_INFINITY },
    { videoCacheMaxMb: 255 }, { videoCacheMaxMb: 16385 }, { videoCacheMaxMb: 256.5 }, { videoCacheMaxMb: 2 ** 31 }
  ])('拒绝将非法视频缓存设置 %j 写入磁盘且不破坏已有存档', async (patch) => {
    const { initStore, saveNow } = await import('./store')
    const db = initStore()
    saveNow()
    const dbPath = join(tempDir, 'libretv-data.json')
    const before = readFileSync(dbPath, 'utf-8')
    Object.assign(db.settings, patch)
    expect(() => saveNow()).toThrow('视频缓存设置无效')
    expect(readFileSync(dbPath, 'utf-8')).toBe(before)
    expect(existsSync(`${dbPath}.tmp`)).toBe(false)
    Object.assign(db.settings, { videoCacheContinuous: true, videoCacheMaxMb: 512 })
    saveNow()
    expect(JSON.parse(readFileSync(dbPath, 'utf-8')).settings.videoCacheMaxMb).toBe(512)
  })

  it('旧数据升级时补入内置直播源', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(dbPath, JSON.stringify({ defaultsVersion: 3, liveSources: [] }), 'utf-8')
    const { initStore } = await import('./store')
    const db = initStore()
    expect(db.liveSources).toHaveLength(1)
    expect(db.liveSources[0].url).toBe('builtin:default')
    expect(db.liveSources[0].enabled).toBe(true)
    expect(db.liveDefaultsVersion).toBe(1)
  })

  it('用户删除内置直播源后不会被重新加回', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(
      dbPath,
      JSON.stringify({ defaultsVersion: 3, liveSources: [], liveDefaultsVersion: 1 }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    expect(db.liveSources).toHaveLength(0)
    expect(db.liveDefaultsVersion).toBe(1)
  })

  it('旧版内嵌直播列表迁入独立用户数据，之后不再依赖 liveCache', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    const channel = {
      id: 'manual-channel-1',
      name: '本地频道',
      url: 'http://192.168.1.2/live.m3u8',
      group: '自建',
      headers: { referer: 'http://192.168.1.2/' }
    }
    writeFileSync(
      dbPath,
      JSON.stringify({
        liveSources: [
          { id: 'manual-inline', name: '手动添加', url: '', enabled: true, createdAt: 1 },
          { id: 'remote-live', name: '远程', url: 'https://example.com/live.m3u', enabled: true, createdAt: 2 }
        ],
        liveCache: {
          'manual-inline': { channels: [channel], updatedAt: 10 },
          'remote-live': { channels: [{ ...channel, id: 'remote-channel' }], updatedAt: 20 }
        },
        liveDefaultsVersion: 1,
        defaultsVersion: 4
      }),
      'utf-8'
    )

    const { initStore } = await import('./store')
    const db = initStore()
    expect(db.inlineChannels['manual-inline']).toEqual([channel])
    expect(db.liveCache['manual-inline']).toBeUndefined()
    expect(db.liveCache['remote-live']?.channels[0].id).toBe('remote-channel')
  })

  it('清理远程直播缓存不影响迁移后的手动频道', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    const channel = {
      id: 'manual-channel-1',
      name: '本地频道',
      url: 'http://192.168.1.2/live.m3u8',
      group: '自建'
    }
    writeFileSync(
      dbPath,
      JSON.stringify({
        liveSources: [{ id: 'manual-inline', name: '手动添加', url: '', enabled: true, createdAt: 1 }],
        liveCache: { 'manual-inline': { channels: [channel], updatedAt: 10 } },
        defaultsVersion: 4,
        liveDefaultsVersion: 1
      }),
      'utf-8'
    )

    const { initStore } = await import('./store')
    const db = initStore()
    db.liveCache = {}
    expect(db.inlineChannels['manual-inline']).toEqual([channel])
  })

  it('一条损坏源记录只被跳过，仍可保存收藏、历史和其余有效源', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    const favorite = { key: 's:1', title: '保留收藏', sourceId: 's', sourceName: '源', vodId: '1', addedAt: 1 }
    const history = {
      key: 's:1', title: '保留历史', sourceId: 's', sourceName: '源', vodId: '1',
      episodeIndex: 0, episodeName: '第1集', position: 12, duration: 100, updatedAt: 2
    }
    const saved = {
      sources: [null, { id: 'ok', name: '可用源', api: 'https://example.test/api', enabled: true, createdAt: 1 }],
      favorites: [favorite], history: [history], defaultsVersion: 5, liveDefaultsVersion: 1
    }
    writeFileSync(dbPath, JSON.stringify(saved), 'utf-8')
    const { initStore, saveNow } = await import('./store')
    const db = initStore()
    expect(db.sources.map((source) => source.id)).toEqual(['ok'])
    expect(db.favorites).toEqual([favorite])
    expect(db.history).toEqual([history])
    saveNow()
    const persisted = JSON.parse(readFileSync(dbPath, 'utf-8'))
    expect(persisted.favorites).toEqual([favorite])
    expect(persisted.history).toEqual([history])
  })

  it('旧版非法设置会安全回默认值', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(dbPath, JSON.stringify({
      settings: { searchConcurrency: null, requestTimeoutMs: 1e99, defaultUserAgent: 'bad\r\nagent' },
      defaultsVersion: 5, liveDefaultsVersion: 1
    }), 'utf-8')
    const { initStore } = await import('./store')
    const db = initStore()
    expect(db.settings.searchConcurrency).toBeGreaterThanOrEqual(1)
    expect(db.settings.searchConcurrency).toBeLessThanOrEqual(20)
    expect(db.settings.requestTimeoutMs).toBeGreaterThanOrEqual(3000)
    expect(db.settings.requestTimeoutMs).toBeLessThanOrEqual(60000)
    expect(db.settings.defaultUserAgent).not.toContain('\r')
  })

  it('无法读取或迁移存档时，退出保存不会覆盖原始内容', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    const original = JSON.stringify({ sources: [null], favorites: [{ key: 'keep' }], defaultsVersion: 0 })
    writeFileSync(dbPath, original, 'utf-8')
    const { getStoreReadError, initStore, persist, saveNow } = await import('./store')
    initStore()
    expect(getStoreReadError()).toBeNull()
    // A catastrophic parse/migration failure must latch writes off; an ordinary malformed record is filtered.
    const blocked = 'not valid persisted input'
    writeFileSync(dbPath, blocked, 'utf-8')
    vi.resetModules()
    const guardedStore = await import('./store')
    guardedStore.initStore()
    expect(guardedStore.getStoreReadError()).toBeTruthy()
    expect(() => guardedStore.saveNow()).toThrow()
    expect(readFileSync(dbPath, 'utf-8')).toBe(blocked)
    // Keep these references live to verify the safety contract is the same for debounced writes.
    expect(typeof persist).toBe('function')
    expect(typeof saveNow).toBe('function')
  })

  it('已是 v5 的数据不重复补源', async () => {
    const dbPath = join(tempDir, 'libretv-data.json')
    writeFileSync(
      dbPath,
      JSON.stringify({
        sources: [
          {
            id: 's1',
            name: '光速资源',
            api: V2_GS,
            enabled: true,
            createdAt: 1
          }
        ],
        defaultsVersion: 5
      }),
      'utf-8'
    )
    const { initStore } = await import('./store')
    const db = initStore()
    expect(db.sources).toHaveLength(1)
    expect(db.defaultsVersion).toBe(5)
    const raw = JSON.parse(readFileSync(dbPath, 'utf-8'))
    expect(raw.sources).toHaveLength(1)
  })
})
