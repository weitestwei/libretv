import { useEffect, useState } from 'react'
import { cx } from '../../lib/utils'

export function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false)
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
  return maximized
}

export function WindowButtons({
  preview,
  dark = false
}: {
  preview: boolean
  dark?: boolean
}): JSX.Element {
  const maximized = useMaximized()
  const base = cx(
    'no-drag flex h-full w-[46px] items-center justify-center transition-colors',
    dark
      ? 'text-[#cccccc] hover:bg-white/10 hover:text-white'
      : 'text-[#444444] hover:bg-black/[0.07]'
  )
  const close = cx(
    'no-drag flex h-full w-[46px] items-center justify-center transition-colors',
    dark ? 'text-[#cccccc] hover:bg-[#e81123] hover:text-white' : 'text-[#444444] hover:bg-[#e81123] hover:text-white'
  )
  const guard = (run: () => void) => () => {
    if (preview) return
    run()
  }

  return (
    <div className="flex h-8 shrink-0 items-stretch">
      <button
        type="button"
        aria-label="最小化"
        className={base}
        onClick={guard(() => void window.libretv.window.minimize())}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={maximized ? '还原' : '最大化'}
        className={base}
        onClick={guard(() => void window.libretv.window.maximize())}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
            <rect x="1" y="2.5" width="6.5" height="6.5" stroke="currentColor" strokeWidth="1" />
            <path d="M3 2.5V1h6v6H7.5" stroke="currentColor" strokeWidth="1" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
            <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1" />
          </svg>
        )}
      </button>
      <button
        type="button"
        aria-label="关闭"
        className={close}
        onClick={guard(() => void window.libretv.stealth.hide())}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <line x1="1.5" y1="1.5" x2="8.5" y2="8.5" stroke="currentColor" strokeWidth="1" />
          <line x1="8.5" y1="1.5" x2="1.5" y2="8.5" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  )
}

export function AppGlyph({
  app,
  size = 18
}: {
  app: 'excel' | 'word' | 'outlook'
  size?: number
}): JSX.Element {
  if (app === 'excel') {
    return (
      <span
        className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-[#217346] text-white"
        style={{ width: size, height: size }}
      >
        <span className="absolute inset-x-[3px] top-[4px] bottom-[3px] opacity-90">
          <span className="absolute left-1/3 top-0 h-full w-px bg-white/80" />
          <span className="absolute left-2/3 top-0 h-full w-px bg-white/80" />
          <span className="absolute left-0 top-1/3 h-px w-full bg-white/80" />
          <span className="absolute left-0 top-2/3 h-px w-full bg-white/80" />
        </span>
      </span>
    )
  }
  if (app === 'word') {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-[3px] bg-[#2b579a] font-serif font-bold leading-none text-white"
        style={{ width: size, height: size, fontSize: size * 0.62 }}
      >
        W
      </span>
    )
  }
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-[3px] bg-[#0f6cbd] text-white"
      style={{ width: size, height: size }}
    >
      <svg width={size * 0.68} height={size * 0.68} viewBox="0 0 20 20" fill="none" aria-hidden>
        <rect x="2" y="4.5" width="16" height="11" rx="1" stroke="currentColor" strokeWidth="1.6" />
        <path d="m2.8 5.4 7.2 5.4 7.2-5.4" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </span>
  )
}

interface OfficeChromeProps {
  app: 'excel' | 'word' | 'outlook'
  title: string
  preview: boolean
  status?: string
  dark?: boolean
  children: React.ReactNode
}

/** Office 风格的假窗口外壳：标题栏 + 搜索框 + 头像 + 窗口按钮 */
export default function OfficeChrome({
  app,
  title,
  preview,
  status,
  dark = false,
  children
}: OfficeChromeProps): JSX.Element {
  return (
    <div
      className={cx(
        'flex h-full w-full flex-col overflow-hidden',
        dark ? 'bg-[#1f1f1f] text-[#e6e6e6]' : 'bg-[#f3f3f3] text-[#242424]'
      )}
    >
      <div
        className={cx(
          'flex h-8 shrink-0 items-center gap-2 border-b px-2 select-none',
          preview ? '' : 'drag-region',
          dark ? 'border-black/40 bg-[#2d2d2d]' : 'border-[#d9d9d9] bg-[#f3f3f3]'
        )}
      >
        <AppGlyph app={app} size={17} />
        <span
          className={cx(
            'min-w-0 truncate text-[11.5px]',
            dark ? 'text-[#e6e6e6]' : 'text-[#3b3b3b]'
          )}
        >
          {title}
        </span>
        <div className="min-w-0 flex-1" />
        {status && (
          <span
            className={cx(
              'hidden items-center gap-1 text-[10px] lg:flex',
              dark ? 'text-white/50' : 'text-[#6b6b6b]'
            )}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
              <path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.5 4.25 4.25 0 0 0 7 18Z" strokeLinejoin="round" />
            </svg>
            {status}
          </span>
        )}
        <div
          className={cx(
            'hidden h-[22px] w-[230px] items-center gap-1.5 rounded-[3px] border px-2 text-[10.5px] lg:flex',
            dark
              ? 'border-white/15 bg-white/[0.06] text-white/45'
              : 'border-[#d0d0d0] bg-white text-[#8a8a8a]'
          )}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <circle cx="11" cy="11" r="6.5" />
            <path d="m20 20-3.8-3.8" strokeLinecap="round" />
          </svg>
          <span className="truncate">搜索</span>
        </div>
        <div
          className={cx(
            'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-medium text-white',
            app === 'excel' ? 'bg-[#217346]' : app === 'word' ? 'bg-[#2b579a]' : 'bg-[#0f6cbd]'
          )}
        >
          张
        </div>
        <WindowButtons preview={preview} dark={dark} />
      </div>
      {children}
    </div>
  )
}
