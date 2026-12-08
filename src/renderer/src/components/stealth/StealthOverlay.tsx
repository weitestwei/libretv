import { useEffect, useLayoutEffect, useRef } from 'react'
import { STEALTH_TEMPLATE_MAP } from '@shared/stealth'
import { useStealthStore } from '../../state/stealth'
import { cx } from '../../lib/utils'
import ExcelTemplate from './ExcelTemplate'
import CodeTemplate from './CodeTemplate'
import MailTemplate from './MailTemplate'
import DocTemplate from './DocTemplate'

export default function StealthOverlay(): JSX.Element | null {
  const active = useStealthStore((s) => s.active)
  const template = useStealthStore((s) => s.template)
  const previewTemplate = useStealthStore((s) => s.previewTemplate)
  const preview = useStealthStore((s) => s.preview)

  const current = previewTemplate ?? template
  const meta = STEALTH_TEMPLATE_MAP[current]
  const visible = active || Boolean(previewTemplate)
  const rootRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (active) document.documentElement.dataset.stealth = 'active'
  }, [active])

  useLayoutEffect(() => {
    if (visible) rootRef.current?.focus()
  }, [visible])

  useEffect(() => {
    if (!previewTemplate) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') preview(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [previewTemplate, preview])

  if (!visible) return null

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className={cx(
        'stealth-shell fixed inset-0 z-[2147483646] overflow-hidden outline-none',
        meta.theme === 'dark' && 'stealth-dark'
      )}
      onContextMenu={(event) => event.preventDefault()}
    >
      {current === 'excel' && <ExcelTemplate preview={Boolean(previewTemplate)} />}
      {current === 'code' && <CodeTemplate preview={Boolean(previewTemplate)} />}
      {current === 'mail' && <MailTemplate preview={Boolean(previewTemplate)} />}
      {current === 'doc' && <DocTemplate preview={Boolean(previewTemplate)} />}

      {previewTemplate && (
        <div className="absolute bottom-4 right-4 flex items-center gap-2 rounded-full bg-black/80 px-3 py-1.5 text-[11px] text-white shadow-2xl ring-1 ring-white/20 backdrop-blur">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          预览模式 · 不会暂停播放
          <button
            className="ml-1 rounded-full bg-white/15 px-2 py-0.5 text-[10.5px] text-white transition hover:bg-white/25"
            onClick={() => preview(null)}
          >
            退出预览
          </button>
        </div>
      )}
    </div>
  )
}
