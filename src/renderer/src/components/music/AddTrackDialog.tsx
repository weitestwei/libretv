import { useEffect, useState } from 'react'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import Sheet from '../ui/Sheet'
import Button from '../ui/Button'
import Icon from '../ui/Icon'

interface Props {
  open: boolean
  onClose: () => void
  /** true = 添加自定义电台（直播流） */
  radio?: boolean
}

/** 添加网络歌曲 / 自定义电台 */
export default function AddTrackDialog({ open, onClose, radio = false }: Props): JSX.Element {
  const addUrlTrack = useMusicStore((state) => state.addUrlTrack)
  const playTrack = useMusicStore((state) => state.playTrack)
  const toast = useAppStore((state) => state.toastShow)

  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')
  const [cover, setCover] = useState('')
  const [description, setDescription] = useState('')

  useEffect(() => {
    if (!open) return
    setUrl('')
    setTitle('')
    setArtist('')
    setCover('')
    setDescription('')
  }, [open])

  const submit = (): void => {
    try {
      const track = addUrlTrack({
        url,
        title,
        artist: radio ? artist || '自定义电台' : artist,
        cover,
        description,
        radio
      })
      toast(radio ? '电台已添加，正在连接…' : '网络歌曲已添加到音乐库')
      if (radio) playTrack(track.id, [track.id])
      onClose()
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      side="bottom"
      title={radio ? '添加自定义电台' : '添加网络歌曲'}
      subtitle={radio ? '支持 mp3 / aac 等直播流地址' : '支持 mp3 / flac / m4a 等音频直链'}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button size="sm" icon={<Icon name="plus" size={13} />} onClick={submit} disabled={!url.trim()}>
            {radio ? '添加并收听' : '添加到音乐库'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 pb-1">
        <label className="music-field">
          <span className="music-field-label">
            音频地址 <span className="text-rose-400">*</span>
          </span>
          <input
            className="music-input"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder={radio ? 'https://example.com/live.mp3' : 'https://example.com/song.mp3'}
            autoFocus
            inputMode="url"
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="music-field">
            <span className="music-field-label">{radio ? '电台名称' : '歌曲名'}</span>
            <input
              className="music-input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={radio ? '例如：深夜电台' : '留空则使用域名'}
            />
          </label>
          <label className="music-field">
            <span className="music-field-label">{radio ? '主播 / 厂牌' : '歌手'}</span>
            <input
              className="music-input"
              value={artist}
              onChange={(event) => setArtist(event.target.value)}
              placeholder={radio ? '例如：SomaFM' : '未知歌手'}
            />
          </label>
        </div>

        {!radio && (
          <label className="music-field">
            <span className="music-field-label">封面地址（可选）</span>
            <input
              className="music-input"
              value={cover}
              onChange={(event) => setCover(event.target.value)}
              placeholder="https://example.com/cover.jpg"
              inputMode="url"
            />
          </label>
        )}

        {radio && (
          <label className="music-field">
            <span className="music-field-label">电台简介（可选）</span>
            <textarea
              className="music-input min-h-[72px] resize-none"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="一句话介绍这个电台的声音…"
            />
          </label>
        )}

        <p className="rounded-xl bg-white/[0.035] px-3 py-2 text-[10.5px] leading-relaxed text-slate-500 ring-1 ring-white/[0.05]">
          请确保你有权访问并播放该地址。网络音频不经过转码，音质取决于源站。
        </p>
      </div>
    </Sheet>
  )
}
