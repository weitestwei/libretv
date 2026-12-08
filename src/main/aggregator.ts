import type { AggregatedItem, SourceSearchResult } from '@shared/types'
import { normalizeTitle } from '@shared/vod'

export { normalizeTitle }

/** 多源结果聚合：同名合并为一个卡片，来源可切换 */
export function aggregateResults(results: SourceSearchResult[]): AggregatedItem[] {
  const map = new Map<string, AggregatedItem>()
  for (const result of results) {
    for (const vod of result.items) {
      const key = normalizeTitle(String(vod.vod_name ?? ''))
      if (!key) continue
      let item = map.get(key)
      if (!item) {
        item = {
          key,
          name: String(vod.vod_name ?? ''),
          year: vod.vod_year ? String(vod.vod_year) : undefined,
          pic: pickPic(vod.vod_pic),
          typeName: vod.type_name ? String(vod.type_name) : undefined,
          remarks: vod.vod_remarks ? String(vod.vod_remarks) : undefined,
          sources: []
        }
        map.set(key, item)
      } else {
        if (!item.pic) item.pic = pickPic(vod.vod_pic)
        if (!item.year && vod.vod_year) item.year = String(vod.vod_year)
        if (!item.remarks && vod.vod_remarks) item.remarks = String(vod.vod_remarks)
      }
      // 同一源内同名去重（只保留第一个）
      if (!item.sources.some((s) => s.sourceId === result.sourceId)) {
        item.sources.push({
          sourceId: result.sourceId,
          sourceName: result.sourceName,
          api: result.api,
          vod
        })
      }
    }
  }
  return [...map.values()]
}

function pickPic(pic: unknown): string | undefined {
  if (typeof pic !== 'string' || !pic.trim()) return undefined
  const trimmed = pic.trim()
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  return trimmed
}
