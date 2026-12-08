import { useAppStore } from '../state/app'
import Icon from './ui/Icon'
import { cx } from '../lib/utils'

/** 全局轻提示（可同时显示多条，自动消失，点击关闭） */
export default function Toast(): JSX.Element | null {
  const toasts = useAppStore((s) => s.toasts)
  const dismiss = useAppStore((s) => s.toastDismiss)

  if (toasts.length === 0) return null

  return (
    <div className="pointer-events-none fixed inset-x-0 top-14 z-[999] flex flex-col items-center gap-2 px-4">
      {toasts.map((toast) => (
        <button
          key={toast.id}
          onClick={() => dismiss(toast.id)}
          className={cx(
            'pointer-events-auto flex max-w-[92vw] animate-slide-up items-center gap-2.5 rounded-full px-4 py-2 text-left text-[12.5px] font-medium shadow-2xl ring-1 backdrop-blur-2xl',
            toast.kind === 'error'
              ? 'bg-red-500/90 text-white ring-red-300/30'
              : toast.kind === 'success'
                ? 'bg-emerald-500/90 text-white ring-emerald-300/30'
                : 'bg-ink-850/90 text-slate-100 ring-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]'
          )}
        >
          <Icon
            name={toast.kind === 'error' ? 'alert' : toast.kind === 'success' ? 'check' : 'info'}
            size={14}
            className="shrink-0 opacity-90"
          />
          <span className="leading-snug">{toast.text}</span>
        </button>
      ))}
    </div>
  )
}
