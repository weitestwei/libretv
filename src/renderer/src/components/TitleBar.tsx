import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Icon from './ui/Icon'
import ModeSwitch from './music/ModeSwitch'
import { useStealthStore } from '../state/stealth'
import { cx } from '../lib/utils'

interface Props {
  /** 播放页的精简模式（只留标题） */
  minimal?: boolean
}

function getSearchPath(pathname: string, search: string): string {
  const libraryRoutes = ['/music/library', '/music/favorites', '/music/recent']
  const target = pathname === '/music/discover'
    ? pathname
    : libraryRoutes.includes(pathname)
      ? pathname
      : '/music/library'
  const params = new URLSearchParams(target === pathname ? search : '')
  params.set('focus', String(Date.now()))
  return `${target}?${params.toString()}`
}

export default function TitleBar({ minimal = false }: Props): JSX.Element {
  const nav = useNavigate()
  const location = useLocation()
  const [maximized, setMaximized] = useState(false)
  const musicMode = location.pathname.startsWith('/music')
  const searchPlaceholder = musicMode
    ? location.pathname === '/music/discover'
      ? '搜索在线歌曲或歌手…'
      : '搜索本地音乐…'
    : '搜索片名、演员或关键词…'

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // 伪装/预览时页面被遮住，底层快捷键不应继续导航或打开搜索
      const stealth = useStealthStore.getState()
      if (stealth.active || stealth.previewTemplate) return
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        nav(-1)
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !minimal) {
        const target = e.target as HTMLElement | null
        if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
        e.preventDefault()
        nav(musicMode ? getSearchPath(location.pathname, location.search) : '/search')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [nav, minimal, musicMode, location.pathname, location.search])

  useEffect(() => {
    let disposed = false
    void window.libretv.window
      .isMaximized()
      .then((value) => {
        if (!disposed) setMaximized(Boolean(value))
      })
      .catch(() => undefined)
    const unsubscribe = window.libretv.window.onMaximizedChange((value) => setMaximized(value))
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [])

  const btn =
    'no-drag flex h-8 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/[0.08] hover:text-white sm:w-10'

  return (
    <div
      className={cx(
        'stream-titlebar drag-region relative z-20 flex shrink-0 items-center gap-3 pl-3.5 pr-1.5 select-none',
        minimal ? 'h-10 border-b border-white/[0.05] bg-ink-1000/95' : 'h-12'
      )}
    >
      {/* 品牌徽标 + 返回按钮 + 模式胶囊 */}
      <div className="flex shrink-0 items-center gap-2.5">
        <span
          className={cx(
            'relative flex h-7 w-7 items-center justify-center rounded-md text-[11px] font-black',
            musicMode ? 'bg-rose-600 text-white' : 'bg-accent text-ink-1000'
          )}
        >
          {musicMode ? 'M' : 'L'}
        </span>
        <div className="flex items-baseline gap-2">
          <span className="text-[13.5px] font-semibold tracking-tight text-white">LibreTV</span>
          <span className="hidden rounded-full border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[8.5px] font-medium uppercase tracking-[0.22em] text-slate-400 sm:inline">
            {musicMode ? 'Music' : 'Cinema'}
          </span>
        </div>

        {!minimal && (
          <div className="no-drag ml-1.5 hidden sm:block">
            <ModeSwitch />
          </div>
        )}

        {location.pathname !== '/' && location.pathname !== '/music' && !minimal && (
          <button
            className="no-drag ml-1 flex h-7 items-center gap-1 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 text-[11px] text-slate-400 transition hover:border-white/15 hover:bg-white/[0.07] hover:text-slate-100"
            onClick={() => nav(-1)}
            title="返回"
          >
            <Icon name="arrow-left" size={12} />
            <span className="hidden md:inline">返回</span>
          </button>
        )}
      </div>

      {/* 居中 Spotlight 命令搜索栏 */}
      <div className="flex min-w-0 flex-1 justify-center px-2">
        {!minimal && (
          <button
            className="no-drag group hidden h-8 w-full max-w-[420px] items-center gap-2.5 rounded-full border border-border-subtle bg-surface px-3.5 text-[13px] text-text-tertiary transition hover:border-border hover:text-text-secondary lg:flex"
            onClick={() => nav(musicMode ? getSearchPath(location.pathname, location.search) : '/search')}
            title={musicMode ? '搜索音乐' : '搜索影视'}
            aria-label={musicMode ? '搜索音乐' : '搜索影视'}
          >
            <Icon name="search" size={13} className="text-slate-500 transition group-hover:text-accent-soft" />
            <span className="truncate">
              {searchPlaceholder}
            </span>
            <span className="ml-auto shrink-0 rounded-md border border-border-subtle bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-text-tertiary">
              Ctrl K
            </span>
          </button>
        )}
      </div>

      {/* 右侧快捷入口与窗口控制 */}
      <div className="flex shrink-0 items-center gap-0.5">
        {!minimal && (
          <button
            className="no-drag mr-1 flex h-7 w-7 items-center justify-center rounded-full border border-white/[0.07] bg-white/[0.035] text-slate-400 transition hover:text-white md:hidden"
            onClick={() => nav(musicMode ? getSearchPath(location.pathname, location.search) : '/search')}
            title={musicMode ? '搜索音乐' : '搜索影视'}
            aria-label={musicMode ? '搜索音乐' : '搜索影视'}
          >
            <Icon name="search" size={12} />
          </button>
        )}
        <button className={btn} title="最小化" data-dpad-skip onClick={() => void window.libretv.window.minimize()}>
          <svg width="10" height="10" viewBox="0 0 10 10">
            <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
        <button
          className={btn}
          title={maximized ? '还原' : '最大化'}
          data-dpad-skip
          onClick={() => void window.libretv.window.maximize()}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <rect x="1" y="2.5" width="6.5" height="6.5" stroke="currentColor" strokeWidth="1.1" />
              <path d="M3 2.5V1h6v6H7.5" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          )}
        </button>
        <button
          className="no-drag flex h-8 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-500 hover:text-white sm:w-10"
          title="关闭"
          data-dpad-skip
          onClick={() => void window.libretv.window.close()}
        >
          <svg width="10" height="10" viewBox="0 0 10 10">
            <line x1="1.5" y1="1.5" x2="8.5" y2="8.5" stroke="currentColor" strokeWidth="1.2" />
            <line x1="8.5" y1="1.5" x2="1.5" y2="8.5" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
      </div>
    </div>
  )
}
