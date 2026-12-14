import { useEffect, useState } from 'react'
import type { StealthSettings, StealthTemplate } from '@shared/types'
import { STEALTH_TEMPLATES } from '@shared/stealth'
import Button from '../ui/Button'
import Icon from '../ui/Icon'
import Switch from '../ui/Switch'
import { cx } from '../../lib/utils'
import { formatHotkeyKey, normalizeHotkeyKey } from '../../lib/hotkeys'
import { useStealthStore } from '../../state/stealth'

interface Props {
  settings: StealthSettings
  onChange: (patch: Partial<StealthSettings>) => Promise<void>
}

export default function StealthSettingsSection({ settings, onChange }: Props): JSX.Element {
  const hotkeyStatus = useStealthStore((s) => s.hotkeyStatus)
  const refresh = useStealthStore((s) => s.refresh)
  const preview = useStealthStore((s) => s.preview)

  useEffect(() => {
    void refresh()
  }, [refresh])

  const conflict = settings.enabled && (!hotkeyStatus.normal || !hotkeyStatus.panic)
  const sameHotkey = settings.hotkey === settings.panicHotkey

  return (
    <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-gradient-to-br from-accent/[0.055] via-white/[0.03] to-white/[0.012] shadow-[inset_0_1px_0_rgba(255,255,255,0.065)]">
      <div className="flex items-start gap-3 p-4 sm:p-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-accent/30 to-accent/5 text-accent-soft ring-1 ring-accent/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
          <Icon name="eye-off" size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[13.5px] font-semibold text-white">隐私与应急</h2>
            <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[9px] font-medium text-emerald-300">
              桌面端
            </span>
          </div>
          <p className="mt-1 text-[10.5px] leading-relaxed text-slate-500">
            全局快捷键一键伪装成办公软件，或让窗口直接消失；进入时自动暂停并静音。
          </p>
        </div>
        <Switch
          checked={settings.enabled}
          onChange={(value) => void onChange({ enabled: value })}
          label="启用隐私与应急"
        />
      </div>

      <div className={cx('border-t border-white/[0.06] px-4 pb-4 sm:px-5', !settings.enabled && 'opacity-60')}>
        {conflict && (
          <div className="mt-4 flex items-start gap-2 rounded-xl bg-amber-400/10 px-3 py-2 text-[10.5px] leading-relaxed text-amber-200 ring-1 ring-amber-400/25">
            <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
            <span>
              快捷键未全部生效
              {sameHotkey ? '：两个快捷键不能相同。' : '：可能被其他软件占用，请重新录制。'}
            </span>
          </div>
        )}

        {/* 快捷键 */}
        <div className="mt-4">
          <div className="mb-2 flex items-center gap-2">
            <p className="text-[12px] font-semibold text-slate-200">快捷键</p>
            <span className="text-[10px] text-slate-500">任意应用在前台时都能触发</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <HotkeyRecorder
              label="伪装 / 恢复"
              value={settings.hotkey}
              enabled={settings.enabled}
              ok={hotkeyStatus.normal}
              onChange={(hotkey) => void onChange({ hotkey })}
            />
            <HotkeyRecorder
              label="紧急隐身"
              value={settings.panicHotkey}
              enabled={settings.enabled}
              ok={hotkeyStatus.panic}
              onChange={(panicHotkey) => void onChange({ panicHotkey })}
            />
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            伪装快捷键再按一次即恢复；紧急隐身会同时从屏幕、任务栏和 Alt-Tab 中移除窗口。也可以点下方「立即隐身」测试，窗口消失后按快捷键或双击托盘图标恢复。
          </p>
        </div>

        {/* 模板 */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-[12px] font-semibold text-slate-200">伪装界面</p>
              <span className="text-[10px] text-slate-500">可点击、可拖动，不是静态截图</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="eye" size={13} />}
                onClick={() => preview(settings.template)}
              >
                预览
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="eye-off" size={13} />}
                disabled={!settings.enabled || (!hotkeyStatus.normal && !settings.trayFallback)}
                onClick={() => void window.libretv.stealth.hide()}
              >
                立即隐身
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {STEALTH_TEMPLATES.map((template) => (
              <TemplateCard
                key={template.id}
                template={template}
                active={settings.template === template.id}
                onSelect={() => void onChange({ template: template.id })}
              />
            ))}
          </div>
        </div>

        {/* 行为 */}
        <div className="mt-5">
          <p className="mb-1 text-[12px] font-semibold text-slate-200">行为</p>
          <div className="divide-y divide-white/[0.05]">
            <ToggleRow
              title="退出时自动续播"
              desc="恢复进入前的播放位置与播放状态；如果进入前是暂停的，退出后保持暂停"
              checked={settings.resumeOnExit}
              onChange={(resumeOnExit) => void onChange({ resumeOnExit })}
            />
            <ToggleRow
              title="从任务栏隐藏"
              desc="伪装时同时从任务栏和 Alt-Tab 列表移除，任务栏上看不到 LibreTV"
              checked={settings.hideFromTaskbar}
              onChange={(hideFromTaskbar) => void onChange({ hideFromTaskbar })}
            />
            <ToggleRow
              title="防截屏 / 录屏"
              desc="Windows 10 2004+ 下尝试让捕获工具显示黑屏；部分采集方式仍可能绕过"
              checked={settings.contentProtection}
              onChange={(contentProtection) => void onChange({ contentProtection })}
            />
            <ToggleRow
              title="失焦自动静音"
              desc="切到其他窗口时自动静音，回来后恢复；适合经常在多个应用间切换的场景"
              checked={settings.muteOnBlur}
              onChange={(muteOnBlur) => void onChange({ muteOnBlur })}
            />
            <ToggleRow
              title="保留托盘兜底"
              desc="紧急隐身后可从托盘图标恢复；关闭后只能靠快捷键恢复，请确保快捷键可用"
              checked={settings.trayFallback}
              onChange={(trayFallback) => void onChange({ trayFallback })}
            />
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-white/[0.05] bg-white/[0.025] px-3 py-2.5 text-[10px] leading-relaxed text-slate-500">
          进入伪装会先由主进程静音，再暂停播放并保存进度；预览不会影响播放。受系统限制，无法隐藏任务管理器中的进程名，也无法保证覆盖所有录屏工具。
        </div>
      </div>
    </section>
  )
}

