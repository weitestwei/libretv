import { useEffect, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import type { SourceConfig } from '@shared/types'
import Icon, { type IconName } from './ui/Icon'
import { cx } from '../lib/utils'
import { useAppStore } from '../state/app'
import { useMusicStore } from '../state/music'
import ModeSwitch from './music/ModeSwitch'

interface NavItem {
  to: string
  label: string
  icon: IconName
  badge?: number
  hot?: boolean
  end?: boolean
}

export default function Sidebar(): JSX.Element {
  const location = useLocation()
  const nav = useNavigate()
  const history = useAppStore((s) => s.history)
  const favorites = useAppStore((s) => s.favorites)
  const [sources, setSources] = useState<SourceConfig[]>([])

  const musicMode = location.pathname.startsWith('/music')
  const musicTracks = useMusicStore((s) => s.tracks)
  const musicPlaylists = useMusicStore((s) => s.playlists)
  const musicFavorites = useMusicStore((s) => s.favorites)
  const musicRecents = useMusicStore((s) => s.recents)
  const musicCurrentId = useMusicStore((s) => s.currentId)
  const musicPlaying = useMusicStore((s) => s.playing)
  const currentTrack = musicTracks.find((track) => track.id === musicCurrentId)
  const musicSongCount = musicTracks.filter((track) => !track.radio).length
  const musicRadioCount = musicTracks.length - musicSongCount

  useEffect(() => {
    let disposed = false
    void window.libretv.sources
      .list()
      .then((list) => {
        if (!disposed) setSources(list as SourceConfig[])
      })
      .catch(() => undefined)
    return () => {
      disposed = true
    }
  }, [location.pathname])

  const enabled = sources.filter((s) => s.enabled).length
  const continuable = history.filter((h) => h.position > 5).length

  const watch: NavItem[] = [
    { to: '/', label: '首页', icon: 'home', end: true },
    { to: '/discover', label: '发现', icon: 'compass' },
    { to: '/live', label: '直播', icon: 'tv' },
    { to: '/search', label: '搜索', icon: 'search' }
  ]
  const library: NavItem[] = [
    { to: '/history', label: '继续观看', icon: 'clock', badge: continuable },
    { to: '/favorites', label: '我的收藏', icon: 'star', badge: favorites.length },
    { to: '/downloads', label: '下载与缓存', icon: 'download' }
  ]
  const music: NavItem[] = [
    { to: '/music', label: '音乐首页', icon: 'music', end: true },
    { to: '/music/discover', label: '在线发现', icon: 'compass' },
    { to: '/music/library', label: '我的音乐', icon: 'library' },
    { to: '/music/radio', label: '电台', icon: 'radio' },
    { to: '/music/recent', label: '最近播放', icon: 'clock', badge: musicRecents.length },
    { to: '/music/favorites', label: '音乐收藏', icon: 'heart', badge: musicFavorites.length }
  ]
  const system: NavItem[] = [
    { to: '/sources', label: '源管理', icon: 'database', badge: enabled },
    { to: '/settings', label: '设置', icon: 'settings' }
  ]

  return (
    <nav aria-label="主导航" className="stream-sidebar relative flex w-[72px] shrink-0 flex-col rounded-[22px] border border-border-subtle bg-surface/80 p-2 shadow-card backdrop-blur-xl lg:w-[232px] lg:p-3">
      {/* 极窄窗兜底模式切换（宽屏已在 TitleBar 展示） */}
      <div className="sidebar-mode-switch mb-2 flex justify-center sm:hidden">
        <ModeSwitch compact />
      </div>

      {/* 导航分组列表 */}
      <div className="sidebar-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <NavGroup label="观看" items={watch} />
        <NavGroup label="音乐" items={music} className="mt-3" collapsible />
        <NavGroup label="片库" items={library} className="mt-3" />
      </div>

      <div className="sidebar-system">
        <NavGroup label="系统" items={system} />
      </div>

      {/* 窄窗图标栏：保留一个极简状态指示 */}
      <div
        className="sidebar-health-rail mt-2 flex flex-col items-center gap-1 rounded-xl border border-border-subtle bg-white/[0.025] py-2 lg:hidden"
        title={musicMode ? `${musicSongCount} 首音乐 · ${musicRadioCount} 个电台` : sources.length ? `${enabled}/${sources.length} 个来源已启用` : '尚未配置来源'}
      >
        <span className={musicMode && musicPlaying ? 'live-dot' : 'live-dot opacity-60'} />
        <span className="text-[11px] tabular-nums text-text-tertiary">
          {musicMode ? musicSongCount : `${enabled}/${sources.length || '—'}`}
        </span>
      </div>

      {/* 状态卡：音乐模式显示音乐库 / 正在播放；影视模式显示源站健康度 */}
      <button
        type="button"
        onClick={() => nav(musicMode && currentTrack ? '/music/now' : '/sources')}
        className="sidebar-health relative mt-3 hidden overflow-hidden rounded-card border border-border-subtle bg-surface-raised p-3 text-left shadow-elevation-1 lg:block"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[12px] font-semibold text-text-primary">
            <Icon name={musicMode ? 'music' : 'database'} size={13} className={musicMode && musicPlaying ? 'text-accent-soft' : 'text-text-tertiary'} />
            {musicMode ? '正在播放' : '已启用来源'}
          </span>
          <span className="text-[11px] tabular-nums text-text-tertiary">
            {musicMode ? `${musicSongCount} 首` : `${enabled} 个`}
          </span>
        </div>
        <p className="mt-2 truncate text-[12px] text-text-secondary">
          {musicMode
            ? currentTrack
              ? `${currentTrack.title} · ${currentTrack.artist}`
              : '还没有正在播放的音乐'
            : sources.find((source) => source.enabled)?.name ?? '还没有启用的来源'}
        </p>
        <p className="mt-1 text-[11px] text-text-tertiary">
          {musicMode ? `${musicPlaylists.length} 个歌单 · ${musicRadioCount} 个电台` : '启用状态不代表线路实时可用性'}
        </p>
      </button>
      <p className="sidebar-foot mt-2 hidden px-1.5 text-[11px] leading-relaxed text-text-tertiary lg:block">
        {musicMode ? '本地音乐仅保存在你的设备上' : '仅聚合第三方公开接口，不存储影视内容'}
      </p>
    </nav>
  )
}

function NavGroup({
  label,
  items,
  className,
  collapsible = false
}: {
  label: string
  items: NavItem[]
  className?: string
  collapsible?: boolean
}): JSX.Element {
  const [expanded, setExpanded] = useState(() => !collapsible)

  const renderItem = ({ to, label: itemLabel, icon, badge, end }: NavItem): JSX.Element => (
    <NavLink
      key={to}
      to={to}
      end={end ?? to === '/'}
      title={itemLabel}
      className={({ isActive }) =>
        cx(
          'stream-nav-link group relative flex min-h-11 items-center justify-center gap-0 rounded-control border px-0 py-2 text-[13px] transition-all duration-150 sidebar-nav-link lg:justify-start lg:gap-2.5 lg:px-3',
          isActive
            ? 'border-transparent font-medium text-white'
            : 'border-transparent text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
        )
      }
    >
      {({ isActive }) => (
        <>
          {/* 激活指示条由 global.css 的 [aria-current] 规则统一提供（左侧 inset 条），此处不重复叠加 */}
          <Icon
            name={icon}
            size={16}
            className={cx(
              'transition-transform duration-200 group-hover:scale-105',
              isActive ? 'text-accent-soft' : 'text-slate-500 group-hover:text-slate-200'
            )}
          />
          {badge !== undefined && badge > 0 && (
            <span
              className={cx(
                'sidebar-nav-dot absolute right-2 top-2 h-1.5 w-1.5 rounded-full lg:hidden',
                isActive ? 'bg-accent-soft' : 'bg-slate-400'
              )}
            />
          )}
          <span className="sidebar-nav-label hidden min-w-0 flex-1 truncate lg:block">{itemLabel}</span>
          {badge !== undefined && badge > 0 && (
            <span
              className={cx(
                'sidebar-nav-badge hidden min-w-[20px] rounded-full px-1.5 py-0.5 text-center text-[11px] tabular-nums lg:inline',
                isActive
                  ? 'bg-accent/25 font-medium text-accent-soft ring-1 ring-accent/30'
                  : 'bg-white/[0.05] text-slate-400 ring-1 ring-white/[0.06]'
              )}
            >
              {badge > 99 ? '99+' : badge}
            </span>
          )}
        </>
      )}
    </NavLink>
  )
  const mainItem = collapsible ? items[0] : undefined
  const childItems = collapsible ? items.slice(1) : items

  return (
    <div className={cx('sidebar-nav-group', className)} data-sidebar-collapsible={collapsible || undefined}>
      {collapsible ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? '收起' : '展开'}${label}菜单`}
          onClick={() => setExpanded((open) => !open)}
          className="sidebar-group-label hidden w-full items-center justify-between px-2.5 pb-1.5 pt-0.5 text-caption font-medium text-text-tertiary transition hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 lg:flex"
        >
          <span>{label}</span>
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
        </button>
      ) : (
        <p className="sidebar-group-label hidden px-2.5 pb-1.5 pt-0.5 text-caption font-medium text-text-tertiary lg:block">
          {label}
        </p>
      )}
      {mainItem && renderItem(mainItem)}
      {expanded && (
        <div className="sidebar-nav-children flex flex-col gap-1">
          {childItems.map(renderItem)}
        </div>
      )}
    </div>
  )
}
