import { paletteIndexFor } from '../catalog'
import { fetchNeteaseLyric, searchNetease } from '../online'
import type { MusicQuality, MusicTrack } from '../types'
import { qualityFrom, qualityTags, extFromUrl, normalizeExt, LOSSLESS_EXTS } from './quality'
import { cleanText, errorMessage, isAbortError, throwIfAborted } from './text'
import { appendQueryParams, createDefaultRequester, requestJson } from './request'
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

const SEARCH_API = 'https://music.163.com/api/cloudsearch/pc'
const PLAYER_API = 'https://music.163.com/api/song/enhance/player/url/v1'
const LYRIC_API = 'https://music.163.com/api/song/lyric'
const METING_URL_API = 'https://met.liiiu.cn/meting/api'
const HEADERS = { Referer: 'https://music.163.com/', Accept: 'application/json' }

export const NETEASE_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'netease',
  name: '网易云音乐',
  short: '网易云',
  accent: '#e05252',
  defaultEnabled: true,
  supportsLossless: true,
  canDownload: false,
  note: '官方公开搜索/播放接口，未登录多为 320K 与 128K；支持歌词',
  homepage: 'https://music.163.com'
}

export interface NeteaseDeps extends ProviderDeps {
  /** 可替换的 Meting 搜索兜底（默认 online.ts 的 searchNetease）。 */
  searchFallback?: (keyword: string, options?: { signal?: AbortSignal }) => Promise<MusicTrack[]>
  /** 可替换的歌词兜底（默认 online.ts 的 fetchNeteaseLyric）。 */
  lyricFallback?: (songId: string, options?: { signal?: AbortSignal }) => Promise<string>
}

interface NeteaseSongRaw {
  id?: string | number
  name?: string
  dt?: number
  fee?: number
  ar?: Array<{ name?: string }>
  al?: { name?: string; picUrl?: string }
  privilege?: { maxbr?: number }
}

export function mapNeteaseOfficialSong(song: NeteaseSongRaw): MusicTrack | null {
  if (!song || typeof song !== 'object' || song.id === undefined || song.id === null || song.id === '') {
    return null
  }
  const songId = String(song.id)
  const id = `netease-${songId}`
  const artists = (Array.isArray(song.ar) ? song.ar : [])
    .map((item) => (item && item.name ? String(item.name) : ''))
    .filter(Boolean)
  const albumObj = song.al ?? {}
  let cover = albumObj.picUrl ? String(albumObj.picUrl).trim() : ''
  if (cover) {
    if (cover.startsWith('http://')) cover = `https://${cover.slice(7)}`
    if (!cover.includes('?')) cover += '?param=240y240'
  }
  const maxbr = Math.max(0, Number(song.privilege?.maxbr) || 0)
  const quality: MusicQuality = maxbr >= 999000 ? 'flac' : maxbr >= 320000 ? '320k' : '128k'
  const bitrate = maxbr > 0 ? (maxbr >= 999000 ? undefined : Math.round(maxbr / 1000)) : undefined

  return {
    id,
    title: cleanText(song.name, '未知曲目'),
    artist: artists.join(' / ') || '未知歌手',
    album: cleanText(albumObj.name, '') || undefined,
    duration: Math.max(0, Math.floor((Number(song.dt) || 0) / 1000)),
    cover: cover || undefined,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'netease',
    providerId: songId,
    downloadable: false,
    externalUrl: `https://music.163.com/#/song?id=${encodeURIComponent(songId)}`,
    quality,
    bitrate,
    providerMeta: { maxbr, fee: Number(song.fee) || 0 },
    tags: [...qualityTags(quality), '网易云'],
    builtin: false,
    addedAt: Date.now()
  }
}

function normalizeNeteaseFallbackTrack(track: MusicTrack): MusicTrack {
  const songId = String(track.providerId || track.id.replace(/^netease-/, ''))
  return {
    ...track,
    id: track.id.startsWith('netease-') ? track.id : `netease-${songId}`,
    provider: 'netease',
    providerId: songId,
    downloadable: false,
    quality: track.quality ?? 'unknown',
    externalUrl: track.externalUrl || `https://music.163.com/#/song?id=${encodeURIComponent(songId)}`
  }
}

function songIdOf(track: MusicTrack): string {
  return String(track.providerId || track.providerMeta?.songId || track.id.replace(/^netease-/, '')).trim()
}

