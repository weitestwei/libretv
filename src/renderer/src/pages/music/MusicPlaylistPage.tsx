import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { MusicTrack } from '../../music/types'
import { paletteFor } from '../../music/catalog'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import { formatTime, cx } from '../../lib/utils'
import { PlaylistCover } from '../../components/music/CoverArt'
import TrackRow from '../../components/music/TrackRow'
import TrackMenu from '../../components/music/TrackMenu'
import MusicNav from '../../components/music/MusicNav'
import EmptyState from '../../components/EmptyState'
import Button from '../../components/ui/Button'
import Icon from '../../components/ui/Icon'
import IconButton from '../../components/ui/IconButton'

export default function MusicPlaylistPage(): JSX.Element {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const init = useMusicStore((state) => state.init)
  const tracks = useMusicStore((state) => state.tracks)
  const playlists = useMusicStore((state) => state.playlists)
  const playQueue = useMusicStore((state) => state.playQueue)
  const playPlaylist = useMusicStore((state) => state.playPlaylist)
  const removeFromPlaylist = useMusicStore((state) => state.removeFromPlaylist)
  const deletePlaylist = useMusicStore((state) => state.deletePlaylist)
  const renamePlaylist = useMusicStore((state) => state.renamePlaylist)
  const toast = useAppStore((state) => state.toastShow)

  const [menuTrack, setMenuTrack] = useState<MusicTrack | null>(null)
  const [editing, setEditing] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    init()
  }, [init])

  const playlist = playlists.find((item) => item.id === id)
  const items = useMemo(
    () =>
      (playlist?.trackIds ?? [])
        .map((trackId) => tracks.find((track) => track.id === trackId))
        .filter((track): track is MusicTrack => Boolean(track)),
    [playlist, tracks]
  )
  const palette = paletteFor(playlist?.id ?? id, playlist?.gradient)
  const totalDuration = items.reduce((sum, track) => sum + (track.duration || 0), 0)
  const totalLabel =
    totalDuration > 0
      ? `${Math.floor(totalDuration / 60)} 分钟`
      : items.length > 0
        ? '时长待加载'
        : '空歌单'

  useEffect(() => {
    if (playlist) setNameDraft(playlist.name)
  }, [playlist])

  if (!playlist) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon="library"
          text="歌单不存在或已被删除"
          detail="返回我的音乐，看看其他歌单。"
          action={
            <Button size="sm" onClick={() => nav('/music/library?tab=playlists')}>
              返回我的音乐
            </Button>
          }
        />
      </div>
    )
  }

  const playAll = (shuffle = false): void => {
    if (items.length === 0) return
    const queue = items.map((track) => track.id)
    if (shuffle) playQueue(queue, queue[Math.floor(Math.random() * queue.length)])
    else playPlaylist(playlist.id)
  }

  const saveName = (): void => {
    if (nameDraft.trim()) renamePlaylist(playlist.id, nameDraft)
    setEditing(false)
  }

  return (
    <div className="music-page stream-page music-studio" data-accent="rose">
      <MusicNav active="library" />
      <div className="mb-3.5 flex items-center gap-2">
        <IconButton icon="chevron-left" label="返回" variant="soft" onClick={() => nav(-1)} />
        <span className="text-[11px] text-slate-500">歌单</span>
        <span className="text-slate-700">/</span>
        <span className="truncate text-[11px] font-medium text-slate-300">{playlist.name}</span>
      </div>

      <section className="music-featured relative mb-6 overflow-hidden rounded-[28px] border border-white/[0.1] shadow-cinema">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `linear-gradient(120deg, ${palette.from} 0%, ${palette.via} 48%, ${palette.to} 100%)`
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `radial-gradient(circle at 78% 14%, ${palette.glow}66, transparent 44%), linear-gradient(to right, rgba(4,6,12,0.88), rgba(4,6,12,0.5) 58%, rgba(4,6,12,0.22))`
          }}
        />
        <div className="music-grain pointer-events-none absolute inset-0 opacity-[0.12]" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent" />
        <div className="relative flex flex-col gap-5 p-5 sm:flex-row sm:items-end sm:p-7">
          <PlaylistCover
            tracks={items}
            gradient={playlist.gradient}
            rounded="rounded-[24px]"
            className="h-[148px] w-[148px] shrink-0 shadow-[0_28px_64px_-22px_rgba(0,0,0,0.92)] sm:h-[188px] sm:w-[188px]"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-full border border-white/20 bg-black/30 px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.18em] text-white/85 backdrop-blur-md">
                {playlist.builtin ? '精选歌单' : '我的歌单'}
              </span>
              <span className="rounded-full border border-white/15 bg-black/25 px-2.5 py-1 text-[9.5px] text-white/75 backdrop-blur-md">
                {items.length} 首 · {totalLabel}
              </span>
            </div>

            {editing ? (
              <div className="mt-3 flex max-w-lg items-center gap-2">
                <input
                  value={nameDraft}
                  onChange={(event) => setNameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') saveName()
                    if (event.key === 'Escape') setEditing(false)
                  }}
                  className="music-input h-10 flex-1 text-[16px] font-semibold"
                  autoFocus
                  maxLength={40}
                />
                <Button size="sm" onClick={saveName}>
                  保存
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  取消
                </Button>
              </div>
            ) : (
              <div className="mt-2.5 flex items-start gap-2">
                <h1 className="min-w-0 flex-1 text-[27px] font-bold leading-tight tracking-tight text-white sm:text-[36px]">
                  {playlist.name}
                </h1>
                <IconButton
                  icon="edit"
                  label="重命名歌单"
                  size={14}
                  variant="ghost"
                  className="mt-1 text-white/55 hover:bg-white/10 hover:text-white"
                  onClick={() => setEditing(true)}
                />
              </div>
            )}

            <p className="mt-2 line-clamp-2 max-w-2xl text-[12px] leading-relaxed text-white/65">
              {playlist.description || '把喜欢的声音留在同一个地方。'}
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                size="lg"
                icon={<Icon name="play" size={15} />}
                onClick={() => playAll(false)}
                disabled={items.length === 0}
                className="shadow-[0_16px_40px_-14px_rgba(0,0,0,0.85)]"
              >
                播放全部
              </Button>
              <Button
                size="lg"
                variant="secondary"
                icon={<Icon name="shuffle" size={14} />}
                onClick={() => playAll(true)}
                disabled={items.length === 0}
                className="border border-white/15 bg-white/10 text-white backdrop-blur-md hover:bg-white/15"
              >
                随机播放
              </Button>
              <Button
                size="lg"
                variant="ghost"
                icon={<Icon name="plus" size={14} />}
                onClick={() => nav('/music/library')}
                className="text-white/70 hover:bg-white/10 hover:text-white"
              >
                添加歌曲
              </Button>
              <button
                type="button"
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true)
                    return
                  }
                  deletePlaylist(playlist.id)
                  toast('歌单已删除')
                  nav('/music/library?tab=playlists')
                }}
                className={cx(
                  'ml-auto flex h-9 items-center gap-1.5 rounded-full px-3 text-[11px] transition',
                  confirmDelete
                    ? 'bg-red-500/20 text-red-100 ring-1 ring-red-400/40'
                    : 'text-white/50 hover:bg-white/10 hover:text-white/85'
                )}
              >
                <Icon name="trash" size={13} />
                {confirmDelete ? '确认删除？' : '删除歌单'}
              </button>
            </div>
          </div>
        </div>
      </section>

      {items.length === 0 ? (
        <EmptyState
          icon="music"
          text="这个歌单还没有歌"
          detail="去音乐库，把喜欢的歌曲加入这个歌单。"
          action={
            <Button size="sm" icon={<Icon name="plus" size={13} />} onClick={() => nav('/music/library')}>
              去添加歌曲
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-0.5 pb-6">
          {/* 曲目表头 */}
          <div className="mb-1 hidden items-center gap-3 border-b border-white/[0.06] px-3 pb-2 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-slate-500 sm:flex">
            <span className="w-6 text-center">#</span>
            <span className="w-11" />
            <span className="flex-1">标题 / 歌手</span>
            <span className="w-14 text-right">时长</span>
            <span className="w-[104px] text-center">操作</span>
          </div>

          {items.map((track, index) => (
            <TrackRow
              key={track.id}
              track={track}
              index={index}
              queue={items.map((item) => item.id)}
              onMore={setMenuTrack}
              trailing={
                <IconButton
                  icon="close"
                  label="从歌单移除"
                  size={12}
                  variant="ghost"
                  className="h-8 w-8 opacity-60 sm:opacity-0 sm:group-hover:opacity-100"
                  onClick={(event) => {
                    event.stopPropagation()
                    removeFromPlaylist(playlist.id, track.id)
                    toast('已从歌单移除')
                  }}
                />
              }
            />
          ))}
          <div className="mt-3 px-2 text-[10px] text-slate-600">
            共 {items.length} 首{totalDuration > 0 ? ` · ${formatTime(totalDuration)}` : ''}
          </div>
        </div>
      )}

      <TrackMenu track={menuTrack} open={Boolean(menuTrack)} onClose={() => setMenuTrack(null)} />
    </div>
  )
}
