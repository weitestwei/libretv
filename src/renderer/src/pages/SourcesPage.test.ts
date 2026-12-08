import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveSourceConfig, RouteDiscoveryResult, SourceConfig } from '@shared/types'
import {
  buildSourceEditorPayload,
  discoverDyxiaRoutes,
  DyxiaRouteDiscoveryPanel,
  ImportPanel,
  LiveSourceEditor,
  LocalNetworkPermission,
  persistDyxiaRouteSelection,
  SourceEditor
} from './SourcesPage'

const platform = vi.hoisted(() => ({ isAndroid: false }))
vi.mock('../mobile/platform', () => platform)

const source: SourceConfig = {
  id: 'vod-source',
  name: 'Local VOD',
  api: 'http://192.168.1.20:8080/api.php/provide/vod',
  enabled: true,
  createdAt: 0
}

const liveSource: LiveSourceConfig = {
  id: 'live-source',
  name: 'Local live',
  url: 'http://[fd12::20]:8081/live.m3u',
  enabled: true,
  createdAt: 0
}

const dyxiaSource: SourceConfig = {
  id: 'dyxia-source',
  name: '电影侠实验源',
  provider: 'dyxia',
  api: '',
  enabled: true,
  createdAt: 0
}

const callbacks = { onSave: async () => undefined, onCancel: () => undefined }

function checkbox(markup: string): string {
  const input = markup.match(/<input\b[^>]*type="checkbox"[^>]*>/)?.[0]
  expect(input).toBeDefined()
  return input!
}

