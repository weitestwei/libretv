import { useLocation, useNavigate } from 'react-router-dom'
import Icon from '../ui/Icon'
import { cx } from '../../lib/utils'

interface Props {
  /** 侧栏窄窗模式：纵向排列的图标按钮 */
  compact?: boolean
  /** 手机顶栏：横向排列的图标胶囊 */
  iconsOnly?: boolean
  className?: string
}

/** 影视 / 音乐 双模式切换：整个应用的主入口 */
export default function ModeSwitch({ compact = false, iconsOnly = false, className }: Props): JSX.Element {
  const nav = useNavigate()
  const location = useLocation()
  const music = location.pathname.startsWith('/music')

  if (iconsOnly) {
    return (
      <div
        className={cx(
          'inline-flex items-center gap-0.5 rounded-full border border-white/[0.1] bg-ink-900/85 p-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl',
          className
        )}
        role="tablist"
        aria-label="内容模式"
      >
        <button
          type="button"
          role="tab"
          aria-selected={!music}
          onClick={() => nav('/')}
          title="影视"
          aria-label="切换到影视"
          className={cx(
            'flex h-8 w-8 items-center justify-center rounded-full transition',
            !music ? 'bg-accent/[0.18] text-accent-soft ring-1 ring-accent/30' : 'text-slate-500 hover:text-slate-300'
          )}
        >
          <Icon name="film" size={15} />
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={music}
          onClick={() => nav('/music')}
          title="音乐"
          aria-label="切换到音乐"
          className={cx(
            'flex h-8 w-8 items-center justify-center rounded-full transition',
            music ? 'bg-fuchsia-500/[0.18] text-fuchsia-300 ring-1 ring-fuchsia-400/30' : 'text-slate-500 hover:text-slate-300'
          )}
        >
          <Icon name="music" size={15} />
        </button>
      </div>
    )
  }

  if (compact) {
    return (
      <div
        className={cx(
          'flex flex-col items-center gap-1 rounded-2xl border border-white/[0.07] bg-ink-900/70 p-1',
          className
        )}
      >
        <button
          type="button"
          onClick={() => nav('/')}
          title="影视"
          aria-label="切换到影视"
          aria-pressed={!music}
          className={cx(
            'flex h-9 w-9 items-center justify-center rounded-xl transition',
            !music
              ? 'bg-accent/[0.16] text-accent-soft ring-1 ring-accent/30'
              : 'text-slate-500 hover:bg-white/[0.06] hover:text-slate-200'
          )}
        >
          <Icon name="film" size={16} />
        </button>
        <button
          type="button"
          onClick={() => nav('/music')}
          title="音乐"
          aria-label="切换到音乐"
          aria-pressed={music}
          className={cx(
            'flex h-9 w-9 items-center justify-center rounded-xl transition',
            music
              ? 'bg-fuchsia-500/[0.16] text-fuchsia-300 ring-1 ring-fuchsia-400/30'
              : 'text-slate-500 hover:bg-white/[0.06] hover:text-slate-200'
          )}
        >
          <Icon name="music" size={16} />
        </button>
      </div>
    )
  }

  return (
    <div
      className={cx(
        'relative inline-flex select-none items-center rounded-full border border-white/[0.09] bg-white/[0.035] p-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl',
        className
      )}
      role="tablist"
      aria-label="内容模式"
    >
      <span
        aria-hidden
        className={cx(
          'absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-full transition-all duration-300 ease-out',
          music
            ? 'bg-gradient-to-r from-fuchsia-500/30 to-violet-500/20 ring-1 ring-fuchsia-400/35'
            : 'bg-gradient-to-r from-accent/[0.28] to-accent/[0.1] ring-1 ring-accent/35'
        )}
        style={{ transform: music ? 'translateX(100%)' : 'translateX(0)' }}
      />
      <button
        type="button"
        role="tab"
        aria-selected={!music}
        onClick={() => nav('/')}
        className={cx(
          'relative z-10 flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium transition',
          !music ? 'text-white' : 'text-slate-400 hover:text-slate-200'
        )}
      >
        <Icon name="film" size={12} />
        影视
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={music}
        onClick={() => nav('/music')}
        className={cx(
          'relative z-10 flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium transition',
          music ? 'text-white' : 'text-slate-400 hover:text-slate-200'
        )}
      >
        <Icon name="music" size={12} />
        音乐
      </button>
    </div>
  )
}
