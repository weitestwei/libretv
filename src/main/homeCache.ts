import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppSettings, HomeResponse, SourceConfig } from '@shared/types'
import { homeCatalog } from './catalog'
import { catalogSourceKey } from './catalogSourceKey'

/** 首页快照最多保留 24 小时；10 分钟内视为新鲜，不再后台刷新 */
const MAX_AGE = 24 * 60 * 60 * 1000
const FRESH_AGE = 10 * 60 * 1000

interface Snapshot {
  key: string
  savedAt: number
  data: HomeResponse
}

function cachePath(): string {
  return join(app.getPath('userData'), 'home-cache.json')
}

/** 单个快照文件只接受当前源身份的请求；clear 或源身份切换都会退休旧 writer。 */
let snapshotGeneration = 0
let activeSnapshotKey: string | undefined

function activateSnapshot(key: string): number {
  if (key !== activeSnapshotKey) {
    activeSnapshotKey = key
    snapshotGeneration++
  }
  return snapshotGeneration
}

function readSnapshot(): Snapshot | null {
  try {
    if (!existsSync(cachePath())) return null
    const parsed = JSON.parse(readFileSync(cachePath(), 'utf-8')) as Partial<Snapshot>
    if (!parsed.key || !parsed.data || typeof parsed.savedAt !== 'number') return null
    if (!Array.isArray((parsed.data as HomeResponse).rows)) return null
    return parsed as Snapshot
  } catch {
    return null
  }
}

/** 读取持久化首页快照；源集合不匹配、过期或空快照时返回 null */
export function loadHomeSnapshot(
  sources: SourceConfig[],
  settings: Pick<AppSettings, 'defaultUserAgent'>
): HomeResponse | null {
  const key = catalogSourceKey(sources, settings.defaultUserAgent)
  activateSnapshot(key)
  const snap = readSnapshot()
  if (!snap || snap.key !== key) return null
  if (homeItemCount(snap.data) === 0) return null
  const age = Date.now() - snap.savedAt
  if (age > MAX_AGE) return null
  return {
    ...snap.data,
    cached: true,
    ...(age > FRESH_AGE ? { stale: true } : {})
  }
}

export function clearHomeSnapshot(): void {
  snapshotGeneration++
  activeSnapshotKey = undefined
  try {
    if (existsSync(cachePath())) unlinkSync(cachePath())
  } catch {
    /* ignore */
  }
}

function homeItemCount(data: HomeResponse): number {
  return Array.isArray(data.rows) ? data.rows.reduce((sum, row) => sum + (row.items?.length ?? 0), 0) : 0
}

function saveSnapshot(key: string, generation: number, data: HomeResponse): void {
  if (generation !== snapshotGeneration || key !== activeSnapshotKey || homeItemCount(data) === 0) return
  try {
    const target = cachePath()
    mkdirSync(dirname(target), { recursive: true })
    const tmp = `${target}.tmp`
    const payload: Snapshot = {
      key,
      savedAt: Date.now(),
      data: { ...data, cached: false, stale: undefined }
    }
    writeFileSync(tmp, JSON.stringify(payload), 'utf-8')
    renameSync(tmp, target)
  } catch {
    /* 缓存写失败不影响主流程 */
  }
}

/** 首页读取：优先返回上次启动的快照，force 时强制回源并刷新快照 */
export async function getHome(
  settings: AppSettings,
  sources: SourceConfig[],
  force = false
): Promise<HomeResponse> {
  const key = catalogSourceKey(sources, settings.defaultUserAgent)
  const generation = activateSnapshot(key)
  if (!force) {
    const snapshot = loadHomeSnapshot(sources, settings)
    if (snapshot) return snapshot
  }
  const fresh = await homeCatalog(settings, sources, force)
  saveSnapshot(key, generation, fresh)
  return fresh
}

/** 启动预热：快照较旧时提前回源，和窗口启动重叠 */
export function warmHome(settings: AppSettings, sources: SourceConfig[]): void {
  const key = catalogSourceKey(sources, settings.defaultUserAgent)
  const generation = activateSnapshot(key)
  if (sources.length === 0) return
  const snap = readSnapshot()
  if (snap && snap.key === key && homeItemCount(snap.data) > 0 && Date.now() - snap.savedAt < FRESH_AGE) return
  void homeCatalog(settings, sources, true)
    .then((fresh) => saveSnapshot(key, generation, fresh))
    .catch(() => undefined)
}
