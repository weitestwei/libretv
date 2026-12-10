import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { SourceConfig } from '@shared/types'
import { useAppStore } from '../state/app'
import Icon, { type IconName } from '../components/ui/Icon'
import { ACCENTS, getAccent, setAccent, type AccentName } from '../lib/prefs'

/** 安卓「我的」页：真实摘要 + 快捷入口，不展示无法验证的性能数据。 */
export default function MinePage(): JSX.Element {
  const nav = useNavigate()
  const favorites = useAppStore((s) => s.favorites)
  const history = useAppStore((s) => s.history)
  const loadFavorites = useAppStore((s) => s.loadFavorites)
  const loadHistory = useAppStore((s) => s.loadHistory)
  const toast = useAppStore((s) => s.toastShow)
  const [sources, setSources] = useState<SourceConfig[]>([])
  const [version, setVersion] = useState('0.6.0')
  const [accent, setAccentState] = useState<AccentName>(() => getAccent())

  useEffect(() => {
    void loadFavorites()
    void loadHistory()
    void window.libretv.sources.list().then((list) => setSources(list as SourceConfig[]))
    void window.libretv.system
      .version()
      .then((v) => setVersion(String(v)))
      .catch(() => undefined)
  }, [loadFavorites, loadHistory])

  const enabledSources = sources.filter((s) => s.enabled).length
  const continuable = history.filter((h) => h.position > 5).length

  return (
    <div className="stream-page stream-mine-page min-h-full">
      {/* 身份卡 */}
      <div className="relative overflow-hidden rounded-[24px] border border-accent/25 bg-[radial-gradient(circle_at_88%_8%,rgb(var(--accent)/0.4),transparent_46%),linear-gradient(145deg,#16223e_0%,#0a0e1a_68%)] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_24px_60px_-28px_rgba(0,0,0,0.95)]">
        <div className="pointer-events-none absolute -right-10 -top-12 h-40 w-40 rounded-full bg-accent/30 blur-3xl" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/35 to-transparent" />
        <div className="relative flex items-center gap-3.5">
          <span className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-[18px] bg-gradient-to-br from-accent-soft via-accent to-accent-deep text-xl font-black text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_14px_30px_-10px_rgb(var(--accent)/0.8)] ring-1 ring-white/25">
            L
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate text-[17.5px] font-bold tracking-tight text-white">LibreTV</p>
              <span className="shrink-0 rounded-full border border-accent/35 bg-accent/[0.16] px-2 py-0.5 text-[9px] font-medium text-accent-soft">
                {enabledSources} 源在线
              </span>
            </div>
            <p className="mt-1 truncate text-[10.5px] text-slate-300/80">
              安卓版 v{version} · 独立客户端 · 仅聚合公开接口
            </p>
          </div>
        </div>
      </div>

      {/* 统一数据条 */}
      <div className="mt-2.5 grid grid-cols-3 overflow-hidden rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.05] to-white/[0.015] py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <Stat label="我的收藏" value={favorites.length} onClick={() => nav('/favorites')} />
        <Stat label="观看历史" value={history.length} onClick={() => nav('/history')} border />
        <Stat label="可续播" value={continuable} onClick={() => nav('/history')} border accent />
      </div>

      <div className="surface-card mt-2.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-semibold text-text-primary">来源摘要</p>
          <span className="text-[12px] text-text-tertiary">
            已启用 {enabledSources}/{sources.length || 0}
          </span>
        </div>
        <p className="mt-2 text-[13px] leading-relaxed text-text-secondary">
          {enabledSources > 0 ? '来源已启用。测活结果和最近测试时间在源管理中查看。' : '还没有启用来源。'}
        </p>
        <Link to="/sources" className="mt-3 inline-flex text-[13px] font-medium text-accent-soft">
          打开源管理
        </Link>
      </div>

      {/* 快捷 Bento */}
      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <Quick to="/discover" icon="compass" label="发现片库" hint="分类 / 年份 / 排序" />
        <Quick to="/favorites" icon="star" label="我的收藏" hint="收藏 / 历史 / 续播" />
        <Quick to="/live" icon="tv" label="电视直播" hint="多源频道合并" />
        <Quick to="/settings" icon="settings" label="偏好设置" hint="播放 / 主题 / 数据" />
      </div>

      {/* 主题色 */}
      <div className="mt-2.5 flex items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
        <span className="text-[10.5px] font-medium text-slate-400">主题强调色</span>
        <div className="flex items-center gap-3" aria-label="主题色选项">
          {ACCENTS.map((item) => {
            const active = accent === item.id
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-label={`切换主题色为 ${item.label}`}
                aria-pressed={active}
                onClick={() => {
                  setAccentState(item.id)
                  setAccent(item.id)
                  toast(`已切换为「${item.label}」`, 'success')
                }}
                className={`h-5 w-5 rounded-full transition ${active ? 'ring-2 ring-white ring-offset-2 ring-offset-ink-850' : 'ring-1 ring-white/20'}`}
                style={{ background: item.color, boxShadow: active ? `0 0 14px ${item.color}` : undefined }}
              />
            )
          })}
        </div>
      </div>

      {/* 列表入口 */}
      <div className="mt-3 overflow-hidden rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.04] to-white/[0.012] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <Row to="/sources" icon="database" label="源管理" hint="苹果 CMS / M3U 订阅 / 测活" />
        <Row to="/settings" icon="settings" label="设置" hint="播放 / 网络 / 数据清理" />
        <Row to="/history" icon="clock" label="观看历史" hint="继续上次播放" last />
      </div>

      <button
        onClick={async () => {
          try {
            await window.libretv.system.cacheClear()
            toast('目录缓存已清理', 'success')
          } catch (err) {
            toast(`清理失败：${err instanceof Error ? err.message : String(err)}`, 'error')
          }
        }}
        className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-2xl border border-white/[0.07] bg-white/[0.025] py-2.5 text-[10.5px] text-slate-400 transition active:bg-white/[0.06]"
      >
        <Icon name="refresh" size={12} />
        清理目录缓存
      </button>

      <div className="surface-card mt-3 overflow-hidden p-0">
        <Row to="/downloads" icon="download" label="下载与缓存" hint="分片缓存占用与当前集进度" last />
      </div>

      <p className="mt-4 px-1 text-[12px] leading-relaxed text-text-tertiary">
        本软件仅聚合第三方公开接口，不存储、不提供任何影视内容。所播放内容均由第三方源站提供，
        请遵守当地法律法规与版权要求。
      </p>
    </div>
  )
}