describe('dyxia renderer discovery UI', () => {
  const discovery: RouteDiscoveryResult = {
    routes: [
      { id: 'route-1', name: '线路 <一>', logic: 'https://logic.example', cache: 'https://cache.example' },
      { id: 'route-2', name: '备用', logic: 'https://logic2.example', cache: 'https://cache2.example' }
    ],
    fetchedAt: 1_700_000_000_000,
    errors: [{ source: 'bootstrap-a', error: '<引导源> 不可用' }]
  }

  it('defaults new sources to CMS and preserves CMS payload fields', () => {
    const markup = renderToStaticMarkup(createElement(SourceEditor, callbacks))
    expect(markup).toContain('<option value="cms" selected="">苹果 CMS</option>')
    expect(markup).toContain('API 地址 *')
    expect(markup).toContain('Referer（防盗链站点填站点首页）')
    expect(markup).toContain('User-Agent（可选，覆盖全局默认）')
    expect(markup).toContain('允许此源访问局域网')

    expect(buildSourceEditorPayload({
      name: 'CMS',
      provider: 'cms',
      api: 'https://cms.example/api.php/provide/vod',
      referer: ' https://cms.example/ ',
      userAgent: '',
      allowLocalNetwork: true
    })).toEqual({
      name: 'CMS',
      api: 'https://cms.example/api.php/provide/vod',
      provider: 'cms',
      referer: 'https://cms.example/',
      userAgent: undefined,
      headers: { referer: 'https://cms.example/', userAgent: undefined },
      allowLocalNetwork: true
    })
  })

  it('renders dyxia editing without CMS-only controls and emits an empty API without LAN consent', () => {
    const markup = renderToStaticMarkup(createElement(SourceEditor, {
      ...callbacks,
      initial: dyxiaSource
    }))
    expect(markup).toContain('电影侠线路发现（实验）')
    expect(markup).toContain('此源仅支持主动线路发现；选中线路后参与首页、关键词搜索、详情与播放。')
    expect(markup).not.toContain('API 地址 *')
    expect(markup).not.toContain('Referer（防盗链站点填站点首页）')
    expect(markup).not.toContain('User-Agent（可选，覆盖全局默认）')
    expect(markup).not.toContain('允许此源访问局域网')
    expect(markup).not.toContain('<select')
    expect(buildSourceEditorPayload({
      name: '实验源',
      provider: 'dyxia',
      api: 'must-not-be-sent',
      referer: 'https://ignored.example',
      userAgent: 'ignored-agent',
      allowLocalNetwork: true
    })).toEqual({ name: '实验源', api: '', provider: 'dyxia' })
  })

  it('does not allow changing provider while editing', () => {
    const markup = renderToStaticMarkup(createElement(SourceEditor, { ...callbacks, initial: source }))
    expect(markup).toContain('源类型')
    expect(markup).toContain('苹果 CMS')
    expect(markup).not.toContain('<select')
    expect(markup).not.toContain('电影侠线路发现（实验）')
  })

  it('renders safe route fields, timestamp, counts, and partial bootstrap errors', () => {
    const onRefresh = vi.fn()
    const onSelect = vi.fn()
    const markup = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: dyxiaSource,
      state: { loading: false, result: discovery },
      onRefresh,
      onSelect
    }))
    expect(markup).toContain('刷新线路')
    expect(markup).toContain('发现 2 条线路')
    expect(markup).toContain('获取时间')
    expect(markup).toContain('线路 &lt;一&gt;')
    expect(markup).toContain('ID：route-1')
    expect(markup).toContain('逻辑：https://logic.example')
    expect(markup).toContain('缓存：https://cache.example')
    expect(markup).toContain('引导源错误（bootstrap-a）：&lt;引导源&gt; 不可用')
    expect(markup).toContain('选择此线路')
    expect(onRefresh).not.toHaveBeenCalled()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('dispatches discovery/selection only for enabled dyxia sources', async () => {
    const discover = vi.fn(async () => discovery)
    await discoverDyxiaRoutes(dyxiaSource, discover)
    expect(discover).toHaveBeenCalledOnce()
    expect(discover).toHaveBeenCalledWith('dyxia-source')

    const selectedSource = { ...dyxiaSource, preferredRouteId: 'route-2' }
    const selectRoute = vi.fn(async () => selectedSource)
    await expect(persistDyxiaRouteSelection(dyxiaSource, 'route-2', selectRoute)).resolves.toEqual(selectedSource)
    expect(selectRoute).toHaveBeenCalledOnce()
    expect(selectRoute).toHaveBeenCalledWith('dyxia-source', 'route-2')

    const disabled = { ...dyxiaSource, enabled: false }
    await expect(discoverDyxiaRoutes(disabled, discover)).rejects.toThrow()
    await expect(persistDyxiaRouteSelection(disabled, 'route-1', selectRoute)).rejects.toThrow()
    await expect(discoverDyxiaRoutes(source, discover)).rejects.toThrow()
    await expect(persistDyxiaRouteSelection(source, 'route-1', selectRoute)).rejects.toThrow()
    expect(discover).toHaveBeenCalledOnce()
    expect(selectRoute).toHaveBeenCalledOnce()
  })

  it('marks a saved preferred route and prevents refreshing/selecting when disabled', () => {
    const selectedMarkup = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: { ...dyxiaSource, preferredRouteId: 'route-1' },
      state: { loading: false, result: discovery },
      onRefresh: () => undefined,
      onSelect: () => undefined
    }))
    expect(selectedMarkup).toContain('已选择')
    expect(selectedMarkup.match(/选择此线路/g)).toHaveLength(1)

    const disabledMarkup = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: { ...dyxiaSource, enabled: false },
      state: { loading: false, result: discovery },
      onRefresh: () => undefined,
      onSelect: () => undefined
    }))
    expect(disabledMarkup).toContain('停用时不能刷新或选择线路。')
    expect(disabledMarkup).toContain('disabled=""')
  })

  it('shows a saved route ID before refresh and blocks selection while loading', () => {
    const saved = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: { ...dyxiaSource, preferredRouteId: 'route-1' },
      onRefresh: () => undefined,
      onSelect: () => undefined
    }))
    expect(saved).toContain('已保存线路选择：')
    expect(saved).toContain('route-1')
    expect(saved).toContain('需刷新重新发现')
    const loading = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: dyxiaSource,
      state: { loading: true, result: discovery },
      onRefresh: () => undefined,
      onSelect: () => undefined
    }))
    const buttons = loading.match(/<button\b[^>]*>/g) ?? []
    expect(buttons).toHaveLength(3)
    expect(buttons.every((button) => button.includes('disabled=""'))).toBe(true)
  })

  it('displays discovery errors, loading and empty results explicitly', () => {
    const error = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: dyxiaSource,
      state: { loading: false, error: 'temporary failure' },
      onRefresh: () => undefined,
      onSelect: () => undefined
    }))
    expect(error).toContain('发现失败：temporary failure')
    const loading = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: dyxiaSource,
      state: { loading: true },
      onRefresh: () => undefined,
      onSelect: () => undefined
    }))
    expect(loading).toContain('线路仅在手动刷新后查询')
    expect(loading).not.toContain('未发现线路')
    const empty = renderToStaticMarkup(createElement(DyxiaRouteDiscoveryPanel, {
      source: dyxiaSource,
      state: { loading: false, result: { routes: [], fetchedAt: discovery.fetchedAt, errors: [] } },
      onRefresh: () => undefined,
      onSelect: () => undefined
    }))
    expect(empty).toContain('发现 0 条线路')
    expect(empty).toContain('未发现线路')
  })
})

