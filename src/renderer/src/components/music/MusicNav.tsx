import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { cx } from '../../lib/utils'
import Icon, { type IconName } from '../ui/Icon'

export type MusicNavSection = 'home' | 'discover' | 'library' | 'radio'

const NAV_ITEMS: Array<{ id: MusicNavSection; full: string; short: string; to: string; icon: IconName }> = [
  { id: 'home', full: '音乐舞台', short: '舞台', to: '/music', icon: 'music-2' },
  { id: 'discover', full: '多源搜索', short: '搜索', to: '/music/discover', icon: 'search' },
  { id: 'library', full: '我的曲库', short: '曲库', to: '/music/library', icon: 'library' },
  { id: 'radio', full: '全球电台', short: '电台', to: '/music/radio', icon: 'radio' }
]

export default function MusicNav({ active, showSearch = true }: { active: MusicNavSection; showSearch?: boolean }): JSX.Element {
  const nav = useNavigate()
  const [quickQuery, setQuickQuery] = useState('')

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const value = quickQuery.trim()
    if (!value) return
    void nav(`/music/discover?q=${encodeURIComponent(value)}`)
  }

  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <nav
        aria-label="音乐模块导航"
        className="studio-panel-compact flex max-w-full items-center gap-1 overflow-x-auto p-1 no-scrollbar"
      >
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="studio-nav-tab"
            data-active={active === item.id}
            aria-current={active === item.id ? 'page' : undefined}
            onClick={() => nav(item.to)}
          >
            <Icon name={item.icon} size={14} />
            <span className="hidden sm:inline">{item.full}</span>
            <span className="sm:hidden">{item.short}</span>
          </button>
        ))}
      </nav>

      {showSearch && (
        <>
          <div className="hidden min-w-[210px] max-w-[340px] flex-1 sm:block">
            <form onSubmit={submit} className="studio-search" style={{ minHeight: 40, padding: '0.2rem 0.25rem 0.2rem 0.8rem' }}>
              <Icon name="search" size={14} className="shrink-0 text-slate-400" />
              <input
                type="search"
                value={quickQuery}
                onChange={(event) => setQuickQuery(event.target.value)}
                placeholder="搜索全部音源，回车即搜…"
                aria-label="快速搜索在线音乐"
                className="text-[12.5px]"
              />
              <button type="submit" className="studio-search-btn" style={{ minHeight: 32, padding: '0 0.8rem', fontSize: 12 }}>
                搜索
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  )
}
