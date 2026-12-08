import { useEffect, useState } from 'react'
import type { MusicPlaylist } from '../../music/types'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import Sheet from '../ui/Sheet'
import Button from '../ui/Button'
import Icon from '../ui/Icon'

interface Props {
  open: boolean
  onClose: () => void
  onCreated?: (playlist: MusicPlaylist) => void
}

export default function CreatePlaylistDialog({ open, onClose, onCreated }: Props): JSX.Element {
  const createPlaylist = useMusicStore((state) => state.createPlaylist)
  const toast = useAppStore((state) => state.toastShow)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')

  useEffect(() => {
    if (!open) return
    setName('')
    setDescription('')
  }, [open])

  const submit = (): void => {
    if (!name.trim()) return
    const playlist = createPlaylist(name, description)
    toast(`歌单「${playlist.name}」已创建`)
    onCreated?.(playlist)
    onClose()
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      side="bottom"
      title="新建歌单"
      subtitle="把喜欢的音乐收进同一个情绪里"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button size="sm" icon={<Icon name="plus" size={13} />} onClick={submit} disabled={!name.trim()}>
            创建歌单
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="music-field">
          <span className="music-field-label">
            歌单名称 <span className="text-rose-400">*</span>
          </span>
          <input
            className="music-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit()
            }}
            placeholder="例如：凌晨三点的环路"
            autoFocus
            maxLength={40}
          />
        </label>
        <label className="music-field">
          <span className="music-field-label">描述（可选）</span>
          <textarea
            className="music-input min-h-[72px] resize-none"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="写给这个歌单的一句话…"
            maxLength={160}
          />
        </label>
      </div>
    </Sheet>
  )
}
