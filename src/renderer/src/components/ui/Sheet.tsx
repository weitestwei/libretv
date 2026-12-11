import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import IconButton from './IconButton'
import { cx } from '../../lib/utils'
import { isAndroid } from '../../mobile/platform'
import { registerAndroidBackHandler } from '../../mobile/backHandler'

type Side = 'bottom' | 'center' | 'right'

interface Props {
  open: boolean
  onClose: () => void
  title?: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
  side?: Side
  wide?: boolean
  className?: string
  /** 隐藏标题栏（自带标题） */
  bare?: boolean
}

/** 统一弹层：遮罩 + Esc 关闭 + 滚动锁定 + 焦点恢复 */
export default function Sheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  side = 'center',
  wide,
  className,
  bare
}: Props): JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  // 父组件常传内联 onClose；用 ref 固定监听器，避免每次渲染都清理并重设焦点。
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    const unregisterBackHandler = isAndroid
      ? registerAndroidBackHandler(() => {
          closeRef.current()
          return true
        })
      : undefined
    restoreRef.current = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeRef.current()
      }
      if (e.key === 'Tab' && panelRef.current) {
        const nodes = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'
        )
        if (nodes.length === 0) return
        const first = nodes[0]
        const last = nodes[nodes.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const timer = window.setTimeout(() => {
      const body = panelRef.current?.querySelector<HTMLElement>('[data-sheet-body]')
      const first = body?.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ) ?? panelRef.current?.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      ;(first ?? panelRef.current)?.focus()
    }, 30)
    return () => {
      unregisterBackHandler?.()
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = prevOverflow
      window.clearTimeout(timer)
      restoreRef.current?.focus?.()
    }
  }, [open])

  if (!open) return null

  const sideClass =
    side === 'bottom'
      ? 'items-end justify-center'
      : side === 'right'
        ? 'items-stretch justify-end'
        : 'items-center justify-center p-4'

  const panelClass =
    side === 'bottom'
      ? 'w-full max-w-2xl rounded-t-sheet animate-slide-up'
      : side === 'right'
        ? 'h-full w-[392px] max-w-[92vw] rounded-l-panel animate-slide-in-right'
        : cx('w-full rounded-panel animate-scale-in', wide ? 'max-w-3xl' : 'max-w-md')

  return createPortal(
    <div
      className={cx('stream-sheet fixed inset-0 z-[300] flex animate-fade-in bg-black/[0.72]', sideClass)}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        className={cx(
          'stream-sheet-panel flex max-h-[92vh] flex-col overflow-hidden border border-white/[0.09] bg-ink-900/[0.97] shadow-elevation-3',
          panelClass,
          side === 'bottom' && 'stream-sheet-panel-bottom max-h-[88vh]',
          className
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {side === 'bottom' && (
          <div className="flex justify-center pt-2.5">
            <span className="h-1 w-10 rounded-full bg-white/20" />
          </div>
        )}
        {!bare && (
          <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-3 pt-4">
            <div className="min-w-0">
              {title && <h3 className="truncate text-title font-semibold tracking-tight text-white">{title}</h3>}
              {subtitle && <p className="mt-0.5 text-caption text-slate-500">{subtitle}</p>}
            </div>
            <IconButton
              icon="close"
              label="关闭"
              variant="soft"
              onClick={onClose}
              className="-mr-2 -mt-1"
            />
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4" data-sheet-body>{children}</div>
        {footer && (
          <div className="shrink-0 border-t border-white/[0.07] bg-surface-raised/60 px-5 py-3">{footer}</div>
        )}
      </div>
    </div>,
    document.body
  )
}
