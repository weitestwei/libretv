import { useEffect, useRef, useState } from 'react'
import type { AppSettings, CacheStats, StealthSettings } from '@shared/types'
import { useAppStore } from '../state/app'
import { useStealthStore } from '../state/stealth'
import StealthSettingsSection from '../components/settings/StealthSettingsSection'
import UpdateSettingsSection from '../components/settings/UpdateSettingsSection'
import Button from '../components/ui/Button'
import Icon from '../components/ui/Icon'
import IconButton from '../components/ui/IconButton'
import Switch from '../components/ui/Switch'
import Sheet from '../components/ui/Sheet'
import Chips from '../components/ui/Chips'
import { ACCENTS, getAccent, getPlaybackRate, setAccent, setPlaybackRate, type AccentName } from '../lib/prefs'
import { getTvNavigationEnabled, setTvLayoutEnabled, setTvNavigationEnabled, useTvLayout } from '../lib/tvMode'
import { isAndroid } from '../mobile/platform'
import {
  DEFAULT_FLAC_ENDPOINT,
  DEFAULT_NETEASE_ENDPOINT,
  getFlacEndpoint,
  getNeteaseEndpoint,
  setFlacEndpoint,
  setNeteaseEndpoint
} from '../music/online'

interface ConfirmAction {
  title: string
  desc: string
  confirmLabel: string
  run: () => Promise<void>
}

