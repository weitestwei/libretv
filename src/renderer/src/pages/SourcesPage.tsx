import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { LiveSourceConfig, RouteDiscoveryResult, SourceConfig, TestResult } from '@shared/types'
import { DYXIA_CAPABILITY_SUMMARY, DYXIA_ROUTE_REQUIRED_MESSAGE, isCatalogSource } from '@shared/dyxia'
import { useAppStore } from '../state/app'
import Button from '../components/ui/Button'
import Icon from '../components/ui/Icon'
import IconButton from '../components/ui/IconButton'
import Switch from '../components/ui/Switch'
import Sheet from '../components/ui/Sheet'
import EmptyState from '../components/EmptyState'
import { Skeleton } from '../components/ui/Skeleton'
import { cx } from '../lib/utils'

type Tab = 'vod' | 'live' | 'import'

interface DeleteTarget {
  kind: 'vod' | 'live'
  id: string
  name: string
}

interface RouteDiscoveryUiState {
  loading: boolean
  result?: RouteDiscoveryResult
  error?: string
  selectingRouteId?: string
}

function discoverySourceSignature(source: SourceConfig): string {
  return JSON.stringify([
    source.name,
    source.provider ?? 'cms',
    source.api,
    source.enabled,
    source.allowLocalNetwork,
    source.headers
  ])
}

export type SourceEditorPayload =
  | { name: string; api: ''; provider: 'dyxia' }
  | {
      name: string
      api: string
      provider: 'cms'
      referer?: string
      userAgent?: string
      headers?: { referer?: string; userAgent?: string }
      allowLocalNetwork: boolean
    }

export function buildSourceEditorPayload(input: {
  name: string
  provider: 'cms' | 'dyxia'
  api: string
  referer: string
  userAgent: string
  allowLocalNetwork: boolean
}): SourceEditorPayload {
  if (input.provider === 'dyxia') return { name: input.name, api: '', provider: 'dyxia' }
  const referer = input.referer.trim() || undefined
  const userAgent = input.userAgent.trim() || undefined
  const headers = referer || userAgent ? { referer, userAgent } : undefined
  return {
    name: input.name,
    api: input.api,
    provider: 'cms',
    referer,
    userAgent,
    headers,
    allowLocalNetwork: input.allowLocalNetwork
  }
}

export async function discoverDyxiaRoutes(
  source: SourceConfig,
  discover: (id: string) => Promise<RouteDiscoveryResult>
): Promise<RouteDiscoveryResult> {
  if (source.provider !== 'dyxia' || !source.enabled) throw new Error(DYXIA_ROUTE_REQUIRED_MESSAGE)
  return discover(source.id)
}

export async function persistDyxiaRouteSelection(
  source: SourceConfig,
  routeId: string,
  selectRoute: (id: string, routeId: string) => Promise<SourceConfig>
): Promise<SourceConfig> {
  if (source.provider !== 'dyxia' || !source.enabled) throw new Error(DYXIA_ROUTE_REQUIRED_MESSAGE)
  return selectRoute(source.id, routeId)
}

