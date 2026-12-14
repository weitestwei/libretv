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
import { recoverDetailResume } from '../lib/detailSelection'
import { useArtworkShape } from '../lib/artwork'

export default function DetailPage(): JSX.Element {
  const { sourceId = '', vodId = '' } = useParams()
  const nav = useNavigate()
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
  const [altError, setAltError] = useState('')

  const [related, setRelated] = useState<AggregatedItem[]>([])
  const [relatedLoading, setRelatedLoading] = useState(false)
  const [cachingEpisode, setCachingEpisode] = useState(false)
  const [cacheStatusText, setCacheStatusText] = useState('')
  const artworkSrc = vod?.vod_pic ? String(vod.vod_pic) : ''
  const {
    shape: artworkShape,
    ready: artworkReady,
    failed: artworkFailed,
    onLoad: onArtworkLoad,
    onError: onArtworkError
  } = useArtworkShape(artworkSrc)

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
    setExpanded(false)
    setSourceSheet(false)
    setAltSources([])
    setAltTried(false)
    setAltError('')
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
        if (rememberProgress && record && record.position > 5) {
          setResume(record)
          const recovered = recoverPlayback(parsePlaySources(detail, currentSource?.api ?? ''), record, true)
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
  }, [sourceId, vodId, favKey, rememberProgress])

  const lines: PlayLine[] = useMemo(() => {
    if (!vod) return []
    return parsePlaySources(vod, source?.api ?? '')
  }, [vod, source])

  const isFav = favorites.some((f) => f.key === favKey)

  const currentLine = lines[lineIndex] ?? lines[0]
  const resumeTarget = useMemo(
    () => recoverDetailResume(lines, resume, lineIndex, rememberProgress),
    [lines, resume, lineIndex, rememberProgress]
  )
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
    if (!resumeTarget) return
    play(resumeTarget.episodeIndex, resumeTarget.lineIndex, resumeTarget.position)
  }, [resumeTarget, play])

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

  const loadAlternateSources = useCallback(async (): Promise<void> => {
    if (!vod || altLoading) return
    setAltLoading(true)
    setAltError('')
    try {
      const res = (await window.libretv.vod.searchPage({
        keyword: String(vod.vod_name),
        page: 1
      })) as SearchResponse
      const key = normalizeTitle(String(vod.vod_name))
      const match = key
        ? res.items.find((item) => item.key === key) ??
          res.items.find((item) => Boolean(item.key) && (item.key.includes(key) || key.includes(item.key)))
        : undefined
      setAltSources(match?.sources ?? [])
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setAltError(message)
      toast(`查找其他来源失败：${message}`, 'error')
    } finally {
      setAltTried(true)
      setAltLoading(false)
    }
  }, [altLoading, toast, vod])

  const openSourceSwitch = (): void => {
    setSourceSheet(true)
    if (!altTried && !altLoading) void loadAlternateSources()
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
  const resumePosition = resumeTarget?.position ?? 0
  const canShowResumeProgress = Boolean(resumeTarget?.hasSavedProgress && resume && resume.duration > 0)
  const resumePercent = canShowResumeProgress && resume
    ? Math.min(100, (resumePosition / resume.duration) * 100)
    : 0
  const peopleSummary = [
    ...splitPeople(String(vod.vod_director ?? '')),
    ...splitPeople(String(vod.vod_actor ?? ''))
  ]
  const hasPeopleOrContent = peopleSummary.length > 0 || Boolean(content)

  return (
    <div className="stream-page relative">
      <div className="relative mb-5 flex items-center gap-1.5">
        <IconButton icon="arrow-left" label="返回" variant="plain" className="h-11 w-11" onClick={() => nav(-1)} />
        <div className="flex-1" />
        <Button
          variant="secondary"
          size="sm"
          className="min-h-11"
          icon={<Icon name="layers" size={14} />}
          onClick={openSourceSwitch}
        >
          切换来源
        </Button>
      </div>

      <div className="relative">
        <section className={cx('detail-hero', artworkShape === 'portrait' && 'detail-hero-portrait')}>
          {artworkSrc && (
            <div className="detail-backdrop" aria-hidden="true">
              <img
                key={artworkSrc}
                src={artworkSrc}
                alt=""
                loading="eager"
                decoding="async"
                referrerPolicy="no-referrer"
                style={{ opacity: artworkReady && !artworkFailed ? undefined : 0 }}
                onLoad={onArtworkLoad}
                onError={onArtworkError}
              />
            </div>
          )}
          <div className="detail-overview">
            <div className="detail-info min-w-0">
              <div className="hero-heading min-w-0">
                <p className="stream-kicker mb-1">
                  影片详情{source?.name && <span className="text-slate-300/80"> · {source.name}</span>}
                </p>
                <h1 className="max-w-4xl text-headline text-white sm:text-display">
                  {vod.vod_name}
                </h1>
                <div className="detail-meta mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                  {vod.vod_year && <Tag>{vod.vod_year}</Tag>}
                  {vod.type_name && <Tag color="accent">{vod.type_name}</Tag>}
                  {vod.vod_remarks && <Tag color="amber">{vod.vod_remarks}</Tag>}
                </div>
              </div>

              <div className="hero-actions mt-4 flex flex-wrap items-center gap-2">
                <Button
                  size="lg"
                  icon={<Icon name="play" size={15} />}
                  onClick={resumeTarget ? playResume : () => play(0, lineIndex, 0)}
                  disabled={realEpisodes.length === 0}
                  className="min-h-11 min-w-[min(10rem,100%)] max-w-full"
                  data-tv-autofocus="true"
                >
                  <span className="flex min-w-0 flex-col items-start leading-tight">
                    <span>{resumeTarget ? '继续观看' : realEpisodes.length > 0 ? '立即播放' : '暂无可播放剧集'}</span>
                    {resumeTarget && (
                      <span className="detail-resume-subtitle max-w-full truncate text-[10.5px] font-normal text-white/75">
                        {resumeTarget.episodeName}{resumeTarget.hasSavedProgress ? ` · ${formatTime(resumePosition)}` : ' · 从本线路开头播放'}
                      </span>
                    )}
                  </span>
                </Button>
                <Button
                  size="lg"
                  variant={isFav ? 'soft' : 'secondary'}
                  icon={<Icon name={isFav ? 'star-filled' : 'star'} size={15} />}
                  onClick={() => void toggleFav()}
                  className="min-h-11"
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
                    className="min-h-11"
                  >
                    加入缓存
                  </Button>
                )}
              </div>

              {cacheStatusText && (
                <p className="mt-3 break-words text-xs text-slate-300" role="status">
                  {cacheStatusText}{' '}
                  <button type="button" className="inline-flex min-h-11 items-center text-accent-soft hover:text-white" onClick={() => nav('/downloads')}>
                    查看下载与缓存
                  </button>
                </p>
              )}

              {resumeTarget?.notice && rememberProgress && (
                <p className="mt-3 text-xs text-amber-300" role="status">{resumeTarget.notice}</p>
              )}
              {rememberProgress && resume && !resumeTarget && realEpisodes.length > 0 && (
                <p className="mt-3 text-xs text-amber-200/90" role="status">
                  当前线路无法唯一匹配上次观看的集名，已隐藏续看进度；请从选集手动播放。
                </p>
              )}
              {canShowResumeProgress && resume && (
                <div className="mt-3.5 max-w-md">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-300">
                    <span>上次看到 {formatTime(resumePosition)} / {formatTime(resume.duration)}</span>
                    <span className="font-mono text-accent-soft">{Math.round(resumePercent)}%</span>
                  </div>
                  <ProgressBar value={resumePercent} height={4} />
                </div>
              )}
            </div>
            {artworkShape === 'portrait' && (
              <div className="detail-hero-art" aria-hidden="true">
                <img
                  src={artworkSrc}
                  alt=""
                  loading="eager"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  style={{ opacity: artworkReady && !artworkFailed ? undefined : 0 }}
                />
              </div>
            )}
          </div>
        </section>

        {/* 线路 + 剧集 */}
        {lines.length > 0 ? (
          <div className="mt-8">
            <div className="stream-shelf">
              <div className="stream-shelf-heading">
                <h2 className="stream-shelf-title flex items-center gap-2">
                  <Icon name="layers" size={16} className="text-accent-soft" />
                  播放线路
                </h2>
              </div>

              <div className="detail-lines grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {lines.map((line, i) => {
                  const active = i === lineIndex
                  return (
                    <button
                      key={`${line.name}-${i}`}
                      aria-pressed={active}
                      onClick={() => {
                        setLineIndex(i)
                        setEpFilter('')
                      }}
                      className={cx(
                        'group relative flex min-h-14 min-w-0 flex-col justify-center overflow-hidden rounded-2xl border px-3 py-2.5 text-left shadow-elevation-1 transition-all duration-panel ease-cinema hover:shadow-elevation-2',
                        active
                          ? 'border-accent/70 bg-accent/[0.1] ring-1 ring-accent/25'
                          : 'border-white/[0.1] bg-white/[0.025] hover:border-white/[0.25] hover:bg-white/[0.055]'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={cx(
                            'min-w-0 flex-1 break-words text-[13px] font-medium leading-snug',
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
                        {active ? '当前选择' : '切换到此线路'}
                      </p>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="detail-episode-toolbar mt-4 flex flex-wrap items-center gap-2 border-y border-white/[0.08] py-2.5">
              <div className="flex min-h-11 min-w-[160px] flex-1 items-center gap-2 rounded-xl border border-white/[0.12] bg-[#141516] px-3 transition focus-within:border-accent/55 focus-within:ring-2 focus-within:ring-accent/15 sm:max-w-[300px]">
                <Icon name="search" size={14} className="shrink-0 text-slate-400" />
                <input
                  value={epFilter}
                  onChange={(e) => setEpFilter(e.target.value)}
                  placeholder="搜索剧集"
                  aria-label="搜索剧集"
                  className="min-w-0 flex-1 bg-transparent text-sm text-slate-200 placeholder:text-slate-500 focus:outline-none"
                />
                {epFilter && (
                  <IconButton icon="close" label="清空" size={12} variant="ghost" className="h-11 w-11" onClick={() => setEpFilter('')} />
                )}
              </div>
              <span className="px-1 py-1 text-xs tabular-nums text-slate-300">
                共 {realEpisodes.length} 集
              </span>
              <div className="flex-1" />
              <button
                type="button"
                onClick={() => setReverse((r) => !r)}
                className="stream-control flex min-h-11 items-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.035] px-3 text-xs text-slate-200 transition hover:border-accent/40 hover:bg-white/[0.07] hover:text-white"
              >
                <Icon name={reverse ? 'arrow-up' : 'arrow-down'} size={13} />
                {reverse ? '正序' : '倒序'}
              </button>
            </div>

            <div className="detail-episodes mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
              {episodes.map(({ ep, realIndex }) => {
                const isCurrent = resumeTarget?.lineIndex === lineIndex && resumeTarget.episodeIndex === realIndex
                return (
                  <button
                    key={`${ep.name}-${realIndex}`}
                    type="button"
                    onClick={() => play(realIndex)}
                    title={ep.name}
                    aria-current={isCurrent ? 'true' : undefined}
                    className={cx(
                      'group flex min-h-12 min-w-0 items-start gap-2 rounded-xl border px-3 py-2.5 text-left transition hover:border-white/25 hover:bg-white/[0.055]',
                      isCurrent
                        ? 'border-accent/55 bg-accent/[0.12] text-accent-soft ring-1 ring-inset ring-accent/30'
                        : 'border-white/[0.1] bg-[#141516] text-slate-200'
                    )}
                  >
                    <span className="min-w-0 flex-1 break-words text-sm font-medium leading-snug [overflow-wrap:anywhere]">{ep.name}</span>
                    {isCurrent && resumeTarget?.hasSavedProgress && resumePosition > 0 && (
                      <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-accent-soft">{formatTime(resumePosition)}</span>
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

        {hasPeopleOrContent && (
          <section className="mt-5 overflow-hidden rounded-2xl border border-white/[0.1] bg-white/[0.025]">
            <button
              type="button"
              className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-white/[0.04]"
              aria-expanded={expanded}
              aria-controls="detail-extra-info"
              onClick={() => setExpanded((value) => !value)}
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-100">演职人员与简介</span>
                <span className="mt-0.5 block text-xs text-slate-400">按需展开作品信息</span>
              </span>
              <Icon name={expanded ? 'arrow-up' : 'arrow-down'} size={15} className="shrink-0 text-slate-400" />
            </button>
            {expanded && (
              <div id="detail-extra-info" className="space-y-4 border-t border-white/[0.08] px-4 py-4">
                {vod.vod_director && (
                  <div className="grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:gap-3">
                    <span className="pt-1 text-sm font-medium text-slate-400">导演</span>
                    <div className="flex min-w-0 flex-wrap gap-x-1 gap-y-0.5">
                      {splitPeople(String(vod.vod_director)).map((name, index) => (
                        <button
                          key={`director-${name}-${index}`}
                          type="button"
                          className="inline-flex min-h-11 max-w-full items-center break-words text-left text-sm text-slate-200 underline decoration-slate-600 underline-offset-2 transition hover:text-accent-soft hover:decoration-accent"
                          onClick={() => nav(`/search?q=${encodeURIComponent(name)}`)}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {vod.vod_actor && (
                  <div className="grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:gap-3">
                    <span className="pt-1 text-sm font-medium text-slate-400">主演</span>
                    <div className="flex min-w-0 flex-wrap gap-x-1 gap-y-0.5">
                      {splitPeople(String(vod.vod_actor)).map((name, index) => (
                        <button
                          key={`actor-${name}-${index}`}
                          type="button"
                          className="inline-flex min-h-11 max-w-full items-center break-words text-left text-sm text-slate-200 underline decoration-slate-600 underline-offset-2 transition hover:text-accent-soft hover:decoration-accent"
                          onClick={() => nav(`/search?q=${encodeURIComponent(name)}`)}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {content && (
                  <div>
                    <h3 className="mb-1 text-sm font-medium text-slate-300">简介</h3>
                    <p className="break-words whitespace-pre-line text-sm leading-relaxed text-slate-300 [overflow-wrap:anywhere]">{content}</p>
                  </div>
                )}
              </div>
            )}
          </section>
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
                  type="button"
                  onClick={() => switchSource(s)}
                  className="flex min-h-12 items-center justify-between gap-3 border-b border-white/[0.08] px-2 py-2 text-left transition hover:bg-white/[0.04] last:border-0"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center text-slate-400">
                      <Icon name="layers" size={14} />
                    </span>
                    <span className="min-w-0 break-words text-sm font-medium text-slate-200 [overflow-wrap:anywhere]">{s.sourceName}</span>
                  </span>
                  {s.vod.vod_remarks && <span className="shrink-0 text-xs text-slate-400">{String(s.vod.vod_remarks)}</span>}
                </button>
              ))}

          {!altLoading && altError && (
            <div className="space-y-3 px-3 py-5 text-center" role="alert">
              <p className="break-words text-sm text-amber-200">查找来源失败：{altError}</p>
              <Button
                type="button"
                size="md"
                variant="secondary"
                className="min-h-11"
                icon={<Icon name="refresh" size={14} />}
                onClick={() => void loadAlternateSources()}
              >
                重试查找
              </Button>
            </div>
          )}

          {!altLoading && !altError && altTried && altSources.filter((s) => s.sourceId !== sourceId).length === 0 && (
            <div className="flex flex-col items-center gap-3 px-3 py-6 text-center">
              <p className="break-words text-sm text-slate-400">
                其他已启用的源里没有找到同名影片，可以添加来源后重试。
              </p>
              <Button
                type="button"
                size="md"
                variant="secondary"
                className="min-h-11"
                onClick={() => {
                  setSourceSheet(false)
                  nav('/sources')
                }}
              >
                前往源管理
              </Button>
            </div>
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
