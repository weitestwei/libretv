import { paletteIndexFor } from '../catalog'
import type { MusicQuality, MusicTrack } from '../types'
import { extFromUrl, normalizeExt, qualityFrom } from './quality'
import { cleanText, errorMessage, isAbortError, throwIfAborted } from './text'
import { appendQueryParams, createDefaultRequester, parseLooseJson, requestText } from './request'
import type {
  LyricOptions,
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions,
  SourceRequester
} from './types'

const SEARCH_URL = 'https://search.5sing.kugou.com/home/json'
const URL_API = 'https://mobileapi.5sing.kugou.com/song/getSongUrl'
const INFO_API = 'https://mobileapi.5sing.kugou.com/song/newget'
const HEADERS = { Referer: 'https://5sing.kugou.com/' }

export const FIVESING_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'fivesing',
  name: '5sing 原创音乐',
  short: '5sing',
  accent: '#8d6bd8',
  defaultEnabled: true,
  supportsLossless: false,
  canDownload: false,
  note: '原创/翻唱/伴奏，无需登录；音质以 UP 主上传为准',
  homepage: 'https://5sing.kugou.com'
}

interface FiveSingRawItem {
  songId?: string | number
  typeEname?: string
  typeName?: string
  songName?: string
  singer?: string
  duration?: number | string
  durations?: number | string
  ext?: string
  cover?: string
  songPic?: string
}

function idsOf(track: MusicTrack): { songId: string; songType: string } {
  const fromMetaId = String(track.providerMeta?.songId ?? '').trim()
  const fromProvider = String(track.providerId ?? '').split(':')
  const rawPid = String(track.providerId ?? '')
  const colonIdx = rawPid.indexOf(':')
  const songId =
    fromMetaId ||
    (colonIdx > 0 ? rawPid.slice(0, colonIdx) : rawPid || track.id.replace(/^fivesing-/, '').split(':')[0])
  const songType = String(
    track.providerMeta?.songType ??
      (colonIdx > 0 ? rawPid.slice(colonIdx + 1) : fromProvider[1]) ??
      'yc'
  ) || 'yc'
  return { songId, songType }
}

function mapFiveSingItem(item: FiveSingRawItem): MusicTrack | null {
  if (!item || typeof item !== 'object' || item.songId === undefined || item.songId === null || item.songId === '') {
    return null
  }
  const songId = String(item.songId)
  const songType = String(item.typeEname || 'yc')
  const providerId = `${songId}:${songType}`
  const id = `fivesing-${providerId}`
  const ext = String(item.ext || 'mp3').toLowerCase()
  const quality: MusicQuality = ['mp3', 'flac', 'wav'].includes(ext) ? '320k' : '128k'
  const duration = Number(item.duration ?? item.durations)
  const coverRaw = String(item.cover || item.songPic || '').trim()
  const cover = coverRaw.startsWith('http') ? coverRaw : undefined

  return {
    id,
    title: cleanText(item.songName, '未知曲目'),
    artist: cleanText(item.singer, '未知歌手'),
    album: cleanText(item.typeName, '') || undefined,
    duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
    cover,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'fivesing',
    providerId,
    downloadable: false,
    externalUrl: `https://5sing.kugou.com/${encodeURIComponent(songType)}/${encodeURIComponent(songId)}.html`,
    quality,
    bitrate: quality === '320k' ? 320 : 128,
    providerMeta: { songId, songType, typeName: item.typeName ? String(item.typeName) : '' },
    tags: [quality === '320k' ? '320K' : '128K', '5sing'],
    builtin: false,
    addedAt: Date.now()
  }
}

function createFiveSingAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: FIVESING_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const url = appendQueryParams(SEARCH_URL, {
        keyword: kw,
        sort: 1,
        page: 1,
        filter: 0,
        type: 0
      })
      const text = await requestText(
        requester,
        { url, method: 'GET', headers: { ...HEADERS }, timeoutMs: 10_000 },
        { signal: options.signal, timeoutMs: 10_000 }
      )
      const payload = parseLooseJson(text) as { list?: FiveSingRawItem[] } | null
      const items = Array.isArray(payload?.list) ? payload.list.slice(0, limit) : []
      return items
        .map(mapFiveSingItem)
        .filter((track): track is MusicTrack => Boolean(track))
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      const { songId, songType } = idsOf(track)
      if (!songId) throw new Error('5sing 缺少 songId')
      const url = appendQueryParams(URL_API, { songid: songId, songtype: songType })
      let payload: { data?: Record<string, unknown> } | null
      try {
        const text = await requestText(
          requester,
          { url, method: 'GET', headers: { ...HEADERS }, timeoutMs: 10_000 },
          { signal: options.signal, timeoutMs: 10_000 }
        )
        payload = parseLooseJson(text) as typeof payload
      } catch (error) {
        throwIfAborted(options.signal)
        if (isAbortError(error)) throw error
        throw new Error(`5sing 解析失败：${errorMessage(error)}`)
      }
      const data = payload?.data
      if (!data || typeof data !== 'object') {
        throw new Error('5sing 没有返回可用的下载地址')
      }

      const tiers: Array<[string, string]> = [
        ['squrl', '320k'],
        ['hqurl', '320k'],
        ['lqurl', '128k']
      ]
      for (const [key, fallbackQuality] of tiers) {
        // 主字段非 http 时继续尝试同档位 *_backup，再降到下一档
        const candidates = [data[key], data[`${key}_backup`]]
        const chosen = candidates.find(
          (value): value is string => typeof value === 'string' && value.startsWith('http')
        )
        if (!chosen) continue
        const prefix = key.slice(0, -3) // 'sq' | 'hq' | 'lq'（去掉 'url'）
        const extField = data[`${prefix}ext`]
        const ext = normalizeExt(
          (extField ? String(extField) : extFromUrl(chosen, 'mp3')).toLowerCase() || 'mp3'
        )
        const bitrate = key === 'lqurl' ? 128 : 320
        const computedQuality = qualityFrom(ext, bitrate)
        const quality = computedQuality === 'unknown' ? (fallbackQuality as MusicQuality) : computedQuality
        const size = Number(data[`${prefix}size`])
        return {
          url: chosen,
          ext,
          bitrate,
          quality,
          size: Number.isFinite(size) && size > 0 ? size : undefined,
          duration: track.duration || undefined,
          cover: track.cover,
          title: track.title,
          headers: { Referer: 'https://5sing.kugou.com/' }
        }
      }
      throw new Error('5sing 这首没有公开下载地址')
    },

    async lyrics(track: MusicTrack, options: LyricOptions = {}): Promise<string> {
      const { songId, songType } = idsOf(track)
      if (!songId) return ''
      try {
        const url = appendQueryParams(INFO_API, {
          songid: songId,
          songtype: songType,
          songfields: '',
          userfields: ''
        })
        const text = await requestText(
          requester,
          { url, method: 'GET', headers: { ...HEADERS }, timeoutMs: 10_000 },
          { signal: options.signal, timeoutMs: 10_000 }
        )
        const payload = parseLooseJson(text) as { data?: { dynamicWords?: string } } | null
        return String(payload?.data?.dynamicWords || '').replace(/\r/g, '').trim()
      } catch (error) {
        throwIfAborted(options.signal)
        if (isAbortError(error)) throw error
        return ''
      }
    }
  }
}

export function createFiveSingSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createFiveSingAdapter(deps)
}
