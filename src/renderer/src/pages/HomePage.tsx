import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AggregatedItem, HomeResponse } from '@shared/types'
import Poster from '../components/Poster'
import PosterCard from '../components/ui/PosterCard'
import SectionHeader from '../components/ui/SectionHeader'
import Sheet from '../components/ui/Sheet'
import Button from '../components/ui/Button'
import IconButton from '../components/ui/IconButton'
import Icon, { type IconName } from '../components/ui/Icon'
import ProgressBar from '../components/ui/ProgressBar'
import EmptyState from '../components/EmptyState'
import { PosterSkeleton, Skeleton } from '../components/ui/Skeleton'
import { useAppStore } from '../state/app'
import { cx, formatTime, relativeTime } from '../lib/utils'
import { playbackSearchParams } from '@shared/playbackRecovery'
import { useArtworkShape } from '../lib/artwork'
import { isAndroid } from '../mobile/platform'
import { useTvLayout } from '../lib/tvMode'
import ModeSwitch from '../components/music/ModeSwitch'

const ROW_ICONS: Record<string, IconName> = {
  latest: 'sparkles',
  movie: 'film',
  tv: 'tv'
}

const ROW_CATS: Record<string, string> = {
  latest: 'latest',
  movie: 'movie',
  tv: 'tv'
}

const QUICK_CATS: Array<{ label: string; cat: string; icon: IconName }> = [
  { label: '全部精选', cat: '', icon: 'sparkles' },
  { label: '最新上线', cat: 'latest', icon: 'flame' },
  { label: '热门电影', cat: 'movie', icon: 'film' },
  { label: '剧集热播', cat: 'tv', icon: 'tv' },
  { label: '国漫热番', cat: 'anime', icon: 'compass' }
]

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '凌晨好'
  if (hour < 12) return '上午好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