describe.each([
  { label: 'desktop', isAndroid: false },
  { label: 'Android', isAndroid: true }
])('manual source LAN permission on $label', ({ isAndroid }) => {
  beforeEach(() => {
    platform.isAndroid = isAndroid
  })

  it('starts unchecked for new VOD and live sources', () => {
    for (const markup of [
      renderToStaticMarkup(createElement(SourceEditor, callbacks)),
      renderToStaticMarkup(createElement(LiveSourceEditor, callbacks))
    ]) {
      expect(checkbox(markup)).not.toContain('checked=')
    }
  })

  it('keeps existing sources without permission unchecked', () => {
    expect(checkbox(renderToStaticMarkup(createElement(SourceEditor, { ...callbacks, initial: source })))).not.toContain('checked=')
    expect(checkbox(renderToStaticMarkup(createElement(LiveSourceEditor, { ...callbacks, initial: liveSource })))).not.toContain('checked=')
  })

  it.each([false, 'true', 'TRUE', 1, '1', {}, [], null].map((value) => [value]))('keeps non-true loaded permission %j unchecked', (allowLocalNetwork) => {
    const initial = { ...source, allowLocalNetwork } as unknown as SourceConfig
    const initialLive = { ...liveSource, allowLocalNetwork } as unknown as LiveSourceConfig
    expect(checkbox(renderToStaticMarkup(createElement(SourceEditor, { ...callbacks, initial })))).not.toContain('checked=')
    expect(checkbox(renderToStaticMarkup(createElement(LiveSourceEditor, { ...callbacks, initial: initialLive })))).not.toContain('checked=')
  })

  it('describes the exact origin and the private address exclusions', () => {
    const markup = renderToStaticMarkup(createElement(LocalNetworkPermission, {
      url: 'https://user:password@lan.example:8443/api.php?token=secret',
      checked: false,
      onChange: () => undefined
    }))
    expect(markup).toContain('<code>https://lan.example:8443</code>')
    expect(markup).toContain('RFC1918')
    expect(markup).toContain('IPv6 ULA')
    expect(markup).toContain('HTTP(S) 接口、订阅列表及同源媒体请求（限支持此权限的播放路径）')
    expect(markup).toContain('localhost、回环或链路本地地址')
    expect(markup).toContain('其他局域网 origin')
    expect(markup).toContain('单独添加对应源并手动授权')
    expect(markup).not.toContain('仅桌面端')
    expect(markup).not.toContain('user:password')
    expect(markup).not.toContain('token=secret')
  })

  it.each([
    'https://192.168.1.20:8080/api',
    'http://192.168.1.21:8080/api',
    'http://192.168.1.20:8081/api'
  ])('requires saving and re-editing after an origin change to %s', (url) => {
    const markup = renderToStaticMarkup(createElement(LocalNetworkPermission, {
      url,
      initialUrl: source.api,
      checked: true,
      onChange: () => undefined
    }))
    expect(checkbox(markup)).not.toContain('checked=')
    expect(checkbox(markup)).toContain('disabled=""')
    expect(markup).toContain('更换协议、主机或端口后，请先保存地址，再重新编辑授权')
  })

  it('keeps consent for path changes at the same origin', () => {
    const markup = renderToStaticMarkup(createElement(LocalNetworkPermission, {
      url: 'http://192.168.1.20:8080/another/api?key=value',
      initialUrl: source.api,
      checked: true,
      onChange: () => undefined
    }))
    expect(checkbox(markup)).toContain('checked=""')
    expect(checkbox(markup)).not.toContain('disabled=')
  })

  it('disables consent until a valid HTTP source origin is entered', () => {
    const markup = renderToStaticMarkup(createElement(LocalNetworkPermission, {
      url: 'file:///private/source.m3u',
      checked: false,
      onChange: () => undefined
    }))
    expect(checkbox(markup)).toContain('disabled=""')
    expect(checkbox(markup)).not.toContain('checked=')
    expect(markup).not.toContain('<code>')
  })

  it('allows immediate consent for a new source origin', () => {
    const markup = renderToStaticMarkup(createElement(LocalNetworkPermission, {
      url: source.api,
      checked: false,
      onChange: () => undefined
    }))
    expect(checkbox(markup)).not.toContain('disabled=')
    expect(checkbox(markup)).not.toContain('checked=')
  })

  it('shows the LAN control and saved consent for both source types', () => {
    for (const markup of [
      renderToStaticMarkup(createElement(SourceEditor, {
        ...callbacks,
        initial: { ...source, allowLocalNetwork: true }
      })),
      renderToStaticMarkup(createElement(LiveSourceEditor, {
        ...callbacks,
        initial: { ...liveSource, allowLocalNetwork: true }
      }))
    ]) {
      expect(checkbox(markup)).toContain('checked=""')
      expect(markup).toContain('允许此源访问局域网')
      expect(markup).not.toContain('仅桌面端')
    }
  })

  it('limits live media permission to same-origin channels from an authorized remote subscription', () => {
    const markup = renderToStaticMarkup(createElement(LiveSourceEditor, {
      ...callbacks,
      initial: { ...liveSource, allowLocalNetwork: true }
    }))
    expect(markup).toContain('<code>http://[fd12::20]:8081</code>')
    expect(markup).toContain('直播媒体仅限通过此授权获取的远程订阅中的同源频道')
    expect(markup).toContain('内嵌、手动添加或直接导入的频道不继承授权')
  })

  it('explains that imports need a separate manual permission', () => {
    const markup = renderToStaticMarkup(createElement(ImportPanel, { onImported: async () => undefined }))
    expect(markup).toContain('导入内容不会自动授予局域网访问权限；请在源编辑中手动勾选。')
  })
})
