import { useEffect, useState } from 'react'
import type { MusicTrack } from '../../music/types'
import { useMusicStore } from '../../state/music'
import { useAppStore } from '../../state/app'
import { PROVIDER_LABEL } from '../../music/online'
import { canDownloadTrack } from '../../music/download'
import Sheet from '../ui/Sheet'
import CoverArt from './CoverArt'
import Icon from '../ui/Icon'
import { cx } from '../../lib/utils'

interface Props {
  track: MusicTrack | null
  open: boolean
  onClose: () => void
}

function externalActionLabel(track: MusicTrack): string {
  switch (track.provider) {
    case 'itunes':
      return '在 Apple Music 打开'
    case 'audius':
      return '在 Audius 打开'
    case 'openverse':
      return '查看原始曲目与许可'
    case 'archive':
      return '在 Internet Archive 打开'
    case 'wikimedia':
      return '在维基共享查看'
    default:
      return '打开电台主页'
  }
}

/** 单曲更多操作：下一首播放 / 收藏 / 加入歌单 / 删除 */
export default function TrackMenu({ track, open, onClose }: Props): JSX.Element | null {
  const favorites = useMusicStore((state) => state.favorites)
  const playlists = useMusicStore((state) => state.playlists)
  const toggleFavorite = useMusicStore((state) => state.toggleFavorite)
  const playNext = useMusicStore((state) => state.playNext)
  const addToPlaylist = useMusicStore((state) => state.addToPlaylist)
  const removeTrack = useMusicStore((state) => state.removeTrack)
  const playTrack = useMusicStore((state) => state.playTrack)
  const downloadTrack = useMusicStore((state) => state.downloadTrack)
  const downloadingId = useMusicStore((state) => state.downloadingId)
  const downloadProgress = useMusicStore((state) => state.downloadProgress)
  const toast = useAppStore((state) => state.toastShow)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    if (!open) setConfirmDelete(false)
  }, [open])

  if (!track) return null

  const favorite = favorites.includes(track.id)
  const downloadCheck = canDownloadTrack(track)
  const downloading = downloadingId === track.id

  const actionClass =
    'flex w-full items-center gap-3 rounded-xl border border-transparent px-3 py-2.5 text-left text-[12.5px] text-slate-200 transition hover:border-white/[0.07] hover:bg-white/[0.05]'

  return (
    <Sheet open={open} onClose={onClose} side="bottom" title="歌曲操作" subtitle={track.title}>
      <div className="flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.055] to-white/[0.02] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <CoverArt track={track} label={false} className="h-12 w-12 shrink-0" rounded="rounded-xl" />
        <div className="min-w-0">
          <p className="truncate text-[13px] font-semibold text-white">{track.title}</p>
          <p className="mt-0.5 truncate text-[10.5px] text-slate-500">
            {track.artist}
            {track.album ? ` · ${track.album}` : ''}
            {track.provider ? ` · ${PROVIDER_LABEL[track.provider]}` : ''}
          </p>
          {track.license && (
            <p className="mt-1 flex items-center gap-1.5 text-[10px] text-emerald-300/80">
              <span className="truncate">许可：{track.license}</span>
              {track.licenseUrl && (
                <button
                  type="button"
                  onClick={() => {
                    void window.libretv.system.openExternal(track.licenseUrl ?? '')
                  }}
                  className="shrink-0 underline decoration-emerald-300/40 underline-offset-2 hover:text-emerald-200"
                >
                  查看
                </button>
              )}
            </p>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-col">
        <button
          type="button"
          className={actionClass}
          onClick={() => {
            playTrack(track.id)
            onClose()
          }}
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/15 text-accent-soft">
            <Icon name="play-circle" size={15} />
          </span>
          立即播放
        </button>
        <button
          type="button"
          className={actionClass}
          onClick={() => {
            playNext(track.id)
            toast('已设为下一首播放')
            onClose()
          }}
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/[0.05] text-slate-400">
            <Icon name="queue" size={15} />
          </span>
          下一首播放
        </button>
        {track.source !== 'local' && track.source !== 'demo' && (
          <button
            type="button"
            disabled={!downloadCheck.ok || Boolean(downloadingId)}
            className={cx(actionClass, (!downloadCheck.ok || Boolean(downloadingId)) && 'opacity-55')}
            onClick={() => {
              if (!downloadCheck.ok) return
              void downloadTrack(track.id)
                .then((result) => {
                  toast(
                    result.duplicate
                      ? '这首歌已经在本地音乐库中'
                      : '已下载到本地音乐库，可离线播放',
                    'success'
                  )
                  onClose()
                })
                .catch((error: unknown) => {
                  toast(error instanceof Error ? error.message : '下载失败', 'error')
                })
            }}
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15 text-sky-300">
              <Icon name="download" size={15} />
            </span>
            <span className="min-w-0 flex-1 truncate">
              {downloading
                ? `下载中… ${Math.round(downloadProgress * 100)}%`
                : downloadCheck.ok
                  ? '下载到本地'
                  : downloadCheck.reason}
            </span>
            {downloadCheck.ok && !downloading && (
              <span className="shrink-0 text-[9.5px] text-slate-500">离线可听</span>
            )}
          </button>
        )}
        <button
          type="button"
          className={actionClass}
          onClick={() => {
            toggleFavorite(track.id)
            toast(favorite ? '已取消收藏' : '已收藏')
          }}
        >
          <span
            className={cx(
              'flex h-7 w-7 items-center justify-center rounded-lg',
              favorite ? 'bg-rose-500/15 text-rose-400' : 'bg-white/[0.05] text-slate-400'
            )}
          >
            <Icon name={favorite ? 'heart-filled' : 'heart'} size={15} />
          </span>
          {favorite ? '取消收藏' : '收藏歌曲'}
        </button>
        {track.externalUrl && (
          <button
            type="button"
            className={actionClass}
            onClick={() => {
              void window.libretv.system.openExternal(track.externalUrl ?? '')
              onClose()
            }}
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/[0.05] text-slate-400">
              <Icon name="link" size={15} />
            </span>
            {externalActionLabel(track)}
          </button>
        )}
      </div>

      <div className="mt-3 border-t border-white/[0.06] pt-3">
        <p className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-slate-500">
          加入歌单
        </p>
        <div className="max-h-52 overflow-y-auto">
          {playlists.length === 0 && (
            <p className="px-3 py-2 text-[11px] text-slate-500">还没有歌单，可到「我的音乐」创建。</p>
          )}
          {playlists.map((playlist) => {
            const included = playlist.trackIds.includes(track.id)
            return (
              <button
                key={playlist.id}
                type="button"
                disabled={included}
                className={cx(actionClass, included && 'opacity-55')}
                onClick={() => {
                  const added = addToPlaylist(playlist.id, track.id)
                  toast(added ? `已加入「${playlist.name}」` : '歌曲已在该歌单中')
                  if (added) onClose()
                }}
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/[0.05] text-slate-400">
                  <Icon name={included ? 'check' : 'plus-circle'} size={15} />
                </span>
                <span className="min-w-0 flex-1 truncate">{playlist.name}</span>
                <span className="shrink-0 rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] tabular-nums text-slate-500">
                  {playlist.trackIds.length} 首
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {!track.builtin && (
        <div className="mt-3 border-t border-white/[0.06] pt-3">
          <button
            type="button"
            className={cx(
              'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-[12.5px] transition',
              confirmDelete
                ? 'border-red-500/30 bg-red-500/15 text-red-200'
                : 'border-transparent text-red-300/80 hover:border-red-500/20 hover:bg-red-500/10 hover:text-red-200'
            )}
            onClick={() => {
              if (!confirmDelete) {
                setConfirmDelete(true)
                return
              }
              void removeTrack(track.id)
              toast('已从音乐库移除')
              onClose()
            }}
          >
            <Icon name="trash" size={17} />
            {confirmDelete ? '再次点击确认删除（本地文件不会删除原文件）' : '从音乐库移除'}
          </button>
        </div>
      )}
    </Sheet>
  )
}
