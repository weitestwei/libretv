/** Synthetic postMessage bridge for offline smoke tests and UI previews. No I/O or real URLs. */
const fault = process.argv.find((arg) => arg.startsWith('--android-web-smoke-fault='))?.split('=')[1] ?? ''
const manualPreview = process.argv.includes('--manual-update-preview')
const updatePreview = manualPreview || process.argv.includes('--update-preview')
const verificationNotice = '未验证发布者签名；已校验文件大小、SHA-256 和版本，请自行确认后手动安装。'
let updateStatus = {
  phase: updatePreview ? 'idle' : 'unconfigured', currentVersion: '0.6.5', currentVersionCode: 17,
  downloadedBytes: 0, totalBytes: 0,
  ...(manualPreview ? { installAction: 'reveal', verificationNotice } : {})
}
const previewRelease = { version: '0.6.6', publishedAt: '2026-12-07T08:00:00.000Z', notes: '合成预览：此版本与下载均为离线测试数据\n优化搜索首批结果显示\n修复重启后继续观看\n下载完成后手动安装', size: 18000000 }
const sources = [
  { id: 'offline-vod-1', name: '离线夹具源一', api: 'https://source-one.invalid/api.php/provide/vod', enabled: true, createdAt: 1 },
  { id: 'offline-vod-2', name: '离线夹具源二', api: 'https://source-two.invalid/api.php/provide/vod', enabled: true, createdAt: 2 }
]
const calls = []
const failures = []
const ids = new Set()
let prefix
let sessions = 0
let pending = 0
const clone = (value) => JSON.parse(JSON.stringify(value))
function check(condition, message) {
  if (!condition) throw new Error(message)
}
function exactKeys(args, keys) {
  check(JSON.stringify(Object.keys(args).sort()) === JSON.stringify([...keys].sort()), `Unexpected argument keys: ${JSON.stringify(args)}`)
}
function item(key, name, sourceList = sources) {
  return {
    key, name, year: '2026', pic: '', typeName: '合成测试', remarks: '离线夹具',
    sources: sourceList.map((source) => ({
      sourceId: source.id, sourceName: source.name, api: source.api,
      vod: { vod_id: key, vod_name: name, vod_year: '2026', vod_remarks: '离线夹具' }
    }))
  }
}
function dispatch(method, args) {
  switch (method) {
    case 'app.ready':
      exactKeys(args, [])
      return true
    case 'settings.get':
      exactKeys(args, [])
      return {
        requestTimeoutMs: 10000, autoNext: true, rememberProgress: true,
        adFilter: false, defaultUserAgent: 'offline-smoke', searchConcurrency: 2,
        stealth: {
          enabled: false, hotkey: '', panicHotkey: '', template: 'excel',
          hideFromTaskbar: false, contentProtection: false, muteOnBlur: false,
          resumeOnExit: false, trayFallback: false
        }
      }
    case 'history.list':
    case 'favorites.list':
    case 'live.sources.list':
      exactKeys(args, [])
      return []
    case 'updates.status':
      exactKeys(args, [])
      if (updateStatus.phase === 'downloading') {
        updateStatus.downloadedBytes = Math.min(updateStatus.totalBytes, updateStatus.downloadedBytes + (manualPreview ? 500000 : 3000000))
        if (updateStatus.downloadedBytes === updateStatus.totalBytes) {
          updateStatus.phase = 'downloaded'
          if (manualPreview) updateStatus.verificationNotice = verificationNotice
        }
      }
      return clone(updateStatus)
    case 'updates.check':
      exactKeys(args, [])
      if (updatePreview) updateStatus = { ...updateStatus, phase: 'available', release: previewRelease }
      return clone(updateStatus)
    case 'updates.download':
      exactKeys(args, [])
      updateStatus = { ...updateStatus, phase: 'downloading', downloadedBytes: 0, totalBytes: previewRelease.size }
      return clone(updateStatus)
    case 'updates.cancel':
      exactKeys(args, [])
      updateStatus = { ...updateStatus, phase: 'available', downloadedBytes: 0 }
      return clone(updateStatus)
    case 'updates.install':
      exactKeys(args, [])
      updateStatus = { ...updateStatus, phase: 'downloaded', error: manualPreview
        ? '离线界面预览：已验证打开下载位置入口，未打开真实文件夹或执行安装包'
        : '离线界面预览：已验证安装入口，未启动系统安装器' }
      return clone(updateStatus)
    case 'system.cacheStats':
      exactKeys(args, [])
      return { entries: 0, bytes: 0, hits: 0, misses: 0, videoBytes: 0 }
    case 'system.version':
      exactKeys(args, [])
      return updatePreview ? '0.6.5' : 'offline-smoke'
    case 'sources.list':
      exactKeys(args, [])
      return clone(sources)
    case 'sources.update': {
      exactKeys(args, ['id', 'enabled'])
      const source = sources.find((source) => source.id === args.id)
      check(source && typeof args.enabled === 'boolean', 'Invalid sources.update payload')
      if (fault === 'source-update') throw new Error('Injected sources.update failure')
      source.enabled = args.enabled
      return clone(source)
    }
    case 'vod.home':
      exactKeys(args, ['force'])
      check(typeof args.force === 'boolean', 'vod.home.force must be boolean')
      return {
        rows: [{ key: 'latest', title: '离线首页榜单', items: [item('offline-home', '离线首页影片')] }],
        updatedAt: 1, cached: false, stale: false
      }
    case 'vod.cancelSearch':
      exactKeys(args, ['requestId'])
      return true
    case 'vod.searchPage': {
      exactKeys(args, typeof args.requestId === 'string' ? ['keyword', 'page', 'requestId'] : ['keyword', 'page'])
      check(args.keyword === '离线合约', 'Search keyword was not submitted by the UI')
      check(args.page === 1 || args.page === 2, 'Unexpected search page')
      if (fault === 'search-response') return [] // Old array contract must NOT pass the gate.
      const enabled = sources.filter((source) => source.enabled)
      return {
        keyword: args.keyword, page: args.page, pageCount: 2, total: 2, cached: false, hasMore: args.page < 2,
        items: [item(`offline-search-${args.page}`, args.page === 1 ? '离线搜索影片一' : '离线搜索影片二', enabled)],
        stats: enabled.map((source) => ({
          sourceId: source.id, sourceName: source.name, count: 1, tookMs: 7, ok: true
        }))
      }
    }
    default:
      throw new Error(`Unimplemented fixture method (no network fallback): ${method}`)
  }
}
function emit(payload) {
  check(typeof bridge.onmessage === 'function', 'Android onmessage handler missing')
  bridge.onmessage({ data: JSON.stringify(payload) })
}
function reply(call, id, result) {
  // Match native async JSON transport, not direct calls to the application's API.
  const encoded = JSON.stringify(result)
  setTimeout(() => {
    try {
      emit({ type: 'callback', prefix, id, result: encoded })
      call.replied = true
    } catch (err) {
      failures.push(`Callback: ${err.message}`)
    } finally {
      pending -= 1
    }
  }, 0)
}
const bridge = {
  onmessage: null,
  postMessage(message) {
    let payload
    let call
    try {
      payload = JSON.parse(message)
      check(payload && typeof payload === 'object', 'Invalid bridge envelope')
      if (payload.type === 'session') {
        check(typeof payload.prefix === 'string' && /^[a-f0-9]{32}$/.test(payload.prefix), 'Invalid document prefix')
        check(!prefix || prefix === payload.prefix, 'Unexpected bridge document change')
        prefix = payload.prefix
        sessions += 1
        setTimeout(() => {
          try { emit({ type: 'ready', prefix }) } catch (err) { failures.push(err.message) }
        }, 0)
        return
      }
      if (payload.type === 'pagehide') return
      check(payload.type === 'invoke' && prefix, 'Invocation before session handshake')
      check(typeof payload.id === 'string' && payload.id.startsWith(`cb_${prefix}_`) && !ids.has(payload.id), 'Invalid/duplicate callback ID')
      ids.add(payload.id)
      check(typeof payload.method === 'string' && typeof payload.args === 'string', 'Invalid invocation envelope')
      const args = JSON.parse(payload.args)
      check(args && !Array.isArray(args) && typeof args === 'object', 'Arguments must be a JSON object')
      call = { method: payload.method, args, replied: false }
      calls.push(call)
      pending += 1
      if (fault === 'search-timeout' && payload.method === 'vod.searchPage') return
      const data = dispatch(payload.method, args)
      reply(call, payload.id, { ok: true, data })
    } catch (err) {
      failures.push(`Bridge: ${err.message}`)
      if (call) reply(call, payload.id, { ok: false, error: err.message })
    }
  }
}
globalThis.NativeBridge = bridge
globalThis.__androidWebSmoke = {
  snapshot: () => clone({ calls, failures, sources, sessions, pending })
}
window.addEventListener('error', (event) => failures.push(`Renderer: ${event.message || 'resource error'}`))
window.addEventListener('unhandledrejection', (event) => failures.push(`Unhandled rejection: ${event.reason?.stack || event.reason}`))
