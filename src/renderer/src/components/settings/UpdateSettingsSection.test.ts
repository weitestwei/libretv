import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '@shared/updates'
import UpdateSettingsSection from './UpdateSettingsSection'

const state = vi.hoisted(() => ({
  status: {
    phase: 'unavailable', currentVersion: '0.6.6', currentVersionCode: 606,
    downloadedBytes: 0, totalBytes: 0
  } as UpdateStatus,
  busy: false,
  error: null,
  refresh: vi.fn()
}))

vi.mock('../../state/updates', () => ({
  useUpdateStore: (selector: (value: typeof state) => unknown) => selector(state)
}))
vi.mock('../../mobile/platform', () => ({ isAndroid: true }))

describe('unavailable Android update UI', () => {
  it('shows neutral guidance and only an enabled check button', () => {
    const markup = renderToStaticMarkup(createElement(UpdateSettingsSection))
    expect(markup).toContain('该版本暂未提供 Android 安装包')
    expect(markup).toContain('发布者提供 Android 安装包后，可重新检查更新。')
    expect(markup).not.toContain('当前已是最新版本')
    expect(markup).not.toContain('role="alert"')
    expect(markup).not.toContain('role="progressbar"')
    const buttons = markup.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toContain('检查更新')
    expect(buttons[0]).not.toMatch(/\sdisabled(?:\s|=|>)/)
    expect(markup).not.toMatch(/下载更新|重新下载|安装更新|打开下载位置/)
  })
})
