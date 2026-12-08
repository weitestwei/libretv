import type { SearchPageRequest, SearchPageResponse, SearchProgress, SearchSnapshot } from '@shared/search'

interface SearchApi {
  searchPage: (request: SearchPageRequest) => Promise<unknown>
  onSearchProgress: (listener: (progress: SearchProgress) => void) => () => void
  cancelSearch: (requestId: string) => Promise<unknown>
}

export interface SearchRequest {
  promise: Promise<SearchPageResponse>
  cancel: () => void
}

let sequence = 0

/** 监听先于 invoke；取消后立刻释放页面等待，并屏蔽旧宿主可能迟到的进度。 */
export function requestSearchPage(
  api: SearchApi, keyword: string, page: number, onProgress: (snapshot: SearchSnapshot) => void
): SearchRequest {
  const requestId = `search-${Date.now().toString(36)}-${++sequence}`
  let closed = false
  let unsubscribe = (): void => undefined
  let rejectCancelled!: (error: Error) => void
  const cancelled = new Promise<never>((_resolve, reject) => { rejectCancelled = reject })
  unsubscribe = api.onSearchProgress((progress) => {
    if (closed || progress.requestId !== requestId || progress.response.keyword !== keyword || progress.response.page !== page) return
    onProgress(progress)
  })
  const stopListening = (): void => {
    const remove = unsubscribe
    unsubscribe = () => undefined
    remove()
  }
  let work: Promise<unknown>
  try { work = api.searchPage({ keyword, page, requestId }) }
  catch (error) { work = Promise.reject(error) }
  const promise = Promise.race([work, cancelled]).then((value) => value as SearchPageResponse).finally(() => {
    closed = true
    stopListening()
  })
  return {
    promise,
    cancel: () => {
      if (closed) return
      closed = true
      stopListening()
      rejectCancelled(Object.assign(new Error('搜索已取消'), { name: 'AbortError' }))
      // 桥已关闭/页面离开时的取消失败不应产生额外提示。
      try { void api.cancelSearch(requestId).catch(() => undefined) } catch { /* transport closed */ }
    }
  }
}
