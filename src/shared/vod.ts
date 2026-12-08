/**
 * 跨进程共用的纯函数：URL 处理 + 苹果CMS 播放信息解析。
 * 主进程（cms.ts）与渲染进程（详情页/播放页）都从这里引用，保证行为一致。
 */
import type { Episode, PlayLine, VodItem } from './types'

/** 去掉 API 地址上的 ac/wd/pg/ids 等参数，留下基础地址 */
export function baseApi(api: string): string {
  try {
    const u = new URL(api.trim())
    for (const key of ['ac', 'wd', 'pg', 'ids', 't', 'h', 'pg']) {
      u.searchParams.delete(key)
    }
    return u.toString().replace(/\/+$/, '')
  } catch {
    return api.trim()
  }
}

/** 从 API 地址推导站点 Referer */
export function refererFromApi(api: string): string | undefined {
  try {
    const u = new URL(api.trim())
    return `${u.origin}/`
  } catch {
    return undefined
  }
}

/** 处理协议相对地址（//cdn.xxx/a.m3u8）等异常形式 */
export function normalizePlayUrl(url: string | undefined, apiBase: string): string {
  const trimmed = (url ?? '').trim()
  if (trimmed.startsWith('//')) {
    const scheme = apiBase.startsWith('http://') ? 'http:' : 'https:'
    return `${scheme}${trimmed}`
  }
  return trimmed
}

/**
 * 解析苹果CMS 播放信息：
 * - vod_play_from: 线路名以 `$$$` 分隔
 * - vod_play_url:  每线路内 集名$地址 以 `#` 分隔，线路之间同样 `$$$` 分隔
 */
export function parsePlaySources(vod: VodItem, apiBase = ''): PlayLine[] {
  const froms = String(vod.vod_play_from ?? '').split('$$$')
  const urls = String(vod.vod_play_url ?? '').split('$$$')
  const lines: PlayLine[] = []

  const count = Math.max(froms.length, urls.length)
  for (let i = 0; i < count; i++) {
    const lineName = (froms[i] ?? '').trim() || `线路${i + 1}`
    const chunk = (urls[i] ?? '').trim()
    if (!chunk) continue
    const episodes = chunk
      .split('#')
      .map((seg) => seg.trim())
      .filter(Boolean)
      .map((seg, idx) => {
        const dollar = seg.indexOf('$')
        if (dollar === -1) {
          return { name: defaultEpisodeName(idx), url: normalizePlayUrl(seg, apiBase) }
        }
        const name = seg.slice(0, dollar).trim()
        const url = seg.slice(dollar + 1).trim()
        return { name: name || defaultEpisodeName(idx), url: normalizePlayUrl(url, apiBase) }
      })
      .filter((e: Episode) => !!e.url)
    if (episodes.length > 0) lines.push({ name: lineName, episodes })
  }
  return lines
}

function defaultEpisodeName(index: number): string {
  return `第${index + 1}集`
}

/** 判断直播/视频地址类型 */
export function liveKind(url: string): 'flv' | 'hls' | 'other' {
  if (/\.flv(\?|$)/i.test(url)) return 'flv'
  if (/\.m3u8?(\?|$)/i.test(url) || /mpegurl/i.test(url)) return 'hls'
  return 'other'
}

/** 标题归一化，用于跨源聚合：去括号内容、全角转半角、去符号空格、去季数后缀 */
export function normalizeTitle(name: string): string {
  if (!name) return ''
  let s = name.normalize('NFKC')
  // 去掉各类括号及其内容（【预告】【国语】等标记不影响主体识别）
  s = s.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, '')
  // 去掉季/部等序号后缀，避免「某某 第一季」与「某某」分裂
  s = s.replace(/第[一二三四五六七八九十百零\d]+[季部篇]/g, '')
  // 去符号、空格
  s = s.replace(/[\s\u3000·・:：\-—_!！?？,，.。'"“”‘’|丨~～]+/g, '')
  return s.toLowerCase()
}
