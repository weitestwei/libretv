import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { MusicTrack } from '../../music/types'
import {
  createCustomSource,
  loadCustomSources,
  saveCustomSources,
  sourceHostname,
  syncCustomSource,
  type CustomMusicSource,
  type CustomSourceKindInput
} from '../../music/sources'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import Sheet from '../ui/Sheet'
import Button from '../ui/Button'
import Icon from '../ui/Icon'
import TrackRow from './TrackRow'

interface Props {
  open: boolean
  onClose: () => void
}

const KIND_OPTIONS: Array<{ value: CustomSourceKindInput; label: string }> = [
  { value: 'auto', label: '自动识别格式' },
  { value: 'json', label: 'JSON 曲目清单' },
  { value: 'm3u', label: 'M3U / PLS 播放列表' },
  { value: 'rss', label: 'RSS / Atom 播客' }
]

export default function CustomMusicSourcesDialog({ open, onClose }: Props): JSX.Element {
  const nav = useNavigate()
  const replaceCustomSourceTracks = useMusicStore((state) => state.replaceCustomSourceTracks)
  const playOnlineQueue = useMusicStore((state) => state.playOnlineQueue)
  const toast = useAppStore((state) => state.toastShow)

  const [sources, setSources] = useState<CustomMusicSource[]>([])
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [kind, setKind] = useState<CustomSourceKindInput>('auto')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [preview, setPreview] = useState<MusicTrack[]>([])
  const [previewTitle, setPreviewTitle] = useState('')

  useEffect(() => {
    if (open) {
      setSources(loadCustomSources())
      setPreview([])
      setPreviewTitle('')
    }
  }, [open])

  const refresh = (): void => setSources(loadCustomSources())

  const addSource = async (): Promise<void> => {
    const targetUrl = url.trim()
    if (!/^https?:\/\//i.test(targetUrl)) {
      toast('请输入以 http(s):// 开头的公开清单地址', 'error')
      return
    }
    setBusyId('add')
    try {
      const result = await createCustomSource({ name: name.trim() || undefined, url: targetUrl, kind })
      const nextSources = [...loadCustomSources(), result.source]
      saveCustomSources(nextSources)
      replaceCustomSourceTracks(result.source.id, result.tracks)
      setSources(nextSources)
      setPreview(result.tracks)
      setPreviewTitle(result.source.name)
      setUrl('')
      setName('')
      toast(`已导入「${result.source.name}」${result.tracks.length} 首曲目`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : '读取自定义音源失败', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const sync = async (source: CustomMusicSource): Promise<void> => {
    setBusyId(source.id)
    try {
      const result = await syncCustomSource(source)
      const nextSources = loadCustomSources().map((item) => (item.id === source.id ? result.source : item))
      saveCustomSources(nextSources)
      replaceCustomSourceTracks(source.id, result.tracks)
      setSources(nextSources)
      setPreview(result.tracks)
      setPreviewTitle(result.source.name)
      toast(`「${result.source.name}」已同步 ${result.tracks.length} 首`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : '同步失败', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const remove = (source: CustomMusicSource): void => {
    replaceCustomSourceTracks(source.id, [])
    const nextSources = loadCustomSources().filter((item) => item.id !== source.id)
    saveCustomSources(nextSources)
    setSources(nextSources)
    toast(`已移除自定义音源「${source.name}」`, 'info')
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      side="right"
      title="自定义音源"
      subtitle="导入公开 JSON / M3U / PLS / RSS 清单，只读取数据、不执行第三方脚本"
    >
      <div className="space-y-4">
        <div className="studio-panel-compact space-y-2.5 p-3.5">
          <div className="text-[12.5px] font-semibold text-white">添加清单</div>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="名称（可选，默认取站点域名）"
            className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-[12.5px] text-white outline-none focus:border-sky-400/50"
          />
          <input
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/tracks.json"
            aria-label="自定义音源地址"
            className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-[12.5px] text-white outline-none focus:border-sky-400/50"
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as CustomSourceKindInput)}
              aria-label="清单格式"
              className="rounded-xl border border-white/10 bg-[#121c2b] px-2.5 py-2 text-[12px] text-slate-200 outline-none"
            >
              {KIND_OPTIONS.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
            <Button size="sm" disabled={busyId !== null} onClick={() => void addSource()}>
              {busyId === 'add' ? '正在读取…' : '导入清单'}
            </Button>
          </div>
        </div>

        {preview.length > 0 && (
          <div className="studio-panel-compact p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="truncate text-[12.5px] font-semibold text-white">{previewTitle} · 最近导入</span>
              <button
                type="button"
                onClick={() => playOnlineQueue(preview, preview[0]?.id)}
                className="shrink-0 text-[11.5px] text-sky-300 hover:text-sky-200"
              >
                播放此清单
              </button>
            </div>
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {preview.slice(0, 30).map((track, index) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  compact
                  onPlay={() => playOnlineQueue(preview, track.id)}
                />
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="mb-2 flex items-center justify-between text-[12.5px] font-semibold text-white">
            <span>已添加的清单（{sources.length}）</span>
            {sources.length > 0 && (
              <button
                type="button"
                className="text-[11.5px] font-normal text-sky-300 hover:text-sky-200"
                onClick={() => {
                  onClose()
                  void nav('/music/library?tab=songs')
                }}
              >
                在曲库中查看
              </button>
            )}
          </div>
          {sources.length === 0 ? (
            <p className="py-4 text-[12px] text-slate-500">尚未添加自定义清单，可自行托管 JSON 曲库或订阅公开 RSS。</p>
          ) : (
            <div className="space-y-2">
              {sources.map((source) => (
                <div key={source.id} className="studio-panel-compact flex items-center gap-3 p-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-400/10 text-sky-200">
                    <Icon name="layers" size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-semibold text-white">{source.name}</p>
                    <p className="truncate text-[11px] text-slate-400">
                      {source.kind.toUpperCase()} · {source.trackCount} 首 · {sourceHostname(source.url)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void sync(source)}
                    className="shrink-0 rounded-lg bg-sky-400/10 px-2.5 py-1.5 text-[11.5px] text-sky-200 hover:bg-sky-400/20"
                  >
                    {busyId === source.id ? '同步中…' : '同步'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => remove(source)}
                    aria-label={`删除自定义音源 ${source.name}`}
                    className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-rose-300"
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  )
}
