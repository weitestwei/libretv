import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type {
  AggregatedItem,
  BrowseResponse,
  HistoryItem,
  PlayLine,
  SearchResponse,
  SourceConfig,
  VodItem
} from '@shared/types'
import { normalizeTitle, parsePlaySources } from '@shared/vod'
import { playbackSearchParams, recoverPlayback } from '@shared/playbackRecovery'
import Poster from '../components/Poster'
import PosterCard from '../components/ui/PosterCard'
import Button from '../components/ui/Button'
import IconButton from '../components/ui/IconButton'
import Icon from '../components/ui/Icon'
import Sheet from '../components/ui/Sheet'
import ProgressBar from '../components/ui/ProgressBar'
import SectionHeader from '../components/ui/SectionHeader'
import EmptyState from '../components/EmptyState'
import { Skeleton } from '../components/ui/Skeleton'
import { useAppStore } from '../state/app'
import { cx, formatTime } from '../lib/utils'
import { isAndroid } from '../mobile/platform'
import { useTvLayout } from '../lib/tvMode'

export default function DetailPage(): JSX.Element {
  const { sourceId = '', vodId = '' } = useParams()
  const nav = useNavigate()
  const tvLayout = useTvLayout()
  const toast = useAppStore((s) => s.toastShow)
  const favorites = useAppStore((s) => s.favorites)
  const loadFavorites = useAppStore((s) => s.loadFavorites)
  const toggleFavorite = useAppStore((s) => s.toggleFavorite)
  const rememberProgress = useAppStore((s) => s.settings?.rememberProgress ?? true)

  const [vod, setVod] = useState<VodItem | null>(null)
  const [source, setSource] = useState<SourceConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [lineIndex, setLineIndex] = useState(0)
  const [reverse, setReverse] = useState(false)
  const [epFilter, setEpFilter] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [resume, setResume] = useState<HistoryItem | null>(null)

  const [sourceSheet, setSourceSheet] = useState(false)
  const [altSources, setAltSources] = useState<AggregatedItem['sources']>([])
  const [altLoading, setAltLoading] = useState(false)
  const [altTried, setAltTried] = useState(false)

  const [related, setRelated] = useState<AggregatedItem[]>([])
  const [relatedLoading, setRelatedLoading] = useState(false)
  const [cachingEpisode, setCachingEpisode] = useState(false)
  const [cacheStatusText, setCacheStatusText] = useState('')

  useEffect(() => {
    void loadFavorites()
  }, [loadFavorites])

  const favKey = `${sourceId}:${vodId}`

  useEffect(() => {
    let disposed = false
    setLoading(true)
    setError('')
    setVod(null)
    setResume(null)
    setLineIndex(0)
    setEpFilter('')
    setSourceSheet(false)
    setAltSources([])
    setAltTried(false)
    setRelated([])

    const load = async (): Promise<void> => {
      try {
        const [detail, sources, record] = await Promise.all([
          window.libretv.vod.detail({ sourceId, vodId }) as Promise<VodItem>,
          window.libretv.sources.list() as Promise<SourceConfig[]>,
          window.libretv.history.get(favKey) as Promise<HistoryItem | null>
        ])
        if (disposed) return
        const currentSource = sources.find((s) => s.id === sourceId) ?? null
        if (!detail) throw new Error('影片详情不存在，请刷新或切换来源。')
        setVod(detail)
        setSource(currentSource)
        if (record && record.position > 5) {
          setResume(record)
          const recovered = recoverPlayback(parsePlaySources(detail, currentSource?.api ?? ''), record, rememberProgress)
          if (recovered.ok) setLineIndex(recovered.lineIndex)
        }
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!disposed) setLoading(false)
      }
    }
    void load()
    return () => {
      disposed = true
    }
  }, [sourceId, vodId, favKey])

  const lines: PlayLine[] = useMemo(() => {
    if (!vod) return []
    return parsePlaySources(vod, source?.api ?? '')
  }, [vod, source])

  const isFav = favorites.some((f) => f.key === favKey)

  const currentLine = lines[lineIndex] ?? lines[0]
  const recoveredResume = useMemo(() => resume ? recoverPlayback(lines, resume, rememberProgress) : null,
    [lines, resume, rememberProgress])
  const realEpisodes = currentLine?.episodes ?? []

  const episodes = useMemo(() => {
    const indexed = realEpisodes.map((ep, realIndex) => ({ ep, realIndex }))
    const filtered = epFilter.trim()
      ? indexed.filter(({ ep }) => ep.name.toLowerCase().includes(epFilter.trim().toLowerCase()))
      : indexed
    return reverse ? [...filtered].reverse() : filtered
  }, [realEpisodes, reverse, epFilter])

  // 相关推荐：按影片类型映射到分类浏览
  useEffect(() => {
    if (!vod) return
    let disposed = false
    setRelatedLoading(true)
    const category = inferCategory(String(vod.type_name ?? ''))
    const key = normalizeTitle(String(vod.vod_name ?? ''))
    window.libretv.vod
      .browse({ category, page: 1, sort: 'hot' })
      .then((res) => {
        if (disposed) return
        const browse = res as BrowseResponse
        setRelated(browse.items.filter((item) => item.key !== key).slice(0, 14))
      })
      .catch(() => {
        if (!disposed) setRelated([])
      })
      .finally(() => {
        if (!disposed) setRelatedLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [vod])

  const play = useCallback(
    (realIndex: number, line = lineIndex, startAt = 0): void => {
      const selectedLine = lines[line]
      const selectedEpisode = selectedLine?.episodes[realIndex]
      if (!selectedEpisode) {
        toast('该剧集已不可用，请刷新详情或切换来源。', 'error')
        return
      }
      const params = playbackSearchParams({
        lineIndex: line, episodeIndex: realIndex, lineName: selectedLine.name,
        episodeName: selectedEpisode.name, position: startAt
      }, rememberProgress)
      nav(`/watch/${sourceId}/${vodId}?${params.toString()}`)
    },
    [lineIndex, lines, nav, sourceId, vodId, toast, rememberProgress]
  )

  const playResume = useCallback((): void => {
    if (!resume || !vod) return
    // Carry the original identity to PlayerPage, which revalidates it against fresh details.
    // Do not relabel old progress with a fallback episode from a cached detail page.
    nav(`/watch/${sourceId}/${vodId}?${playbackSearchParams(resume, rememberProgress)}`)
  }, [resume, vod, nav, sourceId, vodId, rememberProgress])

  const cacheCurrentEpisode = useCallback(async (): Promise<void> => {
    const episode = realEpisodes[0]
    if (!episode || !source) {
      toast('该剧集没有可用的播放地址', 'error')
      return
    }
    if (isAndroid) {
      toast('安卓端请在播放器内使用缓存', 'info')
      return
    }
    setCachingEpisode(true)
    setCacheStatusText('')
    try {
      const resolved = await window.libretv.vod.resolvePlay({
        url: episode.url,
        sourceId,
        ...(source.headers?.referer ? { referer: source.headers.referer } : {}),
        ...(source.headers?.userAgent ? { userAgent: source.headers.userAgent } : {})
      })
      const proxyUrl = typeof resolved === 'string' ? resolved : (resolved as { url?: string })?.url
      if (!proxyUrl) throw new Error('播放地址解析失败')
      const sessionId = await window.libretv.vod.cacheStart({ url: proxyUrl, position: 0 })
      if (!sessionId) throw new Error('持续缓存未开启或当前源不可缓存')
      const status = await window.libretv.vod.cacheUpdate({ sessionId, position: 0 })
      const text = status?.state === 'complete'
        ? '当前集已缓存完整'
        : status?.state === 'limited'
          ? '已达缓存额度上限'
          : status?.state === 'error'
            ? (status.error ?? '缓存失败，可稍后重试')
            : '已加入后台缓存，进度见下载与缓存页'
      setCacheStatusText(text)
      toast(text, status?.state === 'error' ? 'error' : 'success')
    } catch (err) {
      const text = `加入缓存失败：${err instanceof Error ? err.message : String(err)}`
      setCacheStatusText(text)
      toast(text, 'error')
    } finally {
      setCachingEpisode(false)
    }
  }, [isAndroid, realEpisodes, source, sourceId, toast])

  const toggleFav = async (): Promise<void> => {
    if (!vod) return
    const added = await toggleFavorite({
      key: favKey,
      title: String(vod.vod_name),
      pic: vod.vod_pic ? String(vod.vod_pic) : undefined,
      sourceId,
      sourceName: source?.name ?? '',
      vodId
    })
    toast(added ? '已加入收藏' : '已取消收藏')
  }

  const openSourceSwitch = async (): Promise<void> => {
    setSourceSheet(true)
    if (altTried || !vod) return
    setAltLoading(true)
    try {
      const res = (await window.libretv.vod.searchPage({
        keyword: String(vod.vod_name),
        page: 1
      })) as SearchResponse
      const key = normalizeTitle(String(vod.vod_name))
      const match =
        res.items.find((item) => item.key === key) ??
        res.items.find((item) => item.key.includes(key) || key.includes(item.key))
      setAltSources(match?.sources ?? [])
    } catch (err) {
      toast(`查找其他来源失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setAltTried(true)
      setAltLoading(false)
    }
  }

  const switchSource = (item: AggregatedItem['sources'][number]): void => {
    if (item.sourceId === sourceId) {
      setSourceSheet(false)
      return
    }
    setSourceSheet(false)
    nav(`/detail/${item.sourceId}/${item.vod.vod_id}`)
  }

  // 相关推荐 PosterCard 回调稳定化（与 HomePage clickForItem 同模式）：按 sourceId+vodId
  // 组合键缓存闭包，点击时经 ref 取该键对应的最新 item 再跳转——导航目标不变，
  // aggregate key 变化也不会打开旧对象；related 变化时清理已离场的缓存键防累积。
  const relatedClickCache = useRef(new Map<string, () => void>())
  const relatedByKeyRef = useRef(new Map<string, AggregatedItem>())
  const openRelatedRef = useRef<(item: AggregatedItem) => void>(() => undefined)
  openRelatedRef.current = (item) => {
    const first = item.sources[0]
    if (first) nav(`/detail/${first.sourceId}/${first.vod.vod_id}`)
  }
  const clickForRelated = (item: AggregatedItem): (() => void) => {
    const first = item.sources[0]
    const cacheKey = first ? `${first.sourceId}:${first.vod.vod_id}` : item.key
    const cache = relatedClickCache.current
    let fn = cache.get(cacheKey)
    if (!fn) {
      fn = () => {
        const current = relatedByKeyRef.current.get(cacheKey)
        if (current) openRelatedRef.current(current)
      }
      cache.set(cacheKey, fn)
    }
    return fn
  }
  useEffect(() => {
    const byKey = new Map<string, AggregatedItem>()
    for (const it of related) {
      const first = it.sources[0]
      byKey.set(first ? `${first.sourceId}:${first.vod.vod_id}` : it.key, it)
    }
    relatedByKeyRef.current = byKey
    for (const key of relatedClickCache.current.keys()) {
      if (!byKey.has(key)) relatedClickCache.current.delete(key)
    }
  }, [related])

  if (loading) {
    return (
      <div className="stream-page">
        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-4 sm:grid-cols-[176px_minmax(0,1fr)] sm:gap-6">
          <Skeleton className="aspect-[2/3] w-full rounded-md" />
          <div className="min-w-0 space-y-3">
            <Skeleton className="h-8 w-2/3 rounded-md" />
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-10 w-44 rounded-md" />
          </div>
        </div>
        <div className="mt-8 grid grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-2">
          {Array.from({ length: 14 }).map((_, i) => (
            <Skeleton key={i} className="h-14 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }
  if (error) return <EmptyState text="详情获取失败" detail={error} onRetry={() => nav(0)} icon="wifi" />
  if (!vod) return <EmptyState text="影片不存在" />

  const content = stripHtml(String(vod.vod_content ?? ''))
  const resumeEp = recoveredResume?.ok
    ? lines[recoveredResume.lineIndex]?.episodes[recoveredResume.episodeIndex]
    : null
  const resumePosition = recoveredResume?.ok ? recoveredResume.position : 0
  const resumePercent = resume && resume.duration > 0 ? Math.min(100, (resumePosition / resume.duration) * 100) : 0

  return (
    <div className="stream-page relative">
      {vod.vod_pic && (
        <div className="detail-backdrop" aria-hidden="true">
          <img src={String(vod.vod_pic)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
        </div>
      )}
      <div className="relative mb-5 flex items-center gap-1.5">
        <IconButton icon="arrow-left" label="返回" variant="plain" onClick={() => nav(-1)} />
        <div className="flex-1" />
        <Button
          variant="secondary"
          size="sm"
          icon={<Icon name="layers" size={14} />}
          onClick={() => void openSourceSwitch()}
        >
          切换来源
        </Button>
      </div>

      <div className="relative">
        <div className="detail-overview grid grid-cols-[112px_minmax(0,1fr)] items-start gap-4 sm:grid-cols-[minmax(176px,220px)_minmax(0,1fr)] sm:gap-7">
          <Poster
            src={vod.vod_pic ? String(vod.vod_pic) : undefined}
            alt={String(vod.vod_name ?? '')}
            className="aspect-[2/3] w-full rounded-md shadow-[0_24px_55px_rgba(0,0,0,0.55)] ring-1 ring-white/15"
          />
          <div className="detail-info min-w-0">
            <p className="stream-kicker mb-1">影片详情</p>
            <h1 className="max-w-4xl text-headline text-white sm:text-display">
              {vod.vod_name}
            </h1>
            <div className="detail-meta mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              {vod.vod_year && <Tag>{vod.vod_year}</Tag>}
              {vod.type_name && <Tag color="accent">{vod.type_name}</Tag>}
              {vod.vod_area && <Tag>{vod.vod_area}</Tag>}
              {vod.vod_lang && <Tag>{vod.vod_lang}</Tag>}
              {vod.vod_remarks && <Tag color="amber">{vod.vod_remarks}</Tag>}
              <span className="flex items-center gap-1 text-slate-400">
                <Icon name="database" size={11} />
                {source?.name ?? '未知源'}
              </span>
            </div>

            <div className="mt-3 space-y-0.5 text-[12.5px] leading-relaxed text-slate-400">
              {vod.vod_director && (
                <p>
                  导演：
                  {splitPeople(String(vod.vod_director)).map((name, index) => (
                    <span key={`${name}-${index}`}>
                      {index > 0 && <span className="text-slate-600"> / </span>}
                      <button
                        type="button"
                        className="text-slate-200 underline decoration-slate-600 underline-offset-2 transition hover:text-accent-soft hover:decoration-accent"
                        onClick={() => nav(`/search?q=${encodeURIComponent(name)}`)}
                      >
                        {name}
                      </button>
                    </span>
                  ))}
                </p>
              )}
              {vod.vod_actor && (
                <p>
                  主演：
                  {splitPeople(String(vod.vod_actor)).slice(0, 8).map((name, index) => (
                    <span key={`${name}-${index}`}>
                      {index > 0 && <span className="text-slate-600"> / </span>}
                      <button
                        type="button"
                        className="text-slate-200 underline decoration-slate-600 underline-offset-2 transition hover:text-accent-soft hover:decoration-accent"
                        onClick={() => nav(`/search?q=${encodeURIComponent(name)}`)}
                      >
                        {name}
                      </button>
                    </span>
                  ))}
                </p>
              )}
            </div>

            {content && (
              <div className="mt-3">
                <p
                  className={cx(
                    'text-body text-slate-400',
                    !expanded && 'line-clamp-3'
                  )}
                >
                  {content}
                </p>
                {content.length > 90 && (
                  <button
                    className="mt-1 text-[11.5px] font-medium text-accent-soft transition hover:text-white"
                    onClick={() => setExpanded((v) => !v)}
                  >
                    {expanded ? '收起' : '展开全部'}
                  </button>
                )}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {resume && resumeEp ? (
                <>
                  <Button
                    size="lg"
                    icon={<Icon name="play" size={15} />}
                    onClick={playResume}
                    className="min-w-[156px]"
                    data-tv-autofocus="true"
                  >
                    <span className="flex flex-col items-start leading-tight">
                      <span>继续观看</span>
                      <span className="text-[10.5px] font-normal text-white/75">
                        {resumeEp.name} · {formatTime(resumePosition)}
                      </span>
                    </span>
                  </Button>
                  <Button
                    size="lg"
                    variant="secondary"
                    icon={<Icon name="refresh" size={14} />}
                    onClick={() => {
                      if (realEpisodes[0]) play(0, lineIndex, 0)
                      else toast('该影片没有可用的播放地址', 'error')
                    }}
                  >
                    从头播放
                  </Button>
                </>
              ) : (
                <Button
                  size="lg"
                  icon={<Icon name="play" size={15} />}
                  data-tv-autofocus="true"
                  onClick={() => {
                    if (realEpisodes[0]) play(0, lineIndex, 0)
                    else toast('该影片没有可用的播放地址', 'error')
                  }}
                >
                  立即播放
                </Button>
              )}
              <Button
                  size="md"
                  variant={isFav ? 'soft' : 'secondary'}
                icon={<Icon name={isFav ? 'star-filled' : 'star'} size={15} />}
                onClick={() => void toggleFav()}
              >
                {isFav ? '已收藏' : '收藏'}
              </Button>
              {!isAndroid && (
                <Button
                  size="md"
                  variant="secondary"
                  icon={<Icon name="download" size={15} />}
                  loading={cachingEpisode}
                  disabled={realEpisodes.length === 0}
                  onClick={() => void cacheCurrentEpisode()}
                >
                  加入缓存
                </Button>
              )}
            </div>

            {cacheStatusText && (
              <p className="mt-3 text-xs text-slate-400" role="status">
                {cacheStatusText}{' '}
                <button type="button" className="text-accent-soft hover:text-white" onClick={() => nav('/downloads')}>
                  查看下载与缓存
                </button>
              </p>
            )}

            {recoveredResume?.ok && recoveredResume.notice && (
              <p className="mt-3 text-xs text-amber-300" role="status">{recoveredResume.notice}</p>
            )}
            {resume && resumePosition > 0 && resume.duration > 0 && (
              <div className="mt-3.5 max-w-md">
                <div className="mb-1.5 flex items-center justify-between text-[10.5px] text-slate-400">
                  <span>
                    上次看到 {formatTime(resumePosition)} / {formatTime(resume.duration)}
                  </span>
                  <span className="font-mono text-accent-soft">{Math.round(resumePercent)}%</span>
                </div>
                <ProgressBar value={resumePercent} height={4} />
              </div>
            )}
          </div>
        </div>

        {/* 线路 + 剧集 */}
        {lines.length > 0 ? (
          <div className="mt-8">
            <div className="stream-shelf">
              <div className="stream-shelf-heading flex-wrap">
                <div className="min-w-0">
                  <h2 className="stream-shelf-title flex items-center gap-2">
                    <Icon name="layers" size={16} className="text-accent-soft" />
                    播放线路
                  </h2>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Icon name="layers" size={13} />}
                  onClick={() => void openSourceSwitch()}
                >
                  查找其他源
                </Button>
              </div>

              <div className="detail-lines grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {lines.map((line, i) => {
                  const active = i === lineIndex
                  return (
                    <button
                      key={`${line.name}-${i}`}
                      onClick={() => {
                        setLineIndex(i)
                        setEpFilter('')
                      }}
                      className={cx(
                        'group relative min-h-10 overflow-hidden border-b px-2 py-2 text-left shadow-elevation-1 transition-all duration-panel ease-cinema hover:shadow-elevation-2',
                        active
                          ? 'border-accent bg-accent/[0.08]'
                          : 'border-white/[0.1] hover:border-white/[0.25] hover:bg-white/[0.025]'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cx(
                            'truncate text-[12px] font-medium',
                            active ? 'text-white' : 'text-slate-200'
                          )}
                        >
                          {line.name}
                        </span>
                        <span
                          className={cx(
                            'shrink-0 px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
                            active ? 'text-accent-soft' : 'text-slate-400'
                          )}
                        >
                          {line.episodes.length} 集
                        </span>
                      </div>
                      <p className={cx('mt-0.5 truncate text-[10px]', active ? 'text-accent-soft' : 'text-slate-500')}>
                        {active ? '当前线路' : '切换线路'}
                      </p>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="detail-episode-toolbar mt-4 flex flex-wrap items-center gap-2 border-y border-white/[0.08] py-2.5">
              <div className="flex h-9 min-w-[160px] flex-1 items-center gap-2 border border-white/[0.12] bg-[#141516] px-3 transition focus-within:border-accent/55 focus-within:ring-2 focus-within:ring-accent/15 sm:max-w-[260px]">
                <Icon name="search" size={13} className="text-slate-500" />
                <input
                  value={epFilter}
                  onChange={(e) => setEpFilter(e.target.value)}
                  placeholder="搜索剧集"
                  className="min-w-0 flex-1 bg-transparent text-[12px] text-slate-200 placeholder:text-slate-600 focus:outline-none"
                />
                {epFilter && (
                  <IconButton icon="close" label="清空" size={11} variant="ghost" className="h-6 w-6" onClick={() => setEpFilter('')} />
                )}
              </div>
              <span className="px-2 py-1 text-[11px] tabular-nums text-slate-300">
                共 {realEpisodes.length} 集
              </span>
              <div className="flex-1" />
              <button
                onClick={() => setReverse((r) => !r)}
                className="stream-control flex h-9 items-center gap-1.5 border border-white/[0.12] bg-white/[0.035] px-3 text-[11.5px] text-slate-200 transition hover:border-accent/40 hover:bg-white/[0.07] hover:text-white"
              >
                <Icon name={reverse ? 'arrow-up' : 'arrow-down'} size={12} />
                {reverse ? '正序' : '倒序'}
              </button>
            </div>

            <div className="detail-episodes mt-3 grid grid-cols-3 gap-px border border-white/[0.1] bg-white/[0.1] sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
              {episodes.map(({ ep, realIndex }) => {
                const isCurrent =
                  Boolean(resume) &&
                  (resume?.lineIndex ?? 0) === lineIndex &&
                  resume?.episodeIndex === realIndex
                return (
                  <button
                    key={`${ep.name}-${realIndex}`}
                    onClick={() => play(realIndex)}
                    title={ep.url}
                    className={cx(
                      'group flex min-h-10 min-w-0 items-center gap-1.5 bg-[#141516] px-2 py-2 text-left transition sm:px-2.5',
                      isCurrent
                        ? 'bg-accent/[0.16] text-accent-soft ring-1 ring-inset ring-accent/50'
                        : 'text-slate-200 hover:bg-[#202122] hover:text-white'
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium leading-tight sm:text-xs">{ep.name}</span>
                    {isCurrent && resume && (
                      <span className="shrink-0 font-mono text-[9px] text-accent-soft">{formatTime(resumePosition)}</span>
                    )}
                  </button>
                )
              })}
            </div>
            {episodes.length === 0 && (
              <p className="py-6 text-center text-xs text-slate-500">没有匹配的剧集</p>
            )}
          </div>
        ) : (
          <div className="stream-panel mt-8 border-l-2 border-l-accent/60 p-4 text-sm text-slate-300">
            该来源没有返回播放地址。可以点上方「切换来源」试试其他源，或到「源管理」启用更多源。
          </div>
        )}

        {/* 相关推荐 */}
        {(relatedLoading || related.length > 0) && (
          <section className="mt-9">
            <SectionHeader title="相关推荐" icon="sparkles" subtitle="同类型热门" />
            {relatedLoading ? (
              <div className="flex gap-3">
                {Array.from({ length: 7 }).map((_, i) => (
                  <div key={i} className="w-[118px] shrink-0">
                    <Skeleton className="aspect-[2/3] w-full rounded-[18px]" />
                    <Skeleton className="mt-2 h-3 w-4/5" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="h-scroll fade-mask">
                {related.map((item) => (
                  <div key={item.key} className="poster-rail-item w-[118px] shrink-0 sm:w-[132px]">
                    <PosterCard
                      title={item.name}
                      pic={item.pic}
                      meta={[item.year, item.typeName].filter(Boolean).join(' · ')}
                      remarks={item.remarks}
                      badge={item.sources.length > 1 ? `${item.sources.length} 源` : undefined}
                      onClick={clickForRelated(item)}
                    />
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {isAndroid && !tvLayout && (
          <div
            className="sticky bottom-0 z-30 -mx-[var(--page-gutter)] mt-6 border-t border-white/[0.1] bg-[#0c0d0e] px-[var(--page-gutter)] pt-3"
            style={{ paddingBottom: 'calc(var(--safe-bottom, env(safe-area-inset-bottom)) + 12px)' }}
          >
            <div className="flex items-center gap-2">
              <Button
                size="lg"
                className="flex-1"
                icon={<Icon name="play" size={15} />}
                data-tv-autofocus="true"
                onClick={() => {
                  if (resume && resumeEp) playResume()
                  else if (realEpisodes[0]) play(0)
                  else toast('该影片没有可用的播放地址', 'error')
                }}
              >
                {resume && resumeEp
                  ? `继续观看 ${resumeEp.name} · ${formatTime(resumePosition)}`
                  : '立即播放'}
              </Button>
              <IconButton
                icon={isFav ? 'star-filled' : 'star'}
                label={isFav ? '取消收藏' : '收藏'}
                variant="soft"
                className={`h-11 w-11 ${isFav ? 'text-amber-400 ring-amber-400/30' : ''}`}
                onClick={() => void toggleFav()}
              />
            </div>
          </div>
        )}
      </div>

      <Sheet
        open={sourceSheet}
        onClose={() => setSourceSheet(false)}
        title="切换播放来源"
        subtitle={String(vod.vod_name ?? '')}
        side="bottom"
      >
        <div className="flex flex-col pb-2">
          <button
            onClick={() => setSourceSheet(false)}
            className="flex min-h-12 items-center justify-between border-b border-accent/50 bg-accent/[0.08] px-2 py-2 text-left"
          >
            <span className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center text-accent-soft">
                <Icon name="check" size={14} />
              </span>
              <span className="text-[13px] font-medium text-white">{source?.name ?? '当前来源'}</span>
            </span>
            <span className="px-2 py-0.5 text-[10.5px] font-medium text-accent-soft">当前</span>
          </button>

          {altLoading &&
            Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-14 w-full rounded-xl" />)}

          {!altLoading &&
            altSources
              .filter((s) => s.sourceId !== sourceId)
              .map((s) => (
                <button
                  key={s.sourceId}
                  onClick={() => switchSource(s)}
                  className="flex min-h-12 items-center justify-between border-b border-white/[0.08] px-2 py-2 text-left transition hover:bg-white/[0.04] last:border-0"
                >
                  <span className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 items-center justify-center text-slate-400">
                      <Icon name="layers" size={14} />
                    </span>
                    <span className="text-[13px] text-slate-200">{s.sourceName}</span>
                  </span>
                  <span className="text-[11px] text-slate-500">{String(s.vod.vod_remarks ?? '高清')}</span>
                </button>
              ))}

          {!altLoading && altTried && altSources.filter((s) => s.sourceId !== sourceId).length === 0 && (
            <p className="py-6 text-center text-xs text-slate-500">
              其他启用的源里没有找到同名影片，可以到「源管理」添加更多源。
            </p>
          )}
        </div>
      </Sheet>
    </div>
  )
}

function Tag({ children, color }: { children: React.ReactNode; color?: 'accent' | 'amber' }): JSX.Element {
  const styles =
    color === 'accent'
      ? 'font-medium text-accent-soft'
      : color === 'amber'
        ? 'text-amber-300'
        : 'text-slate-300'
  return <span className={`px-1 text-[11px] ${styles}`}>{children}</span>
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim()
}

function inferCategory(typeName: string): 'movie' | 'tv' | 'variety' | 'anime' | 'doc' {
  if (/动漫|动画|番剧/.test(typeName)) return 'anime'
  if (/综艺|真人秀|脱口秀/.test(typeName)) return 'variety'
  if (/纪录|记录|纪实/.test(typeName)) return 'doc'
  if (/剧|电视|连续/.test(typeName)) return 'tv'
  return 'movie'
}

/** 苹果 CMS 里演职人员多为一整串，用 / 、 , 、，分隔；逐个拆出来做跳转搜索 */
function splitPeople(value: string): string[] {
  return value
    .split(/[/,，、]/)
    .map((name) => name.trim())
    .filter(Boolean)
}