function HotkeyRecorder({
  label,
  value,
  enabled,
  ok,
  onChange
}: {
  label: string
  value: string
  enabled: boolean
  ok: boolean
  onChange: (value: string) => void
}): JSX.Element {
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState('')

  // 录制期间挂起系统级快捷键，否则按到旧组合键会直接触发伪装/隐身
  useEffect(() => {
    if (!recording) return
    void window.libretv.stealth.setRecording(true)
    return () => {
      void window.libretv.stealth.setRecording(false)
    }
  }, [recording])

  useEffect(() => {
    if (!recording) return
    setError('')
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(false)
        return
      }
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return

      const key = normalizeHotkeyKey(event.key)
      if (!key) {
        setError('请使用字母、数字或 F1–F10')
        return
      }
      const modifiers: string[] = []
      if (event.ctrlKey) modifiers.push('Control')
      if (event.altKey) modifiers.push('Alt')
      if (event.shiftKey) modifiers.push('Shift')
      if (event.metaKey) modifiers.push('Super')
      if (modifiers.length === 0) {
        setError('至少组合一个 Ctrl / Alt / Shift')
        return
      }
      setRecording(false)
      setError('')
      onChange([...modifiers, key].join('+'))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, onChange])

  const status = !enabled ? 'off' : recording ? 'recording' : ok ? 'ok' : 'conflict'

  return (
    <div>
      <button
        type="button"
        onClick={() => setRecording((current) => !current)}
        className={cx(
          'flex min-h-[56px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition',
          recording
            ? 'border-accent/55 bg-accent/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
            : 'border-white/[0.07] bg-white/[0.03] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:bg-white/[0.055] hover:border-white/[0.13]'
        )}
      >
        <span className="min-w-0">
          <span className="mb-1.5 flex items-center gap-1.5 text-[10px] text-slate-500">
            {label}
            <StatusDot status={status} />
            <span
              className={cx(
                status === 'ok' && 'text-emerald-400/90',
                status === 'conflict' && 'text-red-400/90',
                status === 'off' && 'text-slate-600',
                status === 'recording' && 'text-accent-soft'
              )}
            >
              {status === 'off'
                ? '未启用'
                : status === 'recording'
                  ? '录制中…'
                  : status === 'ok'
                    ? '已生效'
                    : '被占用'}
            </span>
          </span>
          {recording ? (
            <span className="flex items-center gap-2 text-[11.5px] text-accent-soft">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
              请按下新的组合键，Esc 取消
            </span>
          ) : (
            <Keycaps value={value} />
          )}
        </span>
        <span className="shrink-0 rounded-full bg-white/[0.05] px-2 py-0.5 text-[9.5px] text-slate-400">
          {recording ? '监听中' : '点击修改'}
        </span>
      </button>
      {error && <p className="mt-1 text-[9.5px] text-red-400/90">{error}</p>}
    </div>
  )
}