export default function SettingsPage(): JSX.Element {
  const settings = useAppStore((s) => s.settings)
  const loadSettings = useAppStore((s) => s.loadSettings)
  const loadHistory = useAppStore((s) => s.loadHistory)
  const loadFavorites = useAppStore((s) => s.loadFavorites)
  const toast = useAppStore((s) => s.toastShow)
  const [proxyBase, setProxyBase] = useState('')
  const [version, setVersion] = useState('0.1.0')
  const [accent, setAccentState] = useState<AccentName>(() => getAccent())
  const [tvNavigation, setTvNavigationState] = useState(() => getTvNavigationEnabled())
  const tvLayout = useTvLayout()
  const [rate, setRate] = useState(() => getPlaybackRate())
  const [cache, setCache] = useState<CacheStats | null>(null)
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [neteaseEndpoint, setNeteaseEndpointState] = useState(() => getNeteaseEndpoint())
  const [flacEndpoint, setFlacEndpointState] = useState(() => getFlacEndpoint())

  const refreshCache = async (): Promise<void> => {
    try {
      setCache((await window.libretv.system.cacheStats()) as CacheStats)
    } catch {
      setCache(null)
    }
  }

  useEffect(() => {
    void loadSettings()
    void refreshCache()
    void window.libretv.system
      .version()
      .then((v) => setVersion(String(v)))
      .catch(() => undefined)
    void window.libretv.system
      .proxyInfo()
      .then((info) => setProxyBase((info as { base: string }).base))
      .catch(() => setProxyBase(''))
  }, [loadSettings])

  const update = async (patch: Partial<AppSettings>): Promise<void> => {
    await window.libretv.settings.update(patch)
    await loadSettings()
  }

  // 连续切换多个开关时串行写入，避免后一次读到旧快照把前一次覆盖掉
  const stealthQueue = useRef<Promise<void>>(Promise.resolve())
  const updateStealth = (patch: Partial<StealthSettings>): Promise<void> => {
    stealthQueue.current = stealthQueue.current
      .then(async () => {
        const current = useAppStore.getState().settings?.stealth
        if (!current) return
        await update({ stealth: { ...current, ...patch } })
        await useStealthStore.getState().refresh()
      })
      .catch(() => undefined)
    return stealthQueue.current
  }

  if (!settings) return <div className="p-6 text-sm text-slate-500">加载设置中…</div>

  const cacheText = cache
    ? `目录 ${cache.entries} 项 · ${formatBytes(cache.bytes)}${cache.hits > 0 ? ` · 命中 ${cache.hits}` : ''}${cache.videoBytes !== undefined ? ` · 视频 ${formatBytes(cache.videoBytes)}` : ''}`
    : isAndroid
      ? '移动端沙盒缓存'
      : '暂无缓存'

  return (
    <div className="stream-page">
      <div className="mb-5 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="stream-page-heading">偏好设置</h1>
            <span className="rounded-sm border border-border-subtle bg-surface-raised px-2.5 py-0.5 font-mono text-[10px] text-slate-400">
              v{version}
            </span>
          </div>
          <p className="stream-kicker mt-2">播放、外观、网络与本地数据管理</p>
        </div>
      </div>

      {/* Bento 双列设置矩阵 */}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <div className="flex flex-col gap-4">
          {/* 外观 */}
          <Section title="外观" icon="sparkles" desc="强调色会立即应用到全站">
            <div className="flex flex-wrap gap-2">
              {ACCENTS.map((item) => {
                const active = accent === item.id
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setAccentState(item.id)
                      setAccent(item.id)
                      toast(`已切换为「${item.label}」`, 'success')
                    }}
                    className={
                      active
                        ? 'flex items-center gap-2.5 rounded-xl border border-accent/45 bg-gradient-to-b from-white/[0.09] to-white/[0.03] px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]'
                        : 'flex items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-2.5 transition hover:bg-white/[0.06]'
                    }
                  >
                    <span
                      className="h-4 w-4 rounded-full ring-2 ring-white/25 shadow-[0_0_12px_currentColor]"
                      style={{ background: item.color, color: item.color }}
                    />
                    <span className={active ? 'text-[12.5px] font-medium text-white' : 'text-[12.5px] text-slate-400'}>
                      {item.label}
                    </span>
                    {active && <Icon name="check" size={13} className="text-accent-soft" />}
                  </button>
                )
              })}
            </div>
          </Section>

          <Section title="大屏与遥控器" icon="tv" desc="方向键移动焦点，Enter 确认，Esc 返回">
            <div className="divide-y divide-white/[0.05]">
              <SettingRow
                title="电视大屏布局"
                desc="放大文字与海报，使用侧栏导航并预留屏幕安全边距；电视自动开启，手机默认关闭"
                checked={tvLayout}
                onChange={(value) => {
                  setTvLayoutEnabled(value)
                  setTvNavigationState(getTvNavigationEnabled())
                  toast(value ? '已开启电视大屏布局' : '已恢复普通布局', 'success')
                }}
              />
              <SettingRow
                title="遥控器焦点导航"
                desc="开启后方向键在按钮、海报和选集之间移动焦点；Android 与电视设备默认开启"
                checked={tvNavigation}
                onChange={(value) => {
                  setTvNavigationState(value)
                  setTvNavigationEnabled(value)
                  toast(value ? '已开启遥控器焦点导航' : '已关闭遥控器焦点导航', 'success')
                }}
              />
              <div className="py-3.5 text-[11.5px] leading-6 text-slate-500">
                播放页：←/→ 快退/快进 10 秒，Enter 播放/暂停，↑/↓ 聚焦控制栏，Esc 返回详情。
                遥控器音量键由电视系统控制。
              </div>
            </div>
          </Section>

          {/* 播放 */}
          <Section title="播放" icon="play" desc="影响点播与续播行为">
            <div className="divide-y divide-white/[0.05]">
              <SettingRow
                title="自动播放下一集"
                desc="当前集播放结束后自动切换下一集"
                checked={settings.autoNext}
                onChange={(v) => void update({ autoNext: v })}
              />
              <SettingRow
                title="记忆播放进度"
                desc="开启后自动记录并续播；关闭后不保存或自动恢复进度，已有历史记录仍会保留"
                checked={settings.rememberProgress}
                onChange={(v) => void update({ rememberProgress: v })}
              />
              <SettingRow
                title="持续缓存本集"
                desc="暂停播放时仍会继续下载；网络、可用磁盘空间和缓存额度允许时，可一直缓存到片尾"
                checked={settings.videoCacheContinuous}
                onChange={(v) => void update({ videoCacheContinuous: v })}
              />
              <div className="py-3.5">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[13.5px] font-medium text-slate-200">视频缓存磁盘额度</p>
                  <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 font-mono text-[11px] text-accent-soft">
                    {formatBytes(settings.videoCacheMaxMb * 1024 * 1024)}
                  </span>
                </div>
                <p className="mb-2.5 text-[11.5px] text-slate-500">
                  视频缓存占用的磁盘空间上限；整集大小超过额度时，可能无法缓存到片尾
                </p>
                <Chips
                  options={[256, 512, 1024, 2048, 4096, 8192, 16384].map((v) => ({
                    value: String(v),
                    label: v < 1024 ? `${v} MiB` : `${v / 1024} GiB`
                  }))}
                  value={String(settings.videoCacheMaxMb)}
                  onChange={(v) => void update({ videoCacheMaxMb: Number(v) })}
                />
              </div>
              <SettingRow
                title="过滤广告分片（实验性）"
                desc="保守过滤 m3u8 中疑似广告的分片，可能误杀正常内容，默认关闭"
                checked={settings.adFilter}
                onChange={(v) => void update({ adFilter: v })}
              />
              <div className="py-3.5">
                <p className="text-[13.5px] font-medium text-slate-200">默认播放倍速</p>
                <p className="mb-2.5 text-[11.5px] text-slate-500">桌面播放器启动时使用，也可在播放器内临时调整</p>
                <Chips
                  options={[0.75, 1, 1.25, 1.5, 2].map((v) => ({ value: String(v), label: `${v}×` }))}
                  value={String(rate)}
                  onChange={(v) => {
                    const value = Number(v)
                    setRate(value)
                    setPlaybackRate(value)
                  }}
                />
              </div>
            </div>
          </Section>

          {/* 性能 */}
          <Section title="性能与网络" icon="wifi" desc="源站较慢时可适当调大">
            <div className="space-y-5">
              <div>
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-slate-300">搜索并发数</span>
                  <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 font-mono text-[11px] text-accent-soft">
                    {settings.searchConcurrency}
                  </span>
                </div>
                <p className="mb-2 text-[11.5px] text-slate-500">同时请求的源数量，过高可能被个别站点限流</p>
                <input
                  type="range"
                  min={1}
                  max={20}
                  value={settings.searchConcurrency}
                  onChange={(e) => void update({ searchConcurrency: Number(e.target.value) })}
                  className="w-full accent-accent"
                />
              </div>
              <div>
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-slate-300">请求超时</span>
                  <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 font-mono text-[11px] text-accent-soft">
                    {Math.round(settings.requestTimeoutMs / 1000)} 秒
                  </span>
                </div>
                <p className="mb-2 text-[11.5px] text-slate-500">
                  单个源请求的最长等待时间；整轮聚合搜索最多等 6 秒并逐步显示结果，调大主要影响详情与测活
                </p>
                <input
                  type="range"
                  min="3"
                  max="60"
                  value={Math.round(settings.requestTimeoutMs / 1000)}
                  onChange={(e) => void update({ requestTimeoutMs: Number(e.target.value) * 1000 })}
                  className="w-full accent-accent"
                />
              </div>
              <div>
                <span className="mb-1.5 block text-[13px] text-slate-300">默认 User-Agent</span>
                <input
                  value={settings.defaultUserAgent}
                  onChange={(e) => void update({ defaultUserAgent: e.target.value })}
                  className="w-full rounded-xl bg-white/[0.04] px-3.5 py-2 font-mono text-[11.5px] text-slate-300 ring-1 ring-white/[0.08] focus:outline-none focus:ring-2 focus:ring-accent/40"
                />
                <p className="mt-1 text-[11.5px] text-slate-500">个别源站按 UA 校验，一般无需修改</p>
              </div>
            </div>
          </Section>

          {/* 在线音乐设置 */}
          <Section title="在线音乐" icon="headphones" desc="网易云等在线音乐聚合服务配置">
            <div>
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-slate-300">网易云 API 节点</span>
                <button
                  type="button"
                  onClick={() => {
                    setNeteaseEndpointState(DEFAULT_NETEASE_ENDPOINT)
                    setNeteaseEndpoint(DEFAULT_NETEASE_ENDPOINT)
                    toast('已重置为默认公共节点', 'info')
                  }}
                  className="text-[11px] text-accent-soft hover:underline"
                >
                  重置默认
                </button>
              </div>
              <input
                value={neteaseEndpoint}
                onChange={(e) => {
                  const val = e.target.value
                  setNeteaseEndpointState(val)
                  setNeteaseEndpoint(val)
                }}
                placeholder={DEFAULT_NETEASE_ENDPOINT}
                className="mt-1.5 w-full rounded-xl bg-white/[0.04] px-3.5 py-2 font-mono text-[11.5px] text-slate-300 ring-1 ring-white/[0.08] focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                默认使用公共 Meting API 节点；如遇失效可更换为自建或第三方节点。
              </p>
            </div>

            <div className="mt-4 border-t border-white/[0.06] pt-4">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-slate-300">无损音乐 (FLAC) 节点</span>
                <button
                  type="button"
                  onClick={() => {
                    setFlacEndpointState(DEFAULT_FLAC_ENDPOINT)
                    setFlacEndpoint(DEFAULT_FLAC_ENDPOINT)
                    toast('已重置为默认无损节点', 'info')
                  }}
                  className="text-[11px] text-accent-soft hover:underline"
                >
                  重置默认
                </button>
              </div>
              <input
                value={flacEndpoint}
                onChange={(e) => {
                  const val = e.target.value
                  setFlacEndpointState(val)
                  setFlacEndpoint(val)
                }}
                placeholder={DEFAULT_FLAC_ENDPOINT}
                className="mt-1.5 w-full rounded-xl bg-white/[0.04] px-3.5 py-2 font-mono text-[11.5px] text-slate-300 ring-1 ring-white/[0.08] focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                默认提供 FLAC / 320K 高保真音频流式试听与下载；支持自建或镜像节点。
              </p>
            </div>
          </Section>
        </div>

        <div className="flex flex-col gap-4">
          <UpdateSettingsSection />
          {!isAndroid && settings.stealth && (
            <StealthSettingsSection settings={settings.stealth} onChange={updateStealth} />
          )}

          {/* 数据管理 */}
          <Section title="数据管理" icon="database" desc="数据只保存在本机，不会上传">
            <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
              <div className="min-w-0">
                <p className="text-[12.5px] font-medium text-slate-200">首页 / 发现页与视频缓存</p>
                <p className="mt-0.5 text-[11px] text-slate-500">{cacheText}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <IconButton icon="refresh" label="刷新缓存信息" size={14} onClick={() => void refreshCache()} />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    try {
                      await window.libretv.system.cacheClear()
                      await refreshCache()
                      toast('缓存已清空', 'success')
                    } catch (err) {
                      toast(`清空失败：${err instanceof Error ? err.message : String(err)}`, 'error')
                    }
                  }}
                >
                  清空
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="clock" size={14} />}
                onClick={() =>
                  setConfirm({
                    title: '清空观看历史？',
                    desc: '所有影片的续播进度将被删除，此操作不可恢复。',
                    confirmLabel: '清空历史',
                    run: async () => {
                      await window.libretv.system.clearData({ history: true })
                      await loadHistory()
                      toast('已清空观看历史', 'success')
                    }
                  })
                }
              >
                清空历史
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="star" size={14} />}
                onClick={() =>
                  setConfirm({
                    title: '清空收藏？',
                    desc: '收藏列表将被清空，不影响观看历史。',
                    confirmLabel: '清空收藏',
                    run: async () => {
                      await window.libretv.system.clearData({ favorites: true })
                      await loadFavorites()
                      toast('已清空收藏', 'success')
                    }
                  })
                }
              >
                清空收藏
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="tv" size={14} />}
                onClick={() =>
                  setConfirm({
                    title: '清空直播收藏与缓存？',
                    desc: '收藏的频道和已缓存的订阅列表会被删除，订阅源本身保留。',
                    confirmLabel: '清空直播数据',
                    run: async () => {
                      await window.libretv.system.clearData({ liveFavorites: true, liveCache: true })
                      toast('已清空直播数据', 'success')
                    }
                  })
                }
              >
                清空直播数据
              </Button>
            </div>
          </Section>

          {/* 关于 */}
          <Section title="关于" icon="info">
            <div className="space-y-2 text-[12.5px] leading-relaxed text-slate-500">
              <p>
                LibreTV {isAndroid ? 'Android' : 'Desktop'} · v{version} ·{' '}
                <span className="text-slate-300">AGPL-3.0</span>
              </p>
              <p>
                灵感与协议实现参考开源项目{' '}
                <button
                  className="font-medium text-accent-soft hover:text-white hover:underline"
                  onClick={() => void window.libretv.system.openExternal('https://github.com/LibreSpark/LibreTV')}
                >
                  LibreSpark/LibreTV
                </button>
                。本项目仅为影视聚合客户端外壳：不存储、不制作、不提供任何视频内容，所有内容均来自用户自行配置的第三方公开接口，其合法性由内容提供方负责。请遵守当地法律法规使用。
              </p>
              {!isAndroid && (
                <p>
                  本地流媒体代理：
                  <code className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                    {proxyBase || '未启动'}
                  </code>
                </p>
              )}
              <p>
                数据保存在本机应用数据目录
                {isAndroid ? '（应用私有存储）' : ''}，卸载或手动删除后即清空。
              </p>
            </div>
            <Button
              className="mt-3"
              variant="secondary"
              size="sm"
              onClick={async () => {
                await window.libretv.system.openExternal('https://github.com/LibreSpark/LibreTV')
                toast('已在浏览器打开 LibreTV 项目页')
              }}
            >
              查看上游项目
            </Button>
          </Section>
        </div>
      </div>

      <Sheet
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        title={confirm?.title}
        subtitle={confirm?.desc}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={busy}
              onClick={async () => {
                if (!confirm) return
                setBusy(true)
                try {
                  await confirm.run()
                  setConfirm(null)
                } catch (err) {
                  toast(`操作失败：${err instanceof Error ? err.message : String(err)}`, 'error')
                } finally {
                  setBusy(false)
                }
              }}
            >
              {confirm?.confirmLabel ?? '确认'}
            </Button>
          </div>
        }
      >
        <p className="py-1 text-xs text-slate-500">请确认此操作，执行后无法撤销。</p>
      </Sheet>
    </div>
  )
}

