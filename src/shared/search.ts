import type { SearchResponse } from './types'

/** 搜索快照始终是当前页累计结果，不能把连续快照当成新页追加。 */
export interface SearchPageResponse extends SearchResponse {
  hasMore: boolean
}

export interface SearchSnapshot {
  response: SearchPageResponse
  completedSources: number
  totalSources: number
  done: boolean
}

export interface SearchProgress extends SearchSnapshot {
  requestId: string
}

export interface SearchPageRequest {
  keyword: string
  page?: number
  requestId?: string
}
