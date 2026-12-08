import { useEffect } from 'react'
import type { UpdatePhase } from '@shared/updates'
import { useUpdateStore } from '../../state/updates'
import { isAndroid } from '../../mobile/platform'
import Button from '../ui/Button'
import Icon from '../ui/Icon'

const labels: Record<UpdatePhase, string> = {
  unconfigured: '更新服务尚未配置',
  idle: '检查是否有新版本',
  checking: '正在检查更新…',
  available: '发现新版本',
  unavailable: '该版本暂未提供 Android 安装包',
  'up-to-date': '当前已是最新版本',
  downloading: '正在下载更新文件…',
  downloaded: '安装包已准备好',
  installing: '正在打开安装程序…',
  error: '更新未完成'
}

function sizeText(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export default function UpdateSettingsSection(): JSX.Element {
  const status = useUpdateStore((state) => state.status)
  const busy = useUpdateStore((state) => state.busy)
  const error = useUpdateStore((state) => state.error)
  const refresh = useUpdateStore((state) => state.refresh)
  const phase = status?.phase ?? 'idle'
  const release = status?.release
  const reveal = status?.installAction === 'reveal'
  const label = reveal && phase === 'installing' ? '正在确认并打开下载位置…'
    : reveal && phase === 'downloaded' ? '更新文件已准备好' : labels[phase]
  const progress = status && status.totalBytes > 0
    ? Math.min(100, Math.round(status.downloadedBytes / status.totalBytes * 100)) : 0

  useEffect(() => {
    void refresh()
    if (!['checking', 'downloading', 'installing'].includes(phase)) return
    let retired = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async (): Promise<void> => {
      await refresh()
      if (!retired) timer = setTimeout(() => void poll(), 1000)
    }
    timer = setTimeout(() => void poll(), 1000)
    return () => { retired = true; clearTimeout(timer) }
  }, [refresh, phase])

  useEffect(() => {
    const onVisible = (): void => { if (!document.hidden) void refresh() }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  return (
    <section className="rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.04] to-white/[0.012] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] sm:p-5">
      <div className="mb-3.5 flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent/10 text-accent-soft ring-1 ring-accent/25">
          <Icon name="download" size={16} />
        </span>
        <div>
          <h2 className="text-[14px] font-semibold text-slate-100">在线更新</h2>
          <p className="mt-0.5 text-[11px] text-slate-500">{reveal ? '启动后检查新版本，下载后打开文件位置，由你手动更新' : '启动后检查新版本，下载完成后由你确认安装'}</p>
        </div>
      </div>
      <div aria-live="polite" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[13px] font-medium text-slate-200">{label}</p>
          {status && <span className="font-mono text-[11px] text-slate-500">当前 v{status.currentVersion}</span>}
        </div>
        {phase === 'unconfigured' && (
          <p className="text-xs leading-relaxed text-slate-500">此安装包暂未连接更新服务，配置发布站点后即可在这里下载新版。</p>
        )}
        {phase === 'unavailable' && (
          <p className="text-xs leading-relaxed text-slate-500">发布者提供 Android 安装包后，可重新检查更新。</p>
        )}
        {release && (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-accent-soft">v{release.version}</span>
              <span className="text-slate-500">{sizeText(release.size)} · {new Date(release.publishedAt).toLocaleDateString()}</span>
            </div>
            {release.notes && <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-400">{release.notes}</p>}
          </div>
        )}
        {phase === 'downloading' && status && (
          <div>
            <div role="progressbar" aria-label="更新下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress}%` }} />
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500">{sizeText(status.downloadedBytes)} / {sizeText(status.totalBytes)} · {progress}%</p>
          </div>
        )}
        {status?.verificationNotice && <p className="text-xs leading-relaxed text-amber-300">{status.verificationNotice}</p>}
        {(error || status?.error) && <p role="alert" className="break-words text-xs leading-relaxed text-amber-300">{error || status?.error}</p>}
        {phase === 'downloaded' && (
          <p className="text-xs leading-relaxed text-slate-500">
            {reveal ? '点击后由原生窗口确认并打开下载位置。请自行安装或使用新版本；应用不会自动运行安装包或退出。'
              : isAndroid ? '点击安装后按系统提示确认。若需允许安装此来源，授权返回后再次点击安装。'
                : '点击后打开安装程序。确认安装时会保存数据并退出应用。'}
          </p>
        )}
      </div>
      <div className="mt-3.5 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" loading={phase === 'checking'} disabled={busy || ['unconfigured', 'downloading', 'installing'].includes(phase)} onClick={() => void useUpdateStore.getState().check()}>
          检查更新
        </Button>
        {(phase === 'available' || (phase === 'error' && release)) && (
          <Button size="sm" disabled={busy} icon={<Icon name="download" size={13} />} onClick={() => void useUpdateStore.getState().download()}>
            {phase === 'error' ? '重新下载' : '下载更新'}
          </Button>
        )}
        {phase === 'downloading' && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void useUpdateStore.getState().cancel()}>取消下载</Button>
        )}
        {phase === 'downloaded' && (
          <Button size="sm" loading={busy} onClick={() => void useUpdateStore.getState().install()}>{reveal ? '打开下载位置' : '安装更新'}</Button>
        )}
      </div>
    </section>
  )
}