export default function SourcesPage(): JSX.Element {
  const toast = useAppStore((s) => s.toastShow)
  const [tab, setTab] = useState<Tab>('vod')
  const [sources, setSources] = useState<SourceConfig[]>([])
  const sourcesRef = useRef<SourceConfig[]>([])
  const discoveryRequestIds = useRef<Record<string, number>>({})
  const [discoveries, setDiscoveries] = useState<Record<string, RouteDiscoveryUiState>>({})
  const [liveSources, setLiveSources] = useState<LiveSourceConfig[]>([])
  const [loading, setLoading] = useState(true)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [testingAll, setTestingAll] = useState(false)
  const [results, setResults] = useState<Record<string, TestResult>>({})
  const [editing, setEditing] = useState<SourceConfig | null>(null)
  const [editingLive, setEditingLive] = useState<LiveSourceConfig | null>(null)
  const [adding, setAdding] = useState(false)
  const [addingLive, setAddingLive] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null)

  const invalidateDiscovery = useCallback((id: string) => {
    discoveryRequestIds.current[id] = (discoveryRequestIds.current[id] ?? 0) + 1
    setDiscoveries((previous) => {
      if (!(id in previous)) return previous
      const next = { ...previous }
      delete next[id]
      return next
    })
  }, [])

  const replaceSources = useCallback((next: SourceConfig[]) => {
    const previousById = new Map(sourcesRef.current.map((source) => [source.id, source]))
    const nextById = new Map(next.map((source) => [source.id, source]))
    for (const [id, previous] of previousById) {
      const current = nextById.get(id)
      if (!current || discoverySourceSignature(previous) !== discoverySourceSignature(current)) {
        invalidateDiscovery(id)
      }
    }
    sourcesRef.current = next
    setSources(next)
  }, [invalidateDiscovery])

  const nextDiscoveryRequestId = (id: string): number => {
    const next = (discoveryRequestIds.current[id] ?? 0) + 1
    discoveryRequestIds.current[id] = next
    return next
  }

  const isCurrentEnabledDyxia = (id: string, requestId: number): boolean =>
    discoveryRequestIds.current[id] === requestId &&
    sourcesRef.current.some((source) => source.id === id && source.enabled && source.provider === 'dyxia')

  const load = useCallback(async () => {
    const [a, b] = await Promise.all([
      window.libretv.sources.list() as Promise<SourceConfig[]>,
      window.libretv.live.sourcesList() as Promise<LiveSourceConfig[]>
    ])
    replaceSources(a)
    setLiveSources(b)
    setLoading(false)
  }, [replaceSources])

  useEffect(() => {
    void load()
  }, [load])

  const testSource = async (id: string): Promise<TestResult> => {
    const source = sourcesRef.current.find((item) => item.id === id)
    if (!source) {
      return { sourceId: id, ok: false, latencyMs: 0, error: '源不存在' }
    }
    setTesting((t) => ({ ...t, [id]: true }))
    try {
      const result = (await window.libretv.sources.test(id)) as TestResult
      setResults((r) => ({ ...r, [id]: result }))
      return result
    } finally {
      setTesting((t) => ({ ...t, [id]: false }))
    }
  }

  const testAll = async (): Promise<void> => {
    const enabled = sources.filter((s) => s.enabled && isCatalogSource(s))
    if (enabled.length === 0) {
      toast('没有启用的 CMS 点播源', 'error')
      return
    }
    setTestingAll(true)
    toast(`开始测试 ${enabled.length} 个源…`)
    try {
      const testResults = await Promise.all(enabled.map((s) => testSource(s.id)))
      const ok = testResults.filter((r) => r.ok).length
      toast(`测活完成：${ok}/${testResults.length} 个源连通`, ok === testResults.length ? 'success' : 'info')
    } finally {
      setTestingAll(false)
    }
  }

  const toggleSource = async (source: SourceConfig, enabled: boolean): Promise<void> => {
    replaceSources(sourcesRef.current.map((s) => (s.id === source.id ? { ...s, enabled } : s)))
    await window.libretv.sources.update({ id: source.id, enabled })
  }

  const move = async (index: number, dir: -1 | 1): Promise<void> => {
    const current = sourcesRef.current
    const target = index + dir
    if (target < 0 || target >= current.length) return
    const next = [...current]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    replaceSources(next)
    await window.libretv.sources.reorder(next.map((s) => s.id))
  }

  const remove = async (): Promise<void> => {
    if (!deleteTarget) return
    if (deleteTarget.kind === 'vod') {
      invalidateDiscovery(deleteTarget.id)
      await window.libretv.sources.remove(deleteTarget.id)
    } else await window.libretv.live.sourcesRemove(deleteTarget.id)
    toast(deleteTarget.kind === 'vod' ? '已删除点播源' : '已删除直播源')
    setDeleteTarget(null)
    await load()
  }

  const refreshRoutes = async (id: string): Promise<void> => {
    const source = sourcesRef.current.find((item) => item.id === id)
    if (!source || source.provider !== 'dyxia' || !source.enabled) return
    const requestId = nextDiscoveryRequestId(id)
    setDiscoveries((previous) => ({
      ...previous,
      [id]: { loading: true, error: undefined }
    }))
    try {
      const result = await discoverDyxiaRoutes(source, (sourceId) => window.libretv.sources.discover(sourceId))
      if (!isCurrentEnabledDyxia(id, requestId)) return
      setDiscoveries((previous) => ({ ...previous, [id]: { loading: false, result } }))
    } catch (error) {
      if (!isCurrentEnabledDyxia(id, requestId)) return
      setDiscoveries((previous) => ({
        ...previous,
        [id]: {
          ...previous[id],
          loading: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }))
    }
  }

  const selectRoute = async (id: string, routeId: string): Promise<void> => {
    const source = sourcesRef.current.find((item) => item.id === id)
    if (!source || source.provider !== 'dyxia' || !source.enabled) return
    const requestId = nextDiscoveryRequestId(id)
    setDiscoveries((previous) => ({
      ...previous,
      [id]: { ...previous[id], selectingRouteId: routeId, error: undefined }
    }))
    try {
      const updated = await persistDyxiaRouteSelection(source, routeId, (sourceId, selectedRouteId) =>
        window.libretv.sources.selectRoute(sourceId, selectedRouteId)
      )
      if (!isCurrentEnabledDyxia(id, requestId)) return
      replaceSources(sourcesRef.current.map((item) => (item.id === id ? updated : item)))
      setDiscoveries((previous) => ({
        ...previous,
        [id]: { ...previous[id], selectingRouteId: undefined, error: undefined }
      }))
    } catch (error) {
      if (!isCurrentEnabledDyxia(id, requestId)) return
      setDiscoveries((previous) => ({
        ...previous,
        [id]: {
          ...previous[id],
          selectingRouteId: undefined,
          error: error instanceof Error ? error.message : String(error)
        }
      }))
    }
  }

  const filteredSources = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return sources
    return sources.filter((s) => s.name.toLowerCase().includes(kw) || s.api.toLowerCase().includes(kw))
  }, [sources, keyword])

  const enabledCount = sources.filter((s) => s.enabled).length
  const catalogSources = sources.filter(isCatalogSource)
  const enabledCatalogCount = catalogSources.filter((s) => s.enabled).length
  const testedOk = Object.values(results).filter((r) => r.ok).length
  const testedCount = Object.keys(results).length

  return (
    <div className="stream-page">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="stream-page-heading">源管理</h1>
            <span className="rounded-sm border border-border-subtle bg-surface-raised px-2.5 py-0.5 text-[10px] font-semibold text-text-secondary">
              {enabledCount}/{sources.length} 启用
            </span>
          </div>
          <p className="stream-kicker mt-2">
            {enabledCount}/{sources.length} 个点播源启用 · {liveSources.length} 个直播源
            {testedCount > 0 && ` · 最近测活 ${testedOk}/${testedCount} 连通`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" icon={<Icon name="wifi" size={14} />} loading={testingAll} onClick={() => void testAll()}>
            全部测活
          </Button>
          <Button size="sm" icon={<Icon name="plus" size={14} />} onClick={() => setAdding(true)}>
            添加点播源
          </Button>
        </div>
      </div>

      {/* Bento 状态总览 */}
      <div className="mb-5 grid grid-cols-3 gap-2.5 sm:gap-3">
        <div className="rounded-2xl border border-white/[0.07] bg-gradient-to-br from-accent/[0.11] via-white/[0.025] to-transparent p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] text-slate-400">CMS 点播源</span>
            <span className="live-dot" />
          </div>
          <p className="mt-1 text-[20px] font-bold tabular-nums text-white">
            {enabledCatalogCount} <span className="text-xs font-normal text-slate-500">/ {catalogSources.length}</span>
          </p>
          <span className="text-[9.5px] text-slate-500">影片检索与播放</span>
        </div>
        <div className="rounded-2xl border border-white/[0.07] bg-gradient-to-br from-emerald-500/[0.1] via-white/[0.025] to-transparent p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] text-slate-400">直播订阅源</span>
            <Icon name="tv" size={12} className="text-emerald-300" />
          </div>
          <p className="mt-1 text-[20px] font-bold tabular-nums text-white">{liveSources.length}</p>
          <span className="text-[9.5px] text-slate-500">M3U / M3U8 列表</span>
        </div>
        <div className="rounded-2xl border border-white/[0.07] bg-gradient-to-br from-violet-500/[0.1] via-white/[0.025] to-transparent p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] text-slate-400">连通率</span>
            <Icon name="wifi" size={12} className="text-violet-300" />
          </div>
          <p className="mt-1 text-[20px] font-bold tabular-nums text-white">
            {testedCount > 0 ? `${Math.round((testedOk / testedCount) * 100)}%` : '就绪'}
          </p>
          <span className="text-[9.5px] text-slate-500">
            {testedCount > 0 ? `${testedOk}/${testedCount} 节点通过` : '点击右上角全部测活'}
          </span>
        </div>
      </div>

      {/* 工具栏 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex shrink-0 items-center gap-1 rounded-full border border-white/[0.07] bg-white/[0.03] p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
          {(
            [
              ['vod', `点播源 ${sources.length}`],
              ['live', `直播源 ${liveSources.length}`],
              ['import', '订阅导入']
            ] as Array<[Tab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={cx(
                'whitespace-nowrap rounded-full px-3.5 py-1.5 text-[12px] transition',
                tab === key
                  ? 'bg-accent/20 font-medium text-white ring-1 ring-accent/35'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'vod' && sources.length > 0 && (
          <div className="flex h-9 min-w-[200px] flex-1 items-center gap-2 rounded-full border border-white/[0.07] bg-white/[0.035] px-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] focus-within:border-accent/50 sm:max-w-[280px]">
            <Icon name="search" size={13} className="text-slate-500" />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索源名称或地址"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-slate-200 placeholder:text-slate-600 focus:outline-none"
            />
          </div>
        )}
      </div>

      {tab === 'vod' && (
        <div className="grid gap-2.5 lg:grid-cols-2">
          {loading ? (
            Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[84px] rounded-2xl" />)
          ) : sources.length === 0 ? (
            <div className="lg:col-span-2">
              <EmptyState
                text="还没有点播源"
                detail="添加苹果CMS 采集接口，或从「订阅导入」批量导入。"
                icon="database"
                action={
                  <Button size="sm" onClick={() => setAdding(true)}>
                    添加第一个源
                  </Button>
                }
              />
            </div>
          ) : filteredSources.length === 0 ? (
            <p className="py-12 text-center text-sm text-slate-500 lg:col-span-2">没有匹配的源</p>
          ) : (
            filteredSources.map((s) => {
              const result = isCatalogSource(s) ? results[s.id] : undefined
              const index = sources.findIndex((x) => x.id === s.id)
              return (
                <div
                  key={s.id}
                  className={cx(
                    'group relative rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.048] to-white/[0.016] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition duration-200 hover:border-accent/30 hover:bg-white/[0.06]',
                    !s.enabled && 'opacity-55'
                  )}
                >
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="mt-0.5 flex flex-col gap-0.5 rounded-lg bg-white/[0.03] p-0.5 ring-1 ring-white/[0.05]">
                      <button
                        aria-label="上移"
                        disabled={index === 0}
                        onClick={() => void move(index, -1)}
                        className="text-slate-500 transition hover:text-slate-200 disabled:opacity-20"
                      >
                        <Icon name="chevron-up" size={13} />
                      </button>
                      <button
                        aria-label="下移"
                        disabled={index === sources.length - 1}
                        onClick={() => void move(index, 1)}
                        className="text-slate-500 transition hover:text-slate-200 disabled:opacity-20"
                      >
                        <Icon name="chevron-down" size={13} />
                      </button>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cx(
                            'h-2 w-2 rounded-full',
                            s.enabled
                              ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                              : 'bg-slate-600'
                          )}
                        />
                        <p
                          className={cx(
                            'truncate text-[14px] font-semibold',
                            s.enabled ? 'text-white' : 'text-slate-500 line-through'
                          )}
                        >
                          {s.name}
                        </p>
                        {s.provider === 'dyxia' && (
                          <span
                            className="rounded-full border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-[9.5px] text-amber-200"
                            title={DYXIA_CAPABILITY_SUMMARY}
                          >
                            已接入首页、搜索与播放
                          </span>
                        )}
                        {isCatalogSource(s) && s.headers?.referer && (
                          <span
                            className="rounded-full border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 text-[9.5px] text-slate-400"
                            title={s.headers.referer}
                          >
                            Referer
                          </span>
                        )}
                        {isCatalogSource(s) && s.headers?.userAgent && (
                          <span
                            className="rounded-full border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 text-[9.5px] text-slate-400"
                            title={s.headers.userAgent}
                          >
                            UA
                          </span>
                        )}
                        {result && (
                          <span
                            className={cx(
                              'flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium',
                              result.ok
                                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/25'
                                : 'bg-red-500/15 text-red-300 ring-1 ring-red-500/25'
                            )}
                            title={result.error ?? ''}
                          >
                            <Icon name={result.ok ? 'check' : 'alert'} size={10} />
                            {result.ok ? `${result.latencyMs}ms` : '失败'}
                          </span>
                        )}
                      </div>
                      {isCatalogSource(s) && (
                        <>
                          <p className="mt-1.5 truncate font-mono text-[11px] text-slate-500" title={s.api}>
                            {s.api}
                          </p>
                          {result?.error && <p className="mt-1 truncate text-[10.5px] text-red-300/80">{result.error}</p>}
                        </>
                      )}
                    </div>

                    <div className="flex w-full shrink-0 flex-wrap items-center justify-end gap-1 sm:w-auto">
                      {isCatalogSource(s) && (
                        <IconButton
                          icon="wifi"
                          label="测活"
                          size={14}
                          variant="soft"
                          disabled={testing[s.id]}
                          className={cx('h-8 w-8', testing[s.id] && 'animate-pulse')}
                          onClick={() => void testSource(s.id)}
                        />
                      )}
                      <IconButton
                        icon="edit"
                        label="编辑"
                        size={14}
                        variant="soft"
                        className="h-8 w-8"
                        onClick={() => setEditing(s)}
                      />
                      <IconButton
                        icon="trash"
                        label="删除"
                        size={14}
                        variant="danger"
                        className="h-8 w-8"
                        onClick={() => setDeleteTarget({ kind: 'vod', id: s.id, name: s.name })}
                      />
                      <Switch
                        checked={s.enabled}
                        onChange={(v) => void toggleSource(s, v)}
                        label={`启用 ${s.name}`}
                        className="ml-1"
                      />
                    </div>
                  </div>
                  {s.provider === 'dyxia' && (
                    <DyxiaRouteDiscoveryPanel
                      source={s}
                      state={discoveries[s.id]}
                      onRefresh={(id) => void refreshRoutes(id)}
                      onSelect={(id, routeId) => void selectRoute(id, routeId)}
                    />
                  )}
                </div>
              )
            })
          )}
        </div>
      )}

      {tab === 'live' && (
        <div className="flex flex-col gap-2.5">
          <div className="mb-1 flex justify-end">
            <Button size="sm" icon={<Icon name="plus" size={14} />} onClick={() => setAddingLive(true)}>
              添加直播源
            </Button>
          </div>
          {liveSources.length === 0 ? (
            <EmptyState
              text="还没有直播源"
              detail="添加 M3U/M3U8 订阅地址，或在「订阅导入」粘贴直播列表。"
              icon="tv"
              action={
                <Button size="sm" onClick={() => setAddingLive(true)}>
                  添加直播源
                </Button>
              }
            />
          ) : (
            <div className="grid gap-2.5 lg:grid-cols-2">
              {liveSources.map((s) => {
                const builtin = s.url === 'builtin:default'
                return (
                <div
                  key={s.id}
                  className={cx(
                    'flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.048] to-white/[0.016] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]',
                    !s.enabled && 'opacity-60'
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <p
                      className={cx(
                        'truncate text-[13.5px] font-semibold',
                        s.enabled ? 'text-white' : 'text-slate-500 line-through'
                      )}
                    >
                      {s.name}
                      {builtin && (
                        <span className="ml-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 align-middle text-[9px] font-medium text-emerald-300">
                          内置
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-slate-500" title={s.url}>
                      {builtin ? '随安装包分发 · 央视 / 卫视 / 凤凰 40 个频道' : s.url || '（内嵌频道列表 / 手动添加）'}
                    </p>
                  </div>
                  {!builtin && (
                    <IconButton icon="edit" label="编辑" size={14} variant="soft" className="h-8 w-8" onClick={() => setEditingLive(s)} />
                  )}
                  <IconButton
                    icon="trash"
                    label="删除"
                    size={14}
                    variant="danger"
                    className="h-8 w-8"
                    onClick={() => setDeleteTarget({ kind: 'live', id: s.id, name: s.name })}
                  />
                  <Switch
                    checked={s.enabled}
                    onChange={async (v) => {
                      await window.libretv.live.sourcesUpdate({ id: s.id, enabled: v })
                      await load()
                    }}
                    label={`启用 ${s.name}`}
                  />
                </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'import' && <ImportPanel onImported={load} />}

      <Sheet
        open={adding || Boolean(editing)}
        onClose={() => {
          setAdding(false)
          setEditing(null)
        }}
        title={editing ? '编辑点播源' : '添加点播源'}
        subtitle={
          editing?.provider === 'dyxia'
            ? '电影侠线路发现（实验）'
            : editing
              ? '苹果CMS 采集接口，形如 https://example.com/api.php/provide/vod'
              : '选择苹果CMS 采集接口或电影侠线路发现（实验）'
        }
        side="bottom"
      >
        <SourceEditor
          initial={editing ?? undefined}
          onCancel={() => {
            setAdding(false)
            setEditing(null)
          }}
          onSave={async (payload: SourceEditorPayload) => {
            if (editing) {
              invalidateDiscovery(editing.id)
              if (isCatalogSource(editing)) {
                await window.libretv.sources.update({
                  id: editing.id,
                  name: payload.name,
                  api: payload.api,
                  headers: payload.provider === 'cms' ? payload.headers : undefined,
                  allowLocalNetwork: payload.provider === 'cms' ? payload.allowLocalNetwork : false
                })
              } else {
                await window.libretv.sources.update({ id: editing.id, name: payload.name, api: '' })
              }
              toast('已保存修改', 'success')
            } else {
              await window.libretv.sources.add(payload.provider === 'dyxia' ? payload : {
                name: payload.name,
                api: payload.api,
                provider: payload.provider,
                referer: payload.referer,
                userAgent: payload.userAgent,
                allowLocalNetwork: payload.allowLocalNetwork
              })
              toast('已添加源', 'success')
            }
            setAdding(false)
            setEditing(null)
            await load()
          }}
        />
      </Sheet>

      <Sheet
        open={addingLive || Boolean(editingLive)}
        onClose={() => {
          setAddingLive(false)
          setEditingLive(null)
        }}
        title={editingLive ? '编辑直播源' : '添加直播源'}
        subtitle="M3U / M3U8 订阅地址"
        side="bottom"
      >
        <LiveSourceEditor
          initial={editingLive ?? undefined}
          onCancel={() => {
            setAddingLive(false)
            setEditingLive(null)
          }}
          onSave={async (payload) => {
            if (editingLive) {
              await window.libretv.live.sourcesUpdate({ ...payload, id: editingLive.id })
              toast('已保存修改', 'success')
            } else {
              await window.libretv.live.sourcesAdd(payload)
              toast('已添加直播源', 'success')
            }
            setAddingLive(false)
            setEditingLive(null)
            await load()
          }}
        />
      </Sheet>

      <Sheet
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={`删除「${deleteTarget?.name ?? ''}」？`}
        subtitle={deleteTarget?.kind === 'vod' ? '删除后该源将不再参与搜索与首页榜单。' : '删除后该订阅下的频道将不可用。'}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="danger" size="sm" onClick={() => void remove()}>
              删除
            </Button>
          </div>
        }
      >
        <p className="py-1 text-xs text-slate-500">该操作不可撤销。</p>
      </Sheet>
    </div>
  )
}

const inputClass =
  'w-full rounded-xl bg-white/[0.04] px-3.5 py-2 text-[13px] text-slate-200 ring-1 ring-white/[0.08] placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-accent/40'

function sourceOrigin(value: string): string {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : ''
  } catch {
    return ''
  }
}

export function LocalNetworkPermission({
  url,
  initialUrl,
  checked,
  onChange,
  sourceKind = 'vod'
}: {
  url: string
  initialUrl?: string
  checked: boolean
  onChange: (checked: boolean) => void
  sourceKind?: 'vod' | 'live'
}): JSX.Element {
  const helpId = useId()
  const origin = sourceOrigin(url)
  const originChanged = initialUrl !== undefined && origin !== sourceOrigin(initialUrl)

  return (
    <div className="rounded-xl bg-white/[0.025] p-3 ring-1 ring-white/[0.06]">
      <label className="flex items-center gap-2 text-[12px] text-slate-300">
        <input
          type="checkbox"
          checked={checked && !originChanged}
          onChange={(e) => onChange(e.target.checked)}
          disabled={!origin || originChanged}
          aria-describedby={helpId}
          className="h-4 w-4 accent-accent"
        />
        允许此源访问局域网
      </label>
      <p id={helpId} className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
        勾选后，允许此源的 HTTP(S) 接口、订阅列表及同源媒体请求（限支持此权限的播放路径）访问此源 origin（协议 + 主机 + 端口）对应的 RFC1918 私有 IPv4 / IPv6 ULA 地址；
        不包括 localhost、回环或链路本地地址。此授权不适用于其他局域网 origin；如需访问，请单独添加对应源并手动授权。
        {sourceKind === 'live' && (
          <span className="mt-1 block">直播媒体仅限通过此授权获取的远程订阅中的同源频道；内嵌、手动添加或直接导入的频道不继承授权。</span>
        )}
        {origin && <span className="mt-1 block break-all">此源 origin：<code>{origin}</code></span>}
        {originChanged && <span className="mt-1 block text-amber-300">更换协议、主机或端口后，请先保存地址，再重新编辑授权。</span>}
      </p>
    </div>
  )
}

export function DyxiaRouteDiscoveryPanel({
  source,
  state,
  onRefresh,
  onSelect
}: {
  source: SourceConfig
  state?: RouteDiscoveryUiState
  onRefresh: (id: string) => void
  onSelect: (id: string, routeId: string) => void
}): JSX.Element {
  const routes = state?.result?.routes ?? []
  const fetchedAt = state?.result?.fetchedAt
  const fetchedAtLabel = typeof fetchedAt === 'number' && Number.isFinite(fetchedAt)
    ? new Date(fetchedAt).toLocaleString()
    : undefined

  return (
    <section className="mt-3 rounded-xl border border-amber-400/15 bg-amber-400/[0.035] p-3" aria-label={`电影侠线路发现 ${source.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[11.5px] font-medium text-amber-100">{DYXIA_CAPABILITY_SUMMARY}</p>
          <p className="mt-1 text-[10.5px] text-slate-500">
            {state?.result ? `发现 ${routes.length} 条线路` : '线路仅在手动刷新后查询'}
            {fetchedAtLabel && ` · 获取时间 ${fetchedAtLabel}`}
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={state?.loading}
          disabled={!source.enabled || Boolean(state?.selectingRouteId)}
          onClick={() => onRefresh(source.id)}
        >
          刷新线路
        </Button>
      </div>
      {!source.enabled && <p className="mt-2 text-[10.5px] text-slate-500">停用时不能刷新或选择线路。</p>}
      {source.preferredRouteId && source.routeLogic && (
        <p className="mt-2 break-all text-[10.5px] text-slate-400">
          当前线路：<span className="text-slate-300">{source.routeName ?? source.preferredRouteId}</span>
          <span className="ml-1 font-mono text-slate-500">{source.routeLogic}</span>
        </p>
      )}
      {!state?.result && source.preferredRouteId && (
        <p className="mt-2 break-all text-[10.5px] text-slate-400">
          已保存线路选择：<code className="font-mono">{source.preferredRouteId}</code>；需刷新重新发现后查看线路信息。
        </p>
      )}
      {state?.error && <p role="alert" className="mt-2 break-words text-[11px] text-red-300">发现失败：{state.error}</p>}
      {state?.result?.errors.map((item, index) => (
        <p key={`${item.source}-${index}`} className="mt-2 break-words text-[10.5px] text-amber-200/80">
          引导源错误（{item.source}）：{item.error}
        </p>
      ))}
      {state?.result && routes.length === 0 && !state.loading && (
        <p className="mt-2 text-[11px] text-slate-500">未发现线路</p>
      )}
      {routes.length > 0 && (
        <ul className="mt-2 space-y-2">
          {routes.map((route) => {
            const selected = source.preferredRouteId === route.id
            const selecting = state?.selectingRouteId === route.id
            return (
              <li key={route.id} className="rounded-lg bg-black/15 px-2.5 py-2 ring-1 ring-white/[0.05]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-[11.5px] font-medium text-slate-200">{route.name}</p>
                    <p className="mt-0.5 break-all font-mono text-[10px] text-slate-500">ID：{route.id}</p>
                    <p className="mt-1 break-all text-[10px] text-slate-400">逻辑：{route.logic}</p>
                    <p className="mt-0.5 break-all text-[10px] text-slate-400">缓存：{route.cache}</p>
                  </div>
                  {selected ? (
                    <span className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-300 ring-1 ring-emerald-500/20">
                      已选择
                    </span>
                  ) : (
                    <Button
                      variant="soft"
                      size="sm"
                      disabled={!source.enabled || Boolean(state?.loading || state?.selectingRouteId)}
                      loading={selecting}
                      onClick={() => onSelect(source.id, route.id)}
                    >
                      选择此线路
                    </Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export function SourceEditor({
  initial,
  onSave,
  onCancel
}: {
  initial?: SourceConfig
  onSave: (p: SourceEditorPayload) => Promise<void>
  onCancel: () => void
}): JSX.Element {
  const [provider, setProvider] = useState<'cms' | 'dyxia'>(initial?.provider ?? 'cms')
  const [name, setName] = useState(initial?.name ?? '')
  const [api, setApi] = useState(initial?.api ?? '')
  const [referer, setReferer] = useState(initial?.headers?.referer ?? '')
  const [userAgent, setUserAgent] = useState(initial?.headers?.userAgent ?? '')
  const [allowLocalNetwork, setAllowLocalNetwork] = useState(initial?.allowLocalNetwork === true)
  const [saving, setSaving] = useState(false)
  const toast = useAppStore((s) => s.toastShow)

  const invalid = provider === 'cms' && api.trim() !== '' && !/^https?:\/\//i.test(api.trim())

  return (
    <div className="space-y-3 pb-1">
      {initial ? (
        <Field label="源类型">
          <p className="rounded-xl bg-white/[0.025] px-3.5 py-2 text-[13px] text-slate-300 ring-1 ring-white/[0.06]">
            {provider === 'dyxia' ? '电影侠线路发现（实验）' : '苹果 CMS'}
          </p>
        </Field>
      ) : (
        <Field label="源类型">
          <select
            value={provider}
            onChange={(event) => setProvider(event.target.value === 'dyxia' ? 'dyxia' : 'cms')}
            className={inputClass}
          >
            <option value="cms">苹果 CMS</option>
            <option value="dyxia">电影侠线路发现（实验）</option>
          </select>
        </Field>
      )}
      <Field label="名称">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={provider === 'dyxia' ? '留空使用“电影侠线路发现”' : '留空自动取域名'} className={inputClass} />
      </Field>
      {provider === 'cms' ? (
        <>
          <Field label="API 地址 *">
            <input
              value={api}
              onChange={(e) => {
                const next = e.target.value
                if (sourceOrigin(next) !== sourceOrigin(api)) setAllowLocalNetwork(false)
                setApi(next)
              }}
              placeholder="https://example.com/api.php/provide/vod"
              className={inputClass}
            />
          </Field>
          <Field label="Referer（防盗链站点填站点首页）">
            <input value={referer} onChange={(e) => setReferer(e.target.value)} placeholder="https://example.com/" className={inputClass} />
          </Field>
          <Field label="User-Agent（可选，覆盖全局默认）">
            <input value={userAgent} onChange={(e) => setUserAgent(e.target.value)} placeholder="留空使用全局默认" className={inputClass} />
          </Field>
          <LocalNetworkPermission url={api} initialUrl={initial?.api} checked={allowLocalNetwork} onChange={setAllowLocalNetwork} />
          {invalid && <p className="text-[11px] text-red-400">地址需以 http(s):// 开头</p>}
        </>
      ) : (
        <p className="rounded-xl bg-amber-400/[0.06] px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-100/80">
          此源仅支持主动线路发现；选中线路后参与首页、关键词搜索、详情与播放。线路查询不会自动运行，可在源列表中手动刷新。
        </p>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="secondary" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button
          size="sm"
          loading={saving}
          disabled={provider === 'cms' && (!api.trim() || invalid)}
          onClick={async () => {
            setSaving(true)
            try {
              await onSave(buildSourceEditorPayload({ name, provider, api, referer, userAgent, allowLocalNetwork }))
            } catch (err) {
              toast(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'error')
            } finally {
              setSaving(false)
            }
          }}
        >
          保存
        </Button>
      </div>
    </div>
  )
}

export function LiveSourceEditor({
  initial,
  onSave,
  onCancel
}: {
  initial?: LiveSourceConfig
  onSave: (p: { name: string; url: string; allowLocalNetwork: boolean }) => Promise<void>
  onCancel: () => void
}): JSX.Element {
  const [name, setName] = useState(initial?.name ?? '')
  const [url, setUrl] = useState(initial?.url ?? '')
  const [allowLocalNetwork, setAllowLocalNetwork] = useState(initial?.allowLocalNetwork === true)
  const [saving, setSaving] = useState(false)
  const invalid = url.trim() !== '' && !/^https?:\/\//i.test(url.trim())

  return (
    <div className="space-y-3 pb-1">
      <Field label="M3U/M3U8 订阅地址 *">
        <input
          value={url}
          onChange={(e) => {
            const next = e.target.value
            if (sourceOrigin(next) !== sourceOrigin(url)) setAllowLocalNetwork(false)
            setUrl(next)
          }}
          placeholder="https://example.com/iptv.m3u"
          className={inputClass}
        />
      </Field>
      <Field label="名称">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="留空自动取域名" className={inputClass} />
      </Field>
      <LocalNetworkPermission sourceKind="live" url={url} initialUrl={initial?.url} checked={allowLocalNetwork} onChange={setAllowLocalNetwork} />
      {invalid && <p className="text-[11px] text-red-400">地址需以 http(s):// 开头</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="secondary" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button
          size="sm"
          loading={saving}
          disabled={!url.trim() || invalid}
          onClick={async () => {
            setSaving(true)
            try {
              await onSave({ name, url, allowLocalNetwork })
            } finally {
              setSaving(false)
            }
          }}
        >
          保存
        </Button>
      </div>
    </div>
  )
}

export function ImportPanel({ onImported }: { onImported: () => Promise<void> }): JSX.Element {
  const toast = useAppStore((s) => s.toastShow)
  const [mode, setMode] = useState<'url' | 'text'>('url')
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [importing, setImporting] = useState(false)
  const [summary, setSummary] = useState('')

  const doImport = async (): Promise<void> => {
    setImporting(true)
    setSummary('')
    try {
      const result = (await window.libretv.subscription.import(
        mode === 'url' ? { url: url.trim() } : { text }
      )) as { addedSources: unknown[]; addedLiveSources: unknown[]; skipped: number }
      setSummary(
        `导入完成：新增点播源 ${result.addedSources.length} 个，直播源 ${result.addedLiveSources.length} 个，跳过 ${result.skipped} 个`
      )
      toast('导入完成', 'success')
      await onImported()
    } catch (err) {
      toast(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="max-w-3xl rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.04] to-white/[0.015] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
      <p className="text-[12.5px] leading-relaxed text-slate-400">
        支持导入 TVBox 配置 JSON、LibreTV-SourceList JSON、纯数组，以及 M3U/M3U8 直播列表。导入内容按地址自动去重。
        导入内容不会自动授予局域网访问权限；请在源编辑中手动勾选。
      </p>
      <div className="mt-3.5 flex gap-1.5">
        {(
          [
            ['url', '从订阅地址导入'],
            ['text', '粘贴内容导入']
          ] as Array<['url' | 'text', string]>
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setMode(key)}
            className={cx(
              'rounded-full px-3.5 py-1.5 text-xs font-medium transition',
              mode === key
                ? 'bg-accent/20 text-white ring-1 ring-accent/35'
                : 'bg-white/[0.04] text-slate-400 hover:text-slate-200'
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-3.5">
        {mode === 'url' ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/tvbox.json 或 https://example.com/iptv.m3u"
              className={inputClass}
            />
            <Button size="md" loading={importing} disabled={!url.trim()} onClick={() => void doImport()} className="shrink-0">
              导入
            </Button>
          </div>
        ) : (
          <>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={10}
              placeholder="粘贴 TVBox / LibreTV 订阅 JSON，或 M3U 直播列表内容…"
              className="w-full rounded-xl bg-white/[0.04] px-3.5 py-2.5 font-mono text-[12px] text-slate-200 ring-1 ring-white/[0.08] placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
            <div className="mt-2.5 flex justify-end">
              <Button size="sm" loading={importing} disabled={!text.trim()} onClick={() => void doImport()}>
                导入
              </Button>
            </div>
          </>
        )}
      </div>
      {summary && (
        <p className="mt-3.5 rounded-xl bg-emerald-500/10 px-3.5 py-2.5 text-[12.5px] text-emerald-300 ring-1 ring-emerald-500/25">
          {summary}
        </p>
      )}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <label className="block">
      <span className="mb-1 block text-[11.5px] text-slate-500">{label}</span>
      {children}
    </label>
  )
}
