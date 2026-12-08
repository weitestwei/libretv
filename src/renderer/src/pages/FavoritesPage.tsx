import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { FavoriteItem } from '@shared/types'
import Poster from '../components/Poster'
import EmptyState from '../components/EmptyState'
import Button from '../components/ui/Button'
import IconButton from '../components/ui/IconButton'
import Icon from '../components/ui/Icon'
import Segmented from '../components/ui/Segmented'
import { useAppStore } from '../state/app'
import { getLibraryView, setLibraryView, type LibraryView } from '../lib/prefs'
import { relativeTime } from '../lib/utils'

export default function FavoritesPage(): JSX.Element {
  const nav = useNavigate()
  const favorites = useAppStore((s) => s.favorites)
  const loadFavorites = useAppStore((s) => s.loadFavorites)
  const toggleFavorite = useAppStore((s) => s.toggleFavorite)
  const toast = useAppStore((s) => s.toastShow)
  const [view, setView] = useState<LibraryView>(() => getLibraryView())
  const [sort, setSort] = useState<'added' | 'title'>('added')
  const [manage, setManage] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  useEffect(() => {
    void loadFavorites()
  }, [loadFavorites])

  const sorted = useMemo(() => {
    const list = [...favorites]
    if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
    else list.sort((a, b) => b.addedAt - a.addedAt)
    return list
  }, [favorites, sort])

  const changeView = (next: LibraryView): void => {
    setView(next)
    setLibraryView(next)
  }

  const toggleSelect = (key: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const removeOne = async (fav: FavoriteItem): Promise<void> => {
    await toggleFavorite({ ...fav })
    setSelected((prev) => {
      const next = new Set(prev)
      next.delete(fav.key)
      return next
    })
    toast('已取消收藏')
  }

  const removeSelected = async (): Promise<void> => {
    const targets = favorites.filter((f) => selected.has(f.key))
    if (targets.length === 0) return
    for (const fav of targets) await toggleFavorite({ ...fav })
    toast(`已取消 ${targets.length} 部收藏`)
    setSelected(new Set())
    setManage(false)
  }

  const open = (fav: FavoriteItem): void => {
    if (manage) toggleSelect(fav.key)
    else nav(`/detail/${fav.sourceId}/${fav.vodId}`)
  }

  return (
    <div className="stream-page">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="stream-page-heading">我的收藏</h1>
            <span className="rounded-sm border border-border-subtle bg-surface-raised px-2.5 py-0.5 text-[10px] font-semibold text-text-secondary">
              {favorites.length} 部
            </span>
          </div>
          <p className="stream-kicker mt-2">跨源珍藏片单，点击立即直达详情或续看</p>
        </div>
        <div className="flex items-center gap-2">
          <Segmented
            size="sm"
            options={[
              { value: 'added', label: '最近添加' },
              { value: 'title', label: '名称' }
            ]}
            value={sort}
            onChange={(v) => setSort(v)}
          />
          <div className="flex items-center gap-0.5 rounded-md border border-border-subtle bg-surface p-0.5">
            <IconButton
              icon="grid"
              label="网格视图"
              size={14}
              active={view === 'grid'}
              onClick={() => changeView('grid')}
              className="h-10 w-10"
            />
            <IconButton
              icon="list"
              label="列表视图"
              size={14}
              active={view === 'list'}
              onClick={() => changeView('list')}
              className="h-10 w-10"
            />
          </div>
          {favorites.length > 0 && (
            <Button
              size="sm"
              variant={manage ? 'soft' : 'secondary'}
              onClick={() => {
                setManage((v) => !v)
                setSelected(new Set())
              }}
            >
              {manage ? '完成' : '管理'}
            </Button>
          )}
        </div>
      </div>

      {manage && (
        <div className="stream-panel mb-4 flex flex-wrap items-center justify-between gap-3 border-accent/25 px-4 py-3">
          <span className="text-xs font-medium text-accent-soft">
            已选 {selected.size} 部
            {selected.size === 0 && ' · 点击卡片选择'}
          </span>
          <div className="flex items-center gap-2">
            <button
              className="text-xs text-slate-400 hover:text-slate-200"
              onClick={() =>
                setSelected(
                  selected.size === favorites.length ? new Set() : new Set(favorites.map((f) => f.key))
                )
              }
            >
              {selected.size === favorites.length ? '取消全选' : '全选'}
            </button>
            <Button size="sm" variant="danger" disabled={selected.size === 0} onClick={() => void removeSelected()}>
              取消收藏
            </Button>
          </div>
        </div>
      )}

      {favorites.length === 0 ? (
        <EmptyState
          text="还没有收藏"
          detail="在影片详情页点击「收藏」，之后就能从这里快速找到。"
          icon="star"
          action={
            <Button size="sm" onClick={() => nav('/discover')} icon={<Icon name="compass" size={14} />}>
              去发现好片
            </Button>
          }
        />
      ) : view === 'grid' ? (
        <div className="stream-shelf grid mobile-grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-x-3.5 gap-y-5">
          {sorted.map((f) => {
            const checked = selected.has(f.key)
            return (
              <div key={f.key} className="group relative">
                <button className="w-full text-left" onClick={() => open(f)}>
                  <div
                    className={
                      checked
                        ? 'relative aspect-[2/3] overflow-hidden rounded-md ring-2 ring-accent'
                        : 'relative aspect-[2/3] overflow-hidden rounded-md bg-surface-raised ring-1 ring-border-subtle transition group-hover:ring-accent/45'
                    }
                  >
                    <Poster src={f.pic} alt={f.title} className="h-full w-full" />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/15 opacity-80" />
                    <span className="absolute bottom-2 left-2 rounded-sm border border-white/15 bg-black/75 px-2 py-0.5 text-[9.5px] text-slate-200">
                      {f.sourceName}
                    </span>
                    {(manage || checked) && (
                      <span
                        className={
                          checked
                            ? 'absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-sm bg-accent text-white'
                            : 'absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-sm bg-black/55 text-transparent ring-1 ring-white/40'
                        }
                      >
                        <Icon name="check" size={13} strokeWidth={2.4} />
                      </span>
                    )}
                  </div>
                  <p className="mt-2 truncate text-[12.5px] font-medium text-slate-100 group-hover:text-accent-soft">
                    {f.title}
                  </p>
                  <p className="truncate text-[10.5px] text-slate-500">{relativeTime(f.addedAt)}</p>
                </button>
                {!manage && (
                  <button
                    aria-label="取消收藏"
                    className="absolute right-2 top-2 flex h-10 w-10 items-center justify-center rounded-md bg-black/65 text-accent-soft opacity-100 ring-1 ring-white/20 transition hover:bg-black/80 sm:opacity-0 sm:group-hover:opacity-100"
                    onClick={() => void removeOne(f)}
                  >
                    <Icon name="star-filled" size={13} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="grid gap-2.5 lg:grid-cols-2">
          {sorted.map((f) => {
            const checked = selected.has(f.key)
            return (
              <div
                key={f.key}
                className={
                  checked
                    ? 'stream-panel group flex items-center gap-3.5 border-accent/40 bg-accent/[0.06] p-3'
                    : 'stream-panel group flex items-center gap-3.5 p-3 transition hover:border-accent/35'
                }
              >
                <button className="flex min-w-0 flex-1 items-center gap-3.5 text-left" onClick={() => open(f)}>
                  <Poster src={f.pic} alt={f.title} className="h-[72px] w-[50px] shrink-0 rounded-md ring-1 ring-white/10" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-slate-100 group-hover:text-accent-soft">
                      {f.title}
                    </p>
                    <p className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                      <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] text-slate-400">
                        {f.sourceName}
                      </span>
                      <span>{relativeTime(f.addedAt)}</span>
                    </p>
                  </div>
                </button>
                {manage ? (
                  <span
                    className={
                      checked
                        ? 'flex h-6 w-6 items-center justify-center rounded-full bg-accent text-white'
                        : 'flex h-6 w-6 items-center justify-center rounded-full bg-white/[0.06] text-transparent ring-1 ring-white/20'
                    }
                  >
                    <Icon name="check" size={13} strokeWidth={2.4} />
                  </span>
                ) : (
                  <IconButton
                    icon="star-filled"
                    label="取消收藏"
                    size={15}
                    variant="danger"
                    className="text-amber-400 hover:text-red-300"
                    onClick={() => void removeOne(f)}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