function Stat({
  label,
  value,
  onClick,
  border,
  accent
}: {
  label: string
  value: number
  onClick: () => void
  border?: boolean
  accent?: boolean
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      className={`flex flex-col items-center justify-center py-0.5 transition active:opacity-70 ${border ? 'border-l border-white/[0.07]' : ''}`}
    >
      <span className={`text-[17px] font-bold leading-tight tabular-nums ${accent ? 'text-accent-soft' : 'text-white'}`}>
        {value}
      </span>
      <span className="mt-0.5 text-[9px] text-slate-500">{label}</span>
    </button>
  )
}

function Quick({ to, icon, label, hint }: { to: string; icon: IconName; label: string; hint: string }): JSX.Element {
  return (
    <Link
      to={to}
      className="flex h-[60px] items-center gap-2.5 rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.05] to-white/[0.015] px-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition active:bg-white/[0.07]"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent/[0.14] text-accent-soft ring-1 ring-accent/20">
        <Icon name={icon} size={16} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[11.5px] font-medium text-slate-100">{label}</span>
        <span className="mt-0.5 block truncate text-[9px] text-slate-500">{hint}</span>
      </span>
    </Link>
  )
}

function Row({
  to,
  icon,
  label,
  hint,
  last
}: {
  to: string
  icon: IconName
  label: string
  hint: string
  last?: boolean
}): JSX.Element {
  return (
    <Link
      to={to}
      className={
        'flex items-center gap-3 px-4 py-3 transition active:bg-white/[0.05] ' +
        (last ? '' : 'border-b border-white/[0.05]')
      }
    >
      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/[0.055] text-slate-300 ring-1 ring-white/[0.06]">
        <Icon name={icon} size={15} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-medium text-slate-200">{label}</span>
        <span className="block text-[9.5px] text-slate-500">{hint}</span>
      </span>
      <Icon name="chevron-right" size={14} className="text-slate-500" />
    </Link>
  )
}