function createNeteaseAdapter(deps: NeteaseDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: NETEASE_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const signal = options.signal
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      throwIfAborted(signal)

      try {
        const payload = await requestJson<{
          code?: number
          result?: { songs?: NeteaseSongRaw[] }
        }>(
          requester,
          {
            url: SEARCH_API,
            method: 'POST',
            headers: HEADERS,
            form: { s: kw, type: 1, limit, offset: 0 },
            timeoutMs: 10_000
          },
          { signal, timeoutMs: 10_000 }
        )
        const songs = Array.isArray(payload?.result?.songs) ? payload.result!.songs! : []
        if ((payload?.code === undefined || payload.code === 200) && songs.length > 0) {
          const tracks = songs
            .map(mapNeteaseOfficialSong)
            .filter((track): track is MusicTrack => Boolean(track))
            .slice(0, limit)
          if (tracks.length > 0) return tracks
        }
      } catch (error) {
        throwIfAborted(signal)
        if (isAbortError(error)) throw error
        // 官方接口失败时回退到公共 Meting 节点
      }

      throwIfAborted(signal)
      const fallbackSearch =
        deps.searchFallback ??
        ((q: string, opts?: { signal?: AbortSignal }) => searchNetease(q, { signal: opts?.signal }))
      const fallbackTracks = await fallbackSearch(kw, { signal })
      throwIfAborted(signal)
      return (Array.isArray(fallbackTracks) ? fallbackTracks : [])
        .filter(Boolean)
        .slice(0, limit)
        .map(normalizeNeteaseFallbackTrack)
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      const songId = songIdOf(track)
      if (!songId) throw new Error('网易云缺少曲目 ID')
      const signal = options.signal
      throwIfAborted(signal)

      try {
        const idsJson = JSON.stringify([/^\d+$/.test(songId) ? Number(songId) : songId])
        const url = appendQueryParams(PLAYER_API, {
          ids: idsJson,
          level: 'exhigh',
          encodeType: 'mp3'
        })
        const payload = await requestJson<{
          data?: Array<{
            url?: string
            br?: number
            size?: number
            time?: number
            type?: string
            encodeType?: string
          }>
        }>(
          requester,
          {
            url,
            method: 'POST',
            headers: HEADERS,
            form: { ids: idsJson, level: 'exhigh', encodeType: 'mp3' },
            timeoutMs: 10_000
          },
          { signal, timeoutMs: 10_000 }
        )
        const item = Array.isArray(payload?.data) ? payload.data[0] : undefined
        const playUrl = String(item?.url || '')
        if (item && playUrl.startsWith('http')) {
          const br = Number(item.br) || 0
          const ext = extFromUrl(playUrl, item.encodeType || 'mp3')
          const bitrate = br > 0 ? Math.round(br / 1000) : undefined
          let quality: MusicQuality = 'unknown'
          if (LOSSLESS_EXTS.has(ext) || br >= 900000) quality = 'flac'
          else if (bitrate !== undefined) {
            const fromRate = qualityFrom(ext, bitrate)
            quality = fromRate !== 'unknown' ? fromRate : track.quality ?? '128k'
          } else {
            quality = track.quality && track.quality !== 'unknown' ? track.quality : '128k'
          }
          return {
            url: playUrl,
            ext: normalizeExt(ext),
            quality,
            bitrate,
            size: Number(item.size) > 0 ? Number(item.size) : undefined,
            duration: Number(item.time) > 0 ? Math.round(Number(item.time) / 1000) : track.duration || undefined,
            cover: track.cover,
            title: track.title,
            headers: { Referer: 'https://music.163.com/' }
          }
        }
      } catch (error) {
        throwIfAborted(signal)
        if (isAbortError(error)) throw error
      }

      const fallbackUrl =
        track.url && track.url.startsWith('http')
          ? track.url
          : `${METING_URL_API}?server=netease&type=url&id=${encodeURIComponent(songId)}`
      const ext = extFromUrl(fallbackUrl, 'mp3')
      return {
        url: fallbackUrl,
        ext,
        quality: track.quality && track.quality !== 'unknown' ? track.quality : '128k',
        bitrate: track.bitrate,
        duration: track.duration || undefined,
        cover: track.cover,
        title: track.title,
        headers: { Referer: 'https://music.163.com/' }
      }
    },

    async lyrics(track: MusicTrack, options: LyricOptions = {}): Promise<string> {
      const songId = songIdOf(track)
      if (!songId) return ''
      const signal = options.signal
      throwIfAborted(signal)

      try {
        const lyricFallback =
          deps.lyricFallback ??
          ((id: string, opts?: { signal?: AbortSignal }) =>
            fetchNeteaseLyric(id, { signal: opts?.signal, timeout: 8000 }))
        const lrc = await lyricFallback(songId, { signal })
        throwIfAborted(signal)
        if (lrc && lrc.trim()) return lrc.replace(/\r/g, '').trim()
      } catch (error) {
        throwIfAborted(signal)
        if (isAbortError(error)) throw error
      }

      try {
        const payload = await requestJson<{ lrc?: { lyric?: string } }>(
          requester,
          {
            url: appendQueryParams(LYRIC_API, { id: songId, lv: 1, kv: 1, tv: -1 }),
            method: 'GET',
            headers: HEADERS,
            timeoutMs: 10_000
          },
          { signal, timeoutMs: 10_000 }
        )
        const lrc = String(payload?.lrc?.lyric || '').replace(/\r/g, '').trim()
        return lrc
      } catch (error) {
        throwIfAborted(signal)
        if (isAbortError(error)) throw error
        return ''
      }
    }
  }
}

export function createNeteaseSourceAdapter(deps: NeteaseDeps = {}): MusicSourceAdapter {
  try {
    return createNeteaseAdapter(deps)
  } catch (error) {
    throw new Error(`初始化网易云适配器失败：${errorMessage(error)}`)
  }
}
