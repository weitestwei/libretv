/**
 * 预检用 preload：在页面脚本执行前注入 NativeBridge mock。
 * contextIsolation=false 时，preload 与页面共享同一个 window，且先于页面脚本执行。
 */
const calls = []
globalThis.__mockCalls = calls

function respond (id, data) {
  setTimeout(() => {
    if (globalThis.__nativeCallback) {
      globalThis.__nativeCallback(id, JSON.stringify({ ok: true, data }))
    }
  }, 20)
}

globalThis.NativeBridge = {
  invoke (method, argsJson, cb) {
    calls.push(method)
    const args = argsJson ? JSON.parse(argsJson) : {}
    void args
    switch (method) {
      case 'settings.get':
        return respond(cb, {
          requestTimeoutMs: 10000,
          autoNext: true,
          rememberProgress: true,
          adFilter: false,
          defaultUserAgent: 'UA',
          searchConcurrency: 10
        })
      case 'sources.list':
        return respond(cb, [
          { id: 's1', name: '量子资源', api: 'https://a/api.php/provide/vod', enabled: true, createdAt: 1 },
          { id: 's2', name: '光速资源', api: 'https://b/api.php/provide/vod', enabled: true, createdAt: 2 }
        ])
      case 'history.list':
        return respond(cb, [])
      case 'favorites.list':
        return respond(cb, [])
      case 'live.sources.list':
        return respond(cb, [])
      case 'live.favorites.list':
        return respond(cb, [])
      case 'vod.search':
        return respond(cb, [
          {
            key: 'xj',
            name: '仙逆',
            year: '2024',
            remarks: '更新至162集',
            pic: '',
            sources: [
              {
                sourceId: 's1',
                sourceName: '量子资源',
                api: 'https://a/api.php/provide/vod',
                vod: { vod_id: 1, vod_name: '仙逆' }
              }
            ]
          }
        ])
      case 'vod.detail':
        return respond(cb, {
          vod_id: 1,
          vod_name: '仙逆',
          vod_play_from: 'lzm3u8',
          vod_play_url: '第1集$https://x/1.m3u8#第2集$https://x/2.m3u8'
        })
      case 'vod.resolvePlay':
        return respond(cb, { url: 'https://x/1.m3u8', referer: 'https://a/', userAgent: 'UA', kind: 'hls' })
      default:
        return respond(cb, null)
    }
  }
}