function Keycaps({ value }: { value: string }): JSX.Element {
  const parts = value.split('+').filter(Boolean)
  return (
    <span className="flex flex-wrap items-center gap-1">
      {parts.map((part, index) => (
        <span key={`${part}-${index}`} className="flex items-center gap-1">
          {index > 0 && <span className="text-[9px] text-slate-600">+</span>}
          <kbd className="min-w-[24px] rounded-md border border-white/[0.14] bg-white/[0.07] px-1.5 py-0.5 text-center font-mono text-[10.5px] text-slate-100 shadow-[inset_0_-1px_0_rgba(0,0,0,0.4),inset_0_1px_0_rgba(255,255,255,0.1)]">
            {formatHotkeyKey(part)}
          </kbd>
        </span>
      ))}
    </span>
  )
}

function StatusDot({ status }: { status: 'off' | 'recording' | 'ok' | 'conflict' }): JSX.Element {
  return (
    <span
      className={cx(
        'h-1.5 w-1.5 rounded-full',
        status === 'ok' && 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]',
        status === 'conflict' && 'bg-red-400 shadow-[0_0_6px_rgba(248,113,113,0.8)]',
        status === 'off' && 'bg-slate-600',
        status === 'recording' && 'animate-pulse bg-accent'
      )}
    />
  )
}

function TemplateCard({
  template,
  active,
  onSelect
}: {
  template: (typeof STEALTH_TEMPLATES)[number]
  active: boolean
  onSelect: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cx(
        'group relative rounded-xl border p-1.5 text-left transition',
        active
          ? 'border-accent/50 bg-accent/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.09)]'
          : 'border-white/[0.07] bg-white/[0.025] hover:border-white/[0.15] hover:bg-white/[0.05]'
      )}
    >
      <MiniPreview template={template.id} />
      <div className="mt-1.5 flex items-center justify-between gap-1 px-0.5">
        <span className={cx('text-[11px] font-medium', active ? 'text-white' : 'text-slate-300')}>
          {template.shortName}
        </span>
        {active && (
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-accent text-ink-1000">
            <Icon name="check" size={10} strokeWidth={2.4} />
          </span>
        )}
      </div>
      <p className="mt-0.5 line-clamp-2 px-0.5 text-[9px] leading-snug text-slate-500">
        {template.description}
      </p>
    </button>
  )
}

