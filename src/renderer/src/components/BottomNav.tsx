import { NavLink } from 'react-router-dom'
import Icon, { type IconName } from './ui/Icon'
import { cx } from '../lib/utils'

/** 安卓底部导航：搜索从底部移到顶栏和发现页。 */
const items: Array<{ to: string; label: string; icon: IconName; end?: boolean }> = [
  { to: '/', label: '首页', icon: 'home', end: true },
  { to: '/discover', label: '发现', icon: 'compass' },
  { to: '/live', label: '直播', icon: 'tv' },
  { to: '/music', label: '音乐', icon: 'music' },
  { to: '/mine', label: '我的', icon: 'user' }
]

export default function BottomNav(): JSX.Element {
  return (
    <nav
      className="stream-bottom-nav shrink-0 px-3 pt-1"
      style={{ paddingBottom: 'calc(var(--safe-bottom, env(safe-area-inset-bottom)) + 8px)' }}
    >
      <div className="dock-shell">
        {items.map(({ to, label, icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cx('dock-item', isActive ? 'dock-item-active' : 'text-slate-500 hover:text-slate-300')
            }
          >
            {({ isActive }) => (
              <>
                <Icon name={icon} size={19} strokeWidth={isActive ? 2.1 : 1.7} />
                <span className={cx('tracking-wide', isActive && 'font-semibold text-white')}>{label}</span>
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  )
}