function Section({
  title,
  icon,
  desc,
  children
}: {
  title: string
  icon: 'sparkles' | 'play' | 'wifi' | 'database' | 'info' | 'headphones' | 'music' | 'tv'
  desc?: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <section className="settings-section rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.04] to-white/[0.012] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] sm:p-5">
      <div className="mb-3.5 flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-accent/20 to-accent/5 text-accent-soft ring-1 ring-accent/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
          <Icon name={icon} size={14} />
        </span>
        <div>
          <h2 className="text-[13.5px] font-semibold text-white">{title}</h2>
          {desc && <p className="text-[10.5px] text-slate-500">{desc}</p>}
        </div>
      </div>
      {children}
    </section>
  )
}

function SettingRow({
  title,
  desc,
  checked,
  onChange
}: {
  title: string
  desc: string
  checked: boolean
  onChange: (v: boolean) => void
}): JSX.Element {
  return (
    <label className="setting-row flex cursor-pointer items-center justify-between gap-4 py-3.5">
      <span>
        <span className="block text-[13.5px] font-medium text-slate-200">{title}</span>
        <span className="block text-[11.5px] leading-relaxed text-slate-500">{desc}</span>
      </span>
      <Switch checked={checked} onChange={onChange} label={title} />
    </label>
  )
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`
}
