import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { LiveFavorite } from '@shared/types'
import { useAppStore } from '../state/app'
import Icon from '../components/ui/Icon'
import IconButton from '../components/ui/IconButton'
import Button from '../components/ui/Button'
import Sheet from '../components/ui/Sheet'
import EmptyState from '../components/EmptyState'
import { Skeleton } from '../components/ui/Skeleton'
import { addRecentChannel, getRecentChannels, type RecentChannel } from '../lib/prefs'
import { cx } from '../lib/utils'

interface SourceChannels {
  sourceId: string
  sourceName: string
  channels: Array<{
    id: string
    name: string
    url: string
    group: string
    logo?: string
    nested?: boolean
    headers?: { userAgent?: string; referer?: string }
  }>
  error?: string
}

interface ChannelEntry {
  sourceId: string
  sourceName: string
  ch: SourceChannels['channels'][number]
}

interface MergedChannel {
  key: string
  name: string
  group: string
  logo?: string
  entries: ChannelEntry[]
}

export default function LivePage(): JSX.Element {
  const nav = useNavigate()
  const toast = useAppStore((s) => s.toastShow)
  const [groups, setGroups] = useState<SourceChannels[]>([])
  const [loading, setLoading] = useState(true)
  const [currentGroup, setCurrentGroup] = useState('全部')
  const [keyword, setKeyword] = useState('')
  /** 输入筛选词（150ms 防抖后生效）：频道量大，逐字符全量过滤太贵。 */
  const [debouncedKeyword, setDebouncedKeyword] = useState('')
  const [favOnly, setFavOnly] = useState(false)
  const [liveFavorites, setLiveFavorites] = useState<LiveFavorite[]>([])
  const [refreshing, setRefreshing] = useState(false)
  const [pick, setPick] = useState<MergedChannel | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [recent, setRecent] = useState<RecentChannel[]>(() => getRecentChannels())

  const load = useCallback(
    async (force = false) => {
      setLoading(true)
      if (force) setRefreshing(true)
      try {
        const [result, favs] = await Promise.all([
          window.libretv.live.channels(force) as Promise<SourceChannels[]>,
          window.libretv.live.favoritesList() as Promise<LiveFavorite[]>
        ])
        setGroups(result)
        setLiveFavorites(favs)
        const hasContent = result.some((g) => g.channels.length > 0)
        if (!hasContent && result.length === 0) {
          toast('还没有直播源，可手动添加频道或到「源管理」导入 M3U 订阅', 'info')
        }
      } catch (err) {
        toast(`直播源加载失败：${err instanceof Error ? err.message : String(err)}`, 'error')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [toast]
  )

  useEffect(() => {
    void load()
  }, [load])

  // 150ms 输入防抖：过滤走 debouncedKeyword，输入不清空时立即生效（清空无延迟）。
  useEffect(() => {
    if (!keyword) {
      setDebouncedKeyword('')
      return
    }
    const timer = setTimeout(() => setDebouncedKeyword(keyword), 150)
    return () => clearTimeout(timer)
  }, [keyword])

  // 收藏 URL 索引：merged 过滤与单行 isFav 都走 Set O(1) 查找，替代逐项 some 的 O(n·f)。
  const favoriteUrlSet = useMemo(() => new Set(liveFavorites.map((f) => f.url)), [liveFavorites])

  const allChannels = useMemo(() => {
    const list: ChannelEntry[] = []
    for (const g of groups) {
      for (const ch of g.channels) list.push({ sourceId: g.sourceId, sourceName: g.sourceName, ch })
    }
    return list
  }, [groups])

  const groupNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { ch } of allChannels) {
      const name = ch.group || '未分组'
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return [
      { name: '全部', count: allChannels.length },
      ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }))
    ]
  }, [allChannels])

  const merged = useMemo(() => {
    const kw = debouncedKeyword.trim().toLowerCase()
    const map = new Map<string, MergedChannel>()
    for (const entry of allChannels) {
      const { ch } = entry
      if (favOnly && !favoriteUrlSet.has(ch.url)) continue
      if (currentGroup !== '全部' && (ch.group || '未分组') !== currentGroup) continue
      if (kw && !ch.name.toLowerCase().includes(kw)) continue
      if (!ch.url) continue
      const key = `${ch.group || '未分组'}|${ch.name.trim().toLowerCase()}`
      let item = map.get(key)
      if (!item) {
        item = { key, name: ch.name, group: ch.group || '未分组', logo: ch.logo, entries: [] }
        map.set(key, item)
      } else if (!item.logo && ch.logo) {
        item.logo = ch.logo
      }
      item.entries.push(entry)
    }
    return [...map.values()]
  }, [allChannels, currentGroup, debouncedKeyword, favOnly, favoriteUrlSet])

  const sourcesWithErrors = groups.filter((g) => g.error)

  const isFav = (url: string): boolean => favoriteUrlSet.has(url)

  /** 收藏/最近观看丢失 nested 标记时，按已知的嵌套源域名兜底 */
  const isNestedSource = (url: string): boolean => /173\.208\.212\.130/i.test(url)

  const playChannel = (entry: ChannelEntry, logo?: string): void => {
    const { ch } = entry
    sessionStorage.setItem(
      'live-play',
      JSON.stringify({
        sourceId: entry.sourceId,
        name: ch.name,
        url: ch.url,
        group: ch.group,
        nested: ch.nested ?? isNestedSource(ch.url),
        headers: ch.headers
      })
    )
    addRecentChannel({
      name: ch.name,
      url: ch.url,
      group: ch.group,
      sourceId: entry.sourceId,
      logo: logo ?? ch.logo
    })
    setRecent(getRecentChannels())
    nav('/live-watch')
  }

  const openChannel = (item: MergedChannel): void => {
    if (item.entries.length > 1) setPick(item)
    else playChannel(item.entries[0], item.logo)
  }

  const toggleFav = async (entry: ChannelEntry): Promise<void> => {
    const { ch, sourceId } = entry
    const added = (await window.libretv.live.favoritesToggle({
      id: ch.id,
      name: ch.name,
      url: ch.url,
      group: ch.group,
      sourceId
    })) as boolean
    const favs = (await window.libretv.live.favoritesList()) as LiveFavorite[]
    setLiveFavorites(favs)
    toast(added ? '已收藏频道' : '已取消收藏')
  }

  const playFavorite = (fav: LiveFavorite): void => {
    const match = allChannels.find((e) => e.sourceId === fav.sourceId && e.ch.url === fav.url)
      ?? allChannels.find((e) => e.ch.url === fav.url)
    if (match) playChannel(match, match.ch.logo)
    else
      playChannel(
        {
          sourceId: fav.sourceId,
          sourceName: '收藏',
          ch: { id: fav.id, name: fav.name, url: fav.url, group: fav.group }
        },
        undefined
      )
  }

  const playRecent = (r: RecentChannel): void => {
    const match = allChannels.find((e) => e.sourceId === r.sourceId && e.ch.url === r.url)
      ?? allChannels.find((e) => e.ch.url === r.url)
    if (match) playChannel(match, match.ch.logo)
    else
      playChannel(
        { sourceId: r.sourceId, sourceName: '最近', ch: { id: r.url, name: r.name, url: r.url, group: r.group, logo: r.logo } },
        r.logo
      )
  }

  return (
    <div className="stream-page live-page flex h-full min-h-0 !p-0">
      {/* 桌面端分组栏 */}
      <aside className="hidden w-[196px] shrink-0 flex-col border-r border-border-subtle bg-canvas md:flex">
        <div className="flex items-center justify-between px-3.5 py-3.5">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-white">
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent/10 text-accent-soft ring-1 ring-accent/20">
              <Icon name="tv" size={13} />
            </span>
            频道分组
          </span>
          <IconButton
            icon="refresh"
            label="刷新订阅"
            size={14}
            onClick={() => void load(true)}
            disabled={refreshing}
            className={cx('h-7 w-7', refreshing && 'animate-spin')}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
          <button
            className={cx(
              'live-group-btn mb-1.5 flex min-h-10 w-full items-center justify-between rounded-md px-3 py-2 text-left text-[12.5px] transition',
              favOnly
                ? 'border border-amber-400/30 bg-amber-400/10 font-medium text-amber-200'
                : 'border border-transparent text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
            )}
            onClick={() => setFavOnly((v) => !v)}
          >
            <span className="flex items-center gap-2">
              <Icon name="star" size={13} className="text-amber-300" />
              收藏频道
            </span>
            <span className="rounded-full bg-white/[0.05] px-1.5 py-0.5 text-[10px] tabular-nums text-slate-400">
              {liveFavorites.length}
            </span>
          </button>
          {groupNames.map((g) => {
            const active = g.name === currentGroup && !favOnly
            return (
              <button
                key={g.name}
                className={cx(
                  'live-group-btn mb-0.5 flex min-h-10 w-full items-center justify-between rounded-md px-3 py-2 text-left text-[12.5px] transition',
                  active
                    ? 'border border-accent/35 bg-accent/[0.12] font-medium text-white'
                    : 'border border-transparent text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
                )}
                onClick={() => {
                  setCurrentGroup(g.name)
                  setFavOnly(false)
                }}
              >
                <span className="truncate">{g.name}</span>
                <span
                  className={cx(
                    'ml-2 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] tabular-nums',
                    active ? 'bg-accent/25 text-accent-soft' : 'text-slate-600'
                  )}
                >
                  {g.count}
                </span>
              </button>
            )
          })}
        </div>
        <button
          className="m-2.5 flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-border-subtle bg-surface py-2.5 text-[12px] font-medium text-slate-300 transition hover:border-accent/30 hover:bg-surface-raised hover:text-white"
          onClick={() => setAddOpen(true)}
        >
          <Icon name="plus" size={13} />
          手动添加频道
        </button>
      </aside>

      {/* 频道区域 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="shrink-0 border-b border-border-subtle px-4 py-3.5 sm:px-5">
          <div className="live-toolbar flex items-center gap-2">
            <div className="stream-control flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md border border-border-subtle bg-surface px-3.5 transition focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15">
              <Icon name="search" size={14} className="text-slate-500" />
              <input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索频道名称…"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-slate-200 placeholder:text-slate-600 focus:outline-none"
              />
              {keyword && <IconButton icon="close" label="清空" size={11} variant="ghost" onClick={() => setKeyword('')} />}
            </div>
            <IconButton icon="refresh" label="刷新订阅" variant="soft" onClick={() => void load(true)} disabled={refreshing} />
            <IconButton icon="plus" label="添加频道" variant="soft" onClick={() => setAddOpen(true)} />
          </div>

          {/* 移动端分组 chips */}
          <div className="no-scrollbar -mx-1 mt-2.5 flex gap-1.5 overflow-x-auto px-1 md:hidden">
            <button
              onClick={() => setFavOnly((v) => !v)}
              className={cx(
                'live-group-btn min-h-10 shrink-0 rounded-md px-3 py-1.5 text-[11.5px] transition',
                favOnly
                  ? 'border border-amber-400/35 bg-amber-400/15 font-medium text-amber-200'
                  : 'border border-white/[0.06] bg-white/[0.04] text-slate-400'
              )}
            >
              ★ 收藏 {liveFavorites.length}
            </button>
            {groupNames.map((g) => (
              <button
                key={g.name}
                onClick={() => {
                  setCurrentGroup(g.name)
                  setFavOnly(false)
                }}
                className={cx(
                  'live-group-btn min-h-10 shrink-0 rounded-md px-3 py-1.5 text-[11.5px] transition',
                  g.name === currentGroup && !favOnly
                    ? 'border border-accent/40 bg-accent/20 font-medium text-white'
                    : 'border border-white/[0.06] bg-white/[0.04] text-slate-400'
                )}
              >
                {g.name}
                <span className="ml-1 text-[9.5px] opacity-60">{g.count}</span>
              </button>
            ))}
          </div>

          <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
            <span className="flex items-center gap-1.5">
              <span className="live-dot h-1.5 w-1.5" />
              {currentGroup}
              {favOnly ? ' · 收藏' : ''} · {merged.length} 个频道
            </span>
            {sourcesWithErrors.length > 0 && (
              <span
                className="truncate text-red-400/80"
                title={sourcesWithErrors.map((g) => `${g.sourceName}: ${g.error}`).join('\n')}
              >
                {sourcesWithErrors.length} 个订阅加载失败
              </span>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          {loading ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2.5">
              {Array.from({ length: 18 }).map((_, i) => (
                <Skeleton key={i} className="h-[68px] rounded-2xl" />
              ))}
            </div>
          ) : merged.length === 0 ? (
            <EmptyState
              text={favOnly ? '还没有收藏频道' : '没有频道'}
              detail={
                favOnly
                  ? '在频道卡片上点击星标即可收藏。'
                  : allChannels.length === 0
                    ? '可在「源管理」导入 M3U 订阅，或手动添加一个频道。'
                    : '当前筛选条件下没有匹配的频道。'
              }
              icon="tv"
              action={
                allChannels.length === 0 ? (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => setAddOpen(true)}>
                      添加频道
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => nav('/sources')}>
                      导入订阅
                    </Button>
                  </div>
                ) : undefined
              }
            />
          ) : (
            <>
              {/* LIVE 焦点横幅 */}
              {!favOnly && !keyword && currentGroup === '全部' && merged.length > 0 && (
                <div className="stream-panel relative mb-4 overflow-hidden border-accent/25 p-4 shadow-elevation-1 sm:p-5">
                  <div className="hidden" />
                  <div className="relative flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <span className="inline-flex items-center gap-1.5 rounded-sm border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.16em] text-accent-soft">
                        <span className="live-dot" />
                        LIVE · 正在直播
                      </span>
                      <p className="mt-2 truncate text-title font-bold tracking-tight text-white sm:text-headline">
                        {merged[0].name}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-slate-400">
                        {merged[0].group} · {merged[0].entries.length} 个源可切 · 共 {merged.length} 个直播频道就绪
                      </p>
                    </div>
                    <Button
                      size="md"
                      icon={<Icon name="play" size={13} />}
                      onClick={() => openChannel(merged[0])}
                      className="shrink-0"
                    >
                      立即观看
                    </Button>
                  </div>
                </div>
              )}

              {/* 最近观看 / 收藏快捷入口 */}
              {!favOnly && !keyword && recent.length > 0 && currentGroup === '全部' && (
                <div className="mb-3.5">
                  <p className="mb-1.5 flex items-center gap-1.5 text-title font-medium text-slate-400">
                    <Icon name="clock" size={12} className="text-accent-soft" />
                    最近观看
                  </p>
                  <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
                    {recent.slice(0, 8).map((r) => (
                      <button
                        key={r.url}
                        onClick={() => playRecent(r)}
                        className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-md border border-border-subtle bg-surface py-1.5 pl-2 pr-3 text-[11.5px] text-slate-300 transition hover:border-accent/35 hover:text-white"
                      >
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent/15 text-accent-soft">
                          <Icon name="play" size={9} />
                        </span>
                        <span className="max-w-[120px] truncate">{r.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {!favOnly && liveFavorites.length > 0 && !keyword && (
                <div className="mb-4">
                  <p className="mb-1.5 flex items-center gap-1.5 text-title font-medium text-slate-400">
                    <Icon name="star" size={12} className="text-amber-400" />
                    收藏频道
                  </p>
                  <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
                    {liveFavorites.slice(0, 12).map((f) => (
                      <button
                        key={f.url}
                        onClick={() => playFavorite(f)}
                        className="min-h-10 shrink-0 rounded-md border border-border-subtle bg-surface px-3 py-1.5 text-[11.5px] text-slate-300 transition hover:border-accent/35 hover:text-white"
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="live-channel-grid grid mobile-grid grid-cols-[repeat(auto-fill,minmax(196px,1fr))] gap-2.5">
                {merged.map((item, index) => {
                  const first = item.entries[0]
                  const fav = isFav(first.ch.url)
                  return (
                    <div
                      key={item.key}
                      className="stream-panel group relative flex min-h-[72px] items-center gap-2.5 p-3 shadow-elevation-1 transition-all duration-panel ease-cinema hover:border-accent/35 hover:shadow-elevation-2"
                    >
                      <button
                        {...(index === 0 ? { 'data-tv-autofocus': 'true' } : {})}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        onClick={() => openChannel(item)}
                      >
                        <span className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-raised ring-1 ring-border-subtle">
                          {item.logo ? (
                            <img
                              src={item.logo}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-contain"
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                const img = e.target as HTMLImageElement
                                img.style.display = 'none'
                              }}
                            />
                          ) : (
                            <Icon name="tv" size={17} className="text-slate-500 transition group-hover:text-accent-soft" />
                          )}
                          <span className="live-dot absolute right-1 top-1 h-1.5 w-1.5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium text-slate-100 transition group-hover:text-accent-soft">
                            {item.name}
                          </span>
                          <span className="mt-0.5 flex items-center gap-1.5 truncate text-[10px] text-slate-500">
                            {item.group}
                            {item.entries.length > 1 && (
                              <span className="rounded-full border border-accent/25 bg-accent/10 px-1.5 py-0.5 text-[8.5px] font-medium text-accent-soft">
                                {item.entries.length} 源
                              </span>
                            )}
                          </span>
                        </span>
                      </button>
                      <button
                        aria-label={fav ? '取消收藏' : '收藏频道'}
                        onClick={() => void toggleFav(first)}
                        className={cx(
                          'flex h-10 w-10 shrink-0 items-center justify-center rounded-md transition',
                          fav
                            ? 'text-amber-400'
                            : 'text-slate-600 hover:bg-white/[0.06] hover:text-amber-300 sm:opacity-0 sm:group-hover:opacity-100'
                        )}
                      >
                        <Icon name={fav ? 'star-filled' : 'star'} size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 多源频道选择 */}
      <Sheet
        open={Boolean(pick)}
        onClose={() => setPick(null)}
        title={pick?.name}
        subtitle={pick ? `${pick.group} · ${pick.entries.length} 个可用来源` : undefined}
        side="bottom"
      >
        <div className="flex flex-col gap-2 pb-2">
          {pick?.entries.map((entry) => (
            <button
              key={`${entry.sourceId}-${entry.ch.id}`}
              onClick={() => {
                setPick(null)
                playChannel(entry, pick.logo)
              }}
              className="flex min-h-12 items-center justify-between rounded-md border border-border-subtle bg-surface px-4 py-3 text-left transition hover:border-accent/30 hover:bg-surface-raised"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/15 text-accent-soft">
                  <Icon name="layers" size={14} />
                </span>
                <span className="truncate text-[13px] font-medium text-slate-100">{entry.sourceName}</span>
              </span>
              <span className="ml-3 shrink-0 rounded-full bg-white/[0.05] px-2.5 py-0.5 text-[11px] text-slate-400">
                {entry.ch.group}
              </span>
            </button>
          ))}
        </div>
      </Sheet>

      <AddChannelSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={() => {
          setAddOpen(false)
          void load(true)
        }}
      />
    </div>
  )
}

function AddChannelSheet({
  open,
  onClose,
  onAdded
}: {
  open: boolean
  onClose: () => void
  onAdded: () => void
}): JSX.Element {
  const toast = useAppStore((s) => s.toastShow)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [group, setGroup] = useState('未分组')
  const [logo, setLogo] = useState('')
  const [saving, setSaving] = useState(false)

  const submit = async (): Promise<void> => {
    if (!name.trim() || !/^https?:\/\//i.test(url.trim())) {
      toast('请填写频道名称和有效的 http(s) 地址', 'error')
      return
    }
    setSaving(true)
    try {
      await window.libretv.live.channelAdd({
        name: name.trim(),
        url: url.trim(),
        group: group.trim() || '未分组',
        logo: logo.trim() || undefined
      })
      toast('频道已添加', 'success')
      setName('')
      setUrl('')
      setLogo('')
      onAdded()
    } catch (err) {
      toast(`添加失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setSaving(false)
    }
  }

  const inputClass =
    'min-h-10 w-full rounded-md bg-surface px-3.5 text-[13px] text-slate-200 ring-1 ring-border-subtle placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-accent/40'

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="手动添加频道"
      subtitle="支持 HLS / FLV / MP4 直播地址"
      side="bottom"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button size="sm" loading={saving} onClick={() => void submit()}>
            添加
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-[11.5px] text-slate-500">频道名称 *</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：CCTV-1" className={inputClass} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[11.5px] text-slate-500">播放地址 *</span>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/live.m3u8"
            className={inputClass}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-[11.5px] text-slate-500">分组</span>
            <input value={group} onChange={(e) => setGroup(e.target.value)} className={inputClass} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11.5px] text-slate-500">台标地址（可选）</span>
            <input value={logo} onChange={(e) => setLogo(e.target.value)} placeholder="https://…png" className={inputClass} />
          </label>
        </div>
      </div>
    </Sheet>
  )
}