function MiniPreview({ template }: { template: StealthTemplate }): JSX.Element {
  if (template === 'excel') {
    return (
      <div className="h-[52px] overflow-hidden rounded-md bg-white ring-1 ring-black/20">
        <div className="flex h-[10px] items-center gap-1 bg-[#217346] px-1.5">
          <span className="h-1 w-1 rounded-full bg-white/70" />
          <span className="h-1 w-6 rounded-full bg-white/40" />
        </div>
        <div className="flex h-[6px] items-center gap-1 border-b border-[#e2e2e2] px-1.5">
          <span className="h-[2px] w-4 rounded bg-[#217346]" />
          <span className="h-[2px] w-3 rounded bg-[#d0d0d0]" />
          <span className="h-[2px] w-3 rounded bg-[#d0d0d0]" />
        </div>
        <div className="grid grid-cols-4 gap-px bg-[#e5e5e5] p-px">
          {Array.from({ length: 12 }, (_, index) => (
            <span key={index} className={cx('h-[7px] bg-white', index === 5 && 'bg-[#e2f0d9]')} />
          ))}
        </div>
      </div>
    )
  }
  if (template === 'code') {
    return (
      <div className="h-[52px] overflow-hidden rounded-md bg-[#1e1e1e] ring-1 ring-black/40">
        <div className="flex h-[10px] items-center gap-1 bg-[#323233] px-1.5">
          <span className="h-1 w-1 rounded-full bg-[#007acc]" />
          <span className="h-1 w-5 rounded-full bg-white/20" />
        </div>
        <div className="flex h-[42px]">
          <div className="w-3 border-r border-black/40 bg-[#333333]" />
          <div className="flex-1 px-1.5 py-1">
            <div className="mb-1 h-[2px] w-6 rounded bg-[#569cd6]" />
            <div className="mb-1 h-[2px] w-9 rounded bg-[#ce9178]" />
            <div className="mb-1 ml-2 h-[2px] w-7 rounded bg-[#dcdcaa]" />
            <div className="mb-1 ml-2 h-[2px] w-10 rounded bg-[#9cdcfe]" />
            <div className="h-[2px] w-5 rounded bg-[#6a9955]" />
          </div>
          <div className="w-2 border-l border-black/40 bg-[#1e1e1e]" />
        </div>
      </div>
    )
  }
  if (template === 'mail') {
    return (
      <div className="h-[52px] overflow-hidden rounded-md bg-white ring-1 ring-black/20">
        <div className="flex h-[10px] items-center gap-1 bg-[#0f6cbd] px-1.5">
          <span className="h-1 w-1 rounded-full bg-white/80" />
          <span className="h-1 w-7 rounded-full bg-white/40" />
        </div>
        <div className="flex h-[42px]">
          <div className="w-1/4 border-r border-[#e8e8e8] bg-[#faf9f8] p-1">
            <div className="mb-1 h-[2px] w-4 rounded bg-[#0f6cbd]" />
            <div className="mb-1 h-[2px] w-5 rounded bg-[#d0d0d0]" />
            <div className="h-[2px] w-4 rounded bg-[#d0d0d0]" />
          </div>
          <div className="w-1/3 border-r border-[#e8e8e8] p-1">
            <div className="mb-1 h-[2px] w-6 rounded bg-[#444]" />
            <div className="mb-1 h-[2px] w-8 rounded bg-[#c8c8c8]" />
            <div className="mb-1 h-[2px] w-7 rounded bg-[#e0e0e0]" />
            <div className="h-[2px] w-6 rounded bg-[#e0e0e0]" />
          </div>
          <div className="flex-1 p-1.5">
            <div className="mb-1 h-[2px] w-9 rounded bg-[#0f6cbd]" />
            <div className="mb-1 h-[2px] w-full rounded bg-[#e0e0e0]" />
            <div className="mb-1 h-[2px] w-4/5 rounded bg-[#e0e0e0]" />
            <div className="h-[2px] w-3/5 rounded bg-[#e0e0e0]" />
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="h-[52px] overflow-hidden rounded-md bg-[#e6e6e6] ring-1 ring-black/20">
      <div className="flex h-[10px] items-center gap-1 bg-[#f3f3f3] px-1.5">
        <span className="h-1 w-1 rounded-full bg-[#2b579a]" />
        <span className="h-1 w-7 rounded-full bg-[#c8c8c8]" />
      </div>
      <div className="mx-auto mt-1 h-[39px] w-[62%] bg-white px-2 py-1 shadow-sm">
        <div className="mx-auto mb-1 h-[3px] w-3/4 rounded bg-[#2b579a]" />
        <div className="mb-1 h-[2px] w-full rounded bg-[#e0e0e0]" />
        <div className="mb-1 h-[2px] w-11/12 rounded bg-[#e0e0e0]" />
        <div className="mb-1 h-[2px] w-4/5 rounded bg-[#e0e0e0]" />
        <div className="h-[2px] w-3/5 rounded bg-[#e0e0e0]" />
      </div>
    </div>
  )
}

function ToggleRow({
  title,
  desc,
  checked,
  onChange
}: {
  title: string
  desc: string
  checked: boolean
  onChange: (value: boolean) => void
}): JSX.Element {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
      <span className="min-w-0">
        <span className="block text-[12.5px] font-medium text-slate-200">{title}</span>
        <span className="mt-0.5 block text-[10.5px] leading-relaxed text-slate-500">{desc}</span>
      </span>
      <Switch checked={checked} onChange={onChange} label={title} />
    </label>
  )
}