export default function HomePage(): JSX.Element {
  const nav = useNavigate()
  const tvLayout = useTvLayout()
  const history = useAppStore((s) => s.history)
  const rememberProgress = useAppStore((s) => s.settings?.rememberProgress ?? true)
  const favorites = useAppStore((s) => s.favorites)
  const loadHistory = useAppStore((s) => s.loadHistory)
  const loadFavorites = useAppStore((s) => s.loadFavorites)
  const toggleFavorite = useAppStore((s) => s.toggleFavorite)
  const toast = useAppStore((s) => s.toastShow)
  const [home, setHome] = useState<HomeResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pick, setPick] = useState<AggregatedItem | null>(null)
  const [heroIndex, setHeroIndex] = useState(0)

  useEffect(() => {
    void loadHistory()
    void loadFavorites()
  }, [loadHistory, loadFavorites])

  const load = useCallback(
    async (options: { force?: boolean; silent?: boolean } = {}): Promise<HomeResponse | null> => {
      const { force = false, silent = false } = options
      if (!silent) {
        setLoading(true)
        setError('')
      }
      try {
        const res = (await window.libretv.vod.home(force)) as HomeResponse
        setHome(res)
        return res
      } catch (err) {
        // 后台静默刷新失败时保留上一次内容，不把用户正在看的首页替换成错误页
        if (!silent) setError(err instanceof Error ? err.message : String(err))
        return null
      } finally {
        if (!silent) setLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    let disposed = false
    void load().then((res) => {
      if (disposed || !res) return
      // 首次启动命中持久化快照，或首轮全部为空（网络抖动）：先出内容/占位，下一帧再回源
      const empty = (res.rows ?? []).every((row) => row.items.length === 0)
      if (!res.stale && !empty) return
      requestAnimationFrame(() => {
        if (!disposed) void load({ force: true, silent: true })
      })
    })
    return () => {
      disposed = true
    }
  }, [load])

  const heroPool = useMemo(() => {
    const pool = home?.rows.flatMap((row) => row.items) ?? []
    const seen = new Set<string>()
    return pool.filter((item) => {
      if (!item.pic || seen.has(item.key)) return false
      seen.add(item.key)
      return true
    })
  }, [home])

  const activeHero = heroPool.length > 0 ? heroIndex % heroPool.length : 0
  const hero = heroPool[activeHero] ?? null
  const {
    shape: heroImageShape,
    ready: heroArtworkReady,
    failed: heroArtworkFailed,
    onLoad: onHeroArtworkLoad,
    onError: onHeroArtworkError
  } = useArtworkShape(hero?.pic)

  const heroSource = hero?.sources[0]
  const heroKey = heroSource ? `${heroSource.sourceId}:${heroSource.vod.vod_id}` : ''
  const isHeroFav = Boolean(heroKey) && favorites.some((f) => f.key === heroKey)
  const heroResume = useMemo(() => {
    if (!rememberProgress || !hero) return null
    return history.find((h) => h.title === hero.name && h.position > 5) ?? null
  }, [hero, history, rememberProgress])

  const continuable = rememberProgress ? history.filter((h) => h.position > 5).slice(0, 8) : []
  const totalItems = home?.rows.reduce((n, row) => n + row.items.length, 0) ?? 0

  // 本地个性化：只用本机历史标题与首页已有片单做排序，不上传、不请求额外推荐接口。
  // 已看过的影片排除；同类型/同源出现的次数越多，排得越靠前。
  const recommendations = useMemo(() => {
    if (!home || history.length === 0) return []
    const watchedTitles = new Set(history.map((h) => h.title))
    const watchedKeys = new Set(history.map((h) => `${h.sourceId}:${h.vodId}`))
    const typeCounts = new Map<string, number>()
    for (const item of history) {
      const hints = item.title.match(/[\u4e00-\u9fa5]{2,}/g) ?? []
      for (const hint of hints.slice(0, 2)) typeCounts.set(hint, (typeCounts.get(hint) ?? 0) + 1)
    }
    const scored = (home.rows ?? [])
      .flatMap((row) => row.items)
      .filter((item) => {
        if (watchedTitles.has(item.name)) return false
        return !item.sources.some((s) => watchedKeys.has(`${s.sourceId}:${s.vod.vod_id}`))
      })
      .map((item, index) => {
        let score = 0
        if (item.typeName) {
          for (const [hint, count] of typeCounts) {
            if (item.typeName.includes(hint) || item.name.includes(hint)) score += count * 2
          }
        }
        score += item.sources.length
        return { item, score: score * 100 - index }
      })
      .sort((a, b) => b.score - a.score)
    const seen = new Set<string>()
    const out: AggregatedItem[] = []
    for (const row of scored) {
      if (seen.has(row.item.key)) continue
      seen.add(row.item.key)
      out.push(row.item)
      if (out.length >= 12) break
    }
    return out
  }, [home, history])

  const openItem = useCallback(
    (item: AggregatedItem): void => {
      if (item.sources.length > 1) setPick(item)
      else {
        const s = item.sources[0]
        if (s) nav(`/detail/${s.sourceId}/${s.vod.vod_id}`)
      }
    },
    [nav]
  )

  // 按 key 缓存的稳定点击回调：使已 memo 化的 PosterCard 跨重渲染命中浅比较。
  // 同 key 跨行（猜你喜欢 rec-* 与货架行）共用同一闭包；收藏卡用 fav:key 独立缓存，
  // 避免与聚合卡撞键。闭包只捕获 key，点击时经 ref 取最新 item/收藏项，与旧内联语义一致。
  const itemClickCache = useRef(new Map<string, () => void>())
  const openByKeyRef = useRef<(key: string) => void>(() => undefined)
  openByKeyRef.current = (key) => {
    const item =
      recommendations.find((it) => it.key === key) ??
      home?.rows.flatMap((r) => r.items).find((it) => it.key === key)
    if (item) openItem(item)
  }
  const clickForItem = (item: AggregatedItem): (() => void) => {
    const cache = itemClickCache.current
    let fn = cache.get(item.key)
    if (!fn) {
      const key = item.key
      fn = () => openByKeyRef.current(key)
      cache.set(key, fn)
    }
    return fn
  }
  const clickForFavorite = (favKey: string, sourceId: string, vodId: string): (() => void) => {
    const cacheKey = `fav:${favKey}`
    const cache = itemClickCache.current
    let fn = cache.get(cacheKey)
    if (!fn) {
      fn = () => nav(`/detail/${sourceId}/${vodId}`)
      cache.set(cacheKey, fn)
    }
    return fn
  }

  const openHero = (): void => {
    if (!heroSource) {
      toast('这个条目暂时没有可用的播放来源。', 'info')
      return
    }
    if (heroResume) {
      nav(`/watch/${heroResume.sourceId}/${heroResume.vodId}?${playbackSearchParams(heroResume, rememberProgress)}`)
      return
    }
    nav(`/detail/${heroSource.sourceId}/${heroSource.vod.vod_id}`)
  }

  const heroDescription =
    String(heroSource?.vod.vod_content ?? '')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .trim()
      .slice(0, 160) || '查看影片详情并选择可用的播放来源。'

  const resumePercent =
    heroResume && heroResume.duration > 0 ? Math.min(100, (heroResume.position / heroResume.duration) * 100) : 0

  return (
    <div className="stream-page">
      {isAndroid && !tvLayout && (
        <div className="sticky top-0 z-20 -mx-4 mb-5 bg-canvas px-4 pb-3 pt-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[16px] font-semibold text-text-primary">
                {greeting()}，准备看点什么？
              </p>
              <p className="mt-1 truncate text-[11px] text-text-tertiary">
                {home ? `${totalItems} 部影片 · 多源片库` : '正在汇总各源片库…'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <ModeSwitch iconsOnly />
              <IconButton icon="search" label="搜索" variant="soft" onClick={() => nav('/search')} />
            </div>
          </div>
          <button
            type="button"
            onClick={() => nav('/search')}
            className="stream-control mt-3 flex w-full items-center gap-2 border border-white/[0.09] bg-white/[0.035] px-3.5 text-left text-text-tertiary transition hover:border-white/[0.16]"
          >
            <Icon name="search" size={14} />
            <span className="truncate text-[12px]">搜索电影、电视剧、演员或直链…</span>
          </button>
        </div>
      )}

      {(!isAndroid || tvLayout) && (
        <header className="mb-7">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <p className="stream-kicker mb-2">LIBRETV · 今日片单</p>
              <h1 className="stream-page-heading text-[23px] sm:!text-headline">{greeting()}，挑一部好看的</h1>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <p className="hidden text-[12px] text-text-tertiary sm:block">
                已汇总 <span className="font-semibold text-text-primary">{totalItems || '—'}</span> 部影片
              </p>
              <IconButton
                icon="refresh"
                label="刷新首页"
                variant="soft"
                onClick={() => void load({ force: true })}
              />
            </div>
          </div>
          <nav aria-label="影片分类" className="flex flex-wrap gap-x-6 gap-y-1 border-b border-white/[0.09]">
            {QUICK_CATS.map((item, index) => (
              <button
                key={item.label}
                type="button"
                aria-current={index === 0 ? 'page' : undefined}
                onClick={() => {
                  if (item.cat) nav(`/discover?cat=${item.cat}`)
                }}
                className={cx(
                  'inline-flex min-h-10 items-center gap-2 border-b-2 px-0.5 text-[12px] transition-all duration-control ease-cinema',
                  index === 0
                    ? 'border-accent font-semibold text-text-primary'
                    : 'border-transparent text-text-tertiary hover:text-text-primary'
                )}
              >
                <Icon name={item.icon} size={13} className={index === 0 ? 'text-accent-soft' : undefined} />
                {item.label}
              </button>
            ))}
          </nav>
        </header>
      )}

      {loading && !home ? (
        <div>
          <Skeleton className="h-[310px] w-full rounded-[10px] sm:h-[360px]" />
          <div className="stream-shelf mt-8">
            <Skeleton className="mb-4 h-5 w-28" />
            <div className="flex gap-3 overflow-hidden">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-[112px] w-[250px] shrink-0 rounded-[8px]" />
              ))}
            </div>
          </div>
          <div className="stream-shelf">
            <Skeleton className="mb-4 h-5 w-32" />
            <PosterSkeleton count={12} />
          </div>
        </div>
      ) : error && !home ? (
        <EmptyState
          text="首页内容加载失败"
          detail={`${error}。可稍后重试，或检查「源管理」中的源是否可用。`}
          onRetry={() => void load({ force: true })}
          icon="wifi"
        />
      ) : (
        <>
          {hero && (
            <section
              aria-label="精选影片"
              className={cx('stream-hero !animate-poster-in', heroImageShape === 'portrait' && 'stream-hero-portrait')}
            >
              {hero.pic && (
                <div className="stream-hero-media" aria-hidden="true">
                  <img
                    key={hero.pic}
                    src={hero.pic}
                    alt=""
                    loading="eager"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    style={{ opacity: heroArtworkReady && !heroArtworkFailed ? undefined : 0 }}
                    onLoad={onHeroArtworkLoad}
                    onError={onHeroArtworkError}
                  />
                </div>
              )}
              <div className="stream-hero-copy flex min-w-0 flex-col items-start">
                <div className="hero-heading min-w-0 max-w-full">
                  <p className="stream-kicker">
                    今日精选 · {String(activeHero + 1).padStart(2, '0')} / {String(heroPool.length).padStart(2, '0')}
                  </p>
                  {hero.remarks && (
                    <p className="mt-3 text-[12px] font-medium text-accent-soft">{hero.remarks}</p>
                  )}
                  <h2 className="mt-2 text-headline font-semibold leading-[1.14] text-text-primary sm:text-display sm:leading-[1.05]">
                    {hero.name}
                  </h2>
                  <p className="mt-3 text-caption text-text-tertiary">
                    {[hero.year, hero.typeName, heroSource?.sourceName].filter(Boolean).join(' · ')}
                    {hero.sources.length > 0 ? ` · ${hero.sources.length} 个播放来源` : ''}
                  </p>
                </div>
                <p className="hero-description mt-3 max-w-xl text-body text-text-secondary [overflow-wrap:anywhere] line-clamp-4">
                  {heroDescription}
                </p>

                <div className="mt-5 w-full">
                  <div className="hero-actions flex flex-wrap items-center gap-2">
                    <Button
                      size="md"
                      icon={<Icon name="play" size={14} />}
                      disabled={!heroSource}
                      onClick={openHero}
                      className="stream-control"
                      data-tv-autofocus="true"
                    >
                      {heroResume ? '继续观看' : '查看详情'}
                    </Button>
                    {hero.sources.length > 1 && (
                      <Button
                        size="md"
                        variant="secondary"
                        icon={<Icon name="layers" size={14} />}
                        onClick={() => setPick(hero)}
                        className="stream-control"
                      >
                        选择来源
                      </Button>
                    )}
                    <Button
                      size="md"
                      variant="secondary"
                      icon={<Icon name="refresh" size={14} />}
                      onClick={() => setHeroIndex((i) => (i + 1) % Math.max(1, heroPool.length))}
                      className="stream-control"
                    >
                      换一部
                    </Button>
                    <IconButton
                      icon={isHeroFav ? 'star-filled' : 'star'}
                      label={isHeroFav ? '取消收藏' : '加入收藏'}
                      variant="soft"
                      className={cx('h-10 w-10', isHeroFav && 'text-accent-soft ring-accent/40')}
                      disabled={!heroSource}
                      onClick={async () => {
                        if (!heroSource) return
                        const added = await toggleFavorite({
                          key: heroKey,
                          title: hero.name,
                          pic: hero.pic,
                          sourceId: heroSource.sourceId,
                          sourceName: heroSource.sourceName,
                          vodId: String(heroSource.vod.vod_id)
                        })
                        toast(added ? '已加入我的收藏' : '已取消收藏')
                      }}
                    />
                  </div>

                  {heroResume && heroResume.duration > 0 && (
                    <div className="mt-4 max-w-lg">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-text-tertiary">
                        <span className="min-w-0 break-words">
                          上次看到 {heroResume.episodeName} · {formatTime(heroResume.position)} /{' '}
                          {formatTime(heroResume.duration)}
                        </span>
                        <span className="shrink-0 font-mono text-accent-soft">{Math.round(resumePercent)}%</span>
                      </div>
                      <ProgressBar value={resumePercent} height={4} />
                    </div>
                  )}
                </div>
              </div>
              {heroImageShape === 'portrait' && (
                <div className="stream-hero-art" aria-hidden="true">
                  <img
                    src={hero.pic}
                    alt=""
                    loading="eager"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    style={{ opacity: heroArtworkReady && !heroArtworkFailed ? undefined : 0 }}
                  />
                </div>
              )}
            </section>
          )}

          {continuable.length > 0 && (
            <section className="stream-shelf animate-poster-in" style={{ animationDelay: '40ms' }}>
              <SectionHeader
                title="继续观看"
                icon="clock"
                subtitle="从上次停下的位置接着看"
                onMore={() => nav('/history')}
                className="[&_.stream-shelf-title]:text-title"
              />
              <div className="h-scroll">
                {continuable.map((h) => {
                  const percent = h.duration > 0 ? Math.min(100, (h.position / h.duration) * 100) : 0
                  const remaining = h.duration > 0 ? Math.max(0, h.duration - h.position) : 0
                  return (
                    <button
                      key={h.key}
                      type="button"
                      aria-label={`继续观看 ${h.title}${h.episodeName ? `，${h.episodeName}` : ''}`}
                      onClick={() => {
                        nav(`/watch/${h.sourceId}/${h.vodId}?${playbackSearchParams(h, rememberProgress)}`)
                      }}
                      className="continue-card group flex w-[224px] shrink-0 flex-col overflow-hidden border border-white/[0.09] bg-surface p-0 text-left shadow-elevation-1 transition-all duration-panel ease-cinema hover:border-accent/40 hover:bg-surface-raised hover:shadow-elevation-2 sm:w-[264px] lg:w-[280px]"
                    >
                      <span className="relative block aspect-video w-full overflow-hidden bg-ink-850">
                        <Poster src={h.pic} alt={h.title} className="h-full w-full transition-transform duration-300 group-hover:scale-[1.03]" />
                        <span className="media-poster-play pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                          <Icon name="play" size={18} />
                        </span>
                        {percent > 0 && (
                          <span className="absolute inset-x-0 bottom-0 h-[3px] bg-black/60">
                            <span className="block h-full bg-accent" style={{ width: `${percent}%` }} />
                          </span>
                        )}
                      </span>
                      <span className="flex min-h-[78px] min-w-0 flex-col p-3">
                        <span className="line-clamp-1 break-words text-body font-semibold leading-5 text-text-primary group-hover:text-accent-soft">
                          {h.title}
                        </span>
                        <span className="mt-1 truncate text-[11px] text-text-tertiary">
                          {h.episodeName || h.sourceName || '播放记录'}
                        </span>
                        <span className="mt-auto flex items-center justify-between gap-2 pt-2 text-[10px] text-text-tertiary">
                          <span className="tabular-nums">
                            {formatTime(h.position)}{h.duration > 0 ? ` / ${formatTime(h.duration)}` : ''}
                          </span>
                          <span className="shrink-0">
                            {remaining > 0 ? `剩余 ${Math.max(1, Math.round(remaining / 60))} 分钟` : relativeTime(h.updatedAt)}
                          </span>
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          {recommendations.length > 0 && (
            <section className="stream-shelf animate-poster-in" style={{ animationDelay: '80ms' }}>
              <SectionHeader
                title="猜你喜欢"
                icon="sparkles"
                subtitle="根据本机观看记录排序"
                className="[&_.stream-shelf-title]:text-title"
              />
              <div className="poster-grid mobile-grid">
                {recommendations.map((item) => (
                  <PosterCard
                    key={`rec-${item.key}`}
                    title={item.name}
                    pic={item.pic}
                    meta={[item.year, item.typeName].filter(Boolean).join(' · ')}
                    remarks={item.remarks}
                    sourceCount={item.sources.length}
                    sourceLabel={item.sources[0]?.sourceName}
                    onClick={clickForItem(item)}
                  />
                ))}
              </div>
            </section>
          )}

          {home?.rows.map((row, rowIndex) =>
            row.items.length === 0 ? null : (
              <section
                key={row.key}
                className="stream-shelf animate-poster-in"
                style={{ animationDelay: `${Math.min(rowIndex * 40 + (continuable.length > 0 || recommendations.length > 0 ? 120 : 40), 240)}ms` }}
              >
                <SectionHeader
                  title={row.title}
                  subtitle={row.subtitle}
                  icon={ROW_ICONS[row.key] ?? 'film'}
                  onMore={() => nav(`/discover?cat=${ROW_CATS[row.key] ?? 'movie'}`)}
                  className="[&_.stream-shelf-title]:text-title"
                />
                <div className="poster-grid mobile-grid">
                  {row.items.map((item, itemIndex) => (
                    <PosterCard
                      key={item.key}
                      title={item.name}
                      pic={item.pic}
                      meta={[item.year, item.typeName].filter(Boolean).join(' · ')}
                      remarks={item.remarks}
                      rank={rowIndex === 0 ? itemIndex + 1 : undefined}
                      sourceCount={item.sources.length}
                      sourceLabel={item.sources[0]?.sourceName}
                      onClick={clickForItem(item)}
                    />
                  ))}
                </div>
              </section>
            )
          )}

          {favorites.length > 0 && (
            <section
              className="stream-shelf animate-poster-in"
              style={{ animationDelay: `${Math.min((home?.rows.length ?? 0) * 40 + 120, 240)}ms` }}
            >
              <SectionHeader
                title="我的收藏"
                icon="star"
                subtitle={`${favorites.length} 部已收藏`}
                onMore={() => nav('/favorites')}
                className="[&_.stream-shelf-title]:text-title"
              />
              <div className="h-scroll">
                {favorites.slice(0, 12).map((f) => (
                  <div key={f.key} className="poster-rail-item w-[114px] shrink-0 sm:w-[128px]">
                    <PosterCard
                      title={f.title}
                      pic={f.pic}
                      sourceLabel={f.sourceName}
                      onClick={clickForFavorite(f.key, f.sourceId, f.vodId)}
                    />
                  </div>
                ))}
              </div>
            </section>
          )}

          {home && home.rows.every((row) => row.items.length === 0) && (
            <EmptyState
              text="暂时没有加载到内容"
              detail="首页榜单依赖各源的分类接口。若持续为空，可到「源管理」检查源是否启用，或直接搜索片名。"
              icon="film"
              action={
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => nav('/search')}>
                    去搜索
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => nav('/sources')}>
                    源管理
                  </Button>
                </div>
              }
            />
          )}

          <p className="pb-3 pt-1 text-center text-[10px] text-text-disabled">
            本软件仅聚合第三方公开接口，不存储、不提供任何影视内容
          </p>
        </>
      )}

      <Sheet
        open={Boolean(pick)}
        onClose={() => setPick(null)}
        title={pick?.name}
        subtitle={
          pick
            ? `${[pick.year, pick.typeName].filter(Boolean).join(' · ')}${pick.remarks ? ` · ${pick.remarks}` : ''}`
            : undefined
        }
        side="bottom"
      >
        <p className="mb-3 text-[11px] text-text-tertiary">选择播放来源</p>
        <div className="flex flex-col gap-2 pb-2">
          {pick?.sources.map((s) => (
            <button
              key={s.sourceId}
              type="button"
              onClick={() => {
                setPick(null)
                nav(`/detail/${s.sourceId}/${s.vod.vod_id}`)
              }}
              className="stream-panel flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition hover:border-accent/40"
            >
              <span className="flex min-w-0 items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center bg-accent/15 text-accent-soft">
                  <Icon name="layers" size={14} />
                </span>
                <span className="truncate text-[13px] font-medium text-text-primary">{s.sourceName}</span>
              </span>
              <span className="max-w-[40%] shrink-0 truncate text-[11px] text-text-tertiary">
                {String(s.vod.vod_remarks ?? '高清')}
              </span>
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  )
}
