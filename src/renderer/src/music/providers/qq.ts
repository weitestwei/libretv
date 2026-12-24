import { paletteIndexFor } from '../catalog'
import type { MusicQuality, MusicTrack } from '../types'
import { extFromUrl, qualityFrom, qualityTags } from './quality'
import { cleanText, isAbortError, throwIfAborted } from './text'
import {
  appendQueryParams,
  createDefaultRequester,
  decodeHtmlEntities,
  parseLooseJson,
  requestText
} from './request'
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

const SEARCH_URL = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp'
const VKEY_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const LYRIC_URL = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
const HEADERS = { Referer: 'https://y.qq.com/' }

export const QQ_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'qq',
  name: 'QQ 音乐',
  short: 'QQ',
  accent: '#3ba55d',
  defaultEnabled: false,
  supportsLossless: true,
  canDownload: false,
  note: '搜索/歌词可用；未登录仅部分免费曲目能取到直链',
  homepage: 'https://y.qq.com'
}

interface QQSongRaw {
  songmid?: string
  songname?: string
  title?: string
  singer?: Array<{ name?: string }>
  albummid?: string
  albumname?: string
  interval?: number
  sizeflac?: number
  sizehires?: number
  size320?: number
}

function mapQQSong(song: QQSongRaw): MusicTrack | null {
  if (!song || typeof song !== 'object' || !song.songmid) return null
  const mid = String(song.songmid)
  const id = `qq-${mid}`
  const singers = (Array.isArray(song.singer) ? song.singer : [])
    .map((item) => (item && item.name ? String(item.name) : ''))
    .filter(Boolean)
  const albumMid = String(song.albummid || '')
  const size320 = Number(song.size320) || 0
  const sizeLossless = (Number(song.sizeflac) || 0) + (Number(song.sizehires) || 0)
  const quality: MusicQuality =
    sizeLossless > 0 ? 'flac' : size320 > 0 ? '320k' : '128k'

  return {
    id,
    title: cleanText(song.songname || song.title, '未知曲目'),
    artist: singers.map((name) => cleanText(name)).filter(Boolean).join(' / ') || '未知歌手',
    album: cleanText(song.albumname, '') || undefined,
    duration: Math.max(0, Math.floor(Number(song.interval) || 0)),
    cover: albumMid
      ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg`
      : undefined,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'qq',
    providerId: mid,
    downloadable: false,
    externalUrl: `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(mid)}`,
    quality,
    bitrate: quality === 'flac' ? undefined : quality === '320k' ? 320 : 128,
    providerMeta: { mid, albummid: albumMid },
    tags: [...qualityTags(quality), 'QQ音乐'],
    builtin: false,
    addedAt: Date.now()
  }
}

async function requestQQVkey(
  requester: SourceRequester,
  mid: string,
  filename: string,
  ext: string,
  bitrate: number,
  signal?: AbortSignal
): Promise<ResolvedAudio | null> {
  const payload = {
    req_0: {
      module: 'vkey.GetVkeyServer',
      method: 'CgiGetVkey',
      param: {
        guid: '10000',
        songmid: [mid],
        songtype: [0],
        uin: '0',
        loginflag: 1,
        platform: '20',
        filename: [filename]
      }
    }
  }
  try {
    const url = appendQueryParams(VKEY_URL, {
      format: 'json',
      data: JSON.stringify(payload)
    })
    const text = await requestText(
      requester,
      {
        url,
        method: 'GET',
        headers: { ...HEADERS },
        timeoutMs: 10_000
      },
      { signal, timeoutMs: 10_000 }
    )
    const data = parseLooseJson(text) as {
      req_0?: {
        data?: {
          midurlinfo?: Array<{ purl?: string; size?: number }>
          sip?: string[]
        }
      }
    } | null
    const info = data?.req_0?.data?.midurlinfo?.[0]
    let purl = String(info?.purl || '')
    if (!purl.startsWith('http://') && !purl.startsWith('https://') && purl) {
      const sip = data?.req_0?.data?.sip?.[0] || ''
      purl = `${String(sip).replace(/\/+$/, '')}/${purl.replace(/^\/+/, '')}`
    }
    if (!purl.startsWith('http://') && !purl.startsWith('https://')) return null
    const resolvedExt = ext || extFromUrl(purl, 'mp3')
    const quality = qualityFrom(resolvedExt, bitrate)
    return {
      url: purl,
      ext: resolvedExt,
      bitrate,
      quality: quality === 'unknown' ? (bitrate >= 256 ? '320k' : '128k') : quality,
      size: Number(info?.size) > 0 ? Number(info?.size) : undefined
    }
  } catch (error) {
    throwIfAborted(signal)
    if (isAbortError(error)) throw error
    return null
  }
}

function createQQAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: QQ_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const url = appendQueryParams(SEARCH_URL, {
        p: 1,
        n: limit,
        w: kw,
        format: 'json',
        cr: 1
      })
      const text = await requestText(
        requester,
        { url, method: 'GET', headers: { ...HEADERS }, timeoutMs: 10_000 },
        { signal: options.signal, timeoutMs: 10_000 }
      )
      const payload = parseLooseJson(text) as { data?: { song?: { list?: QQSongRaw[] } } } | null
      const songs = Array.isArray(payload?.data?.song?.list) ? payload.data!.song!.list! : []
      return songs
        .map(mapQQSong)
        .filter((track): track is MusicTrack => Boolean(track))
        .slice(0, limit)
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      const mid = String(
        track.providerId || track.providerMeta?.mid || track.id.replace(/^qq-/, '')
      )
      if (!mid) throw new Error('QQ 音乐缺少 songmid')
      const signal = options.signal
      const preferLossless = options.preferLossless ?? false
      const filenames: Array<[string, string, number]> = []
      if (preferLossless) filenames.push([`F000${mid}${mid}.flac`, 'flac', 900])
      filenames.push(
        [`M800${mid}${mid}.mp3`, 'mp3', 320],
        [`M500${mid}${mid}.mp3`, 'mp3', 128]
      )

      for (const [filename, ext, bitrate] of filenames) {
        throwIfAborted(signal)
        const target = await requestQQVkey(requester, mid, filename, ext, bitrate, signal)
        if (target) {
          return {
            ...target,
            duration: track.duration || undefined,
            cover: track.cover,
            title: track.title,
            headers: { Referer: 'https://y.qq.com/' }
          }
        }
      }
      throw new Error('QQ 音乐：需要会员或该曲目未开放公开播放')
    },

    async lyrics(track: MusicTrack, options: LyricOptions = {}): Promise<string> {
      const mid = String(
        track.providerId || track.providerMeta?.mid || track.id.replace(/^qq-/, '')
      )
      if (!mid) return ''
      try {
        const url = appendQueryParams(LYRIC_URL, {
          songmid: mid,
          format: 'json',
          nobase64: 1,
          g_tk: 5381
        })
        const text = await requestText(
          requester,
          { url, method: 'GET', headers: { ...HEADERS }, timeoutMs: 10_000 },
          { signal: options.signal, timeoutMs: 10_000 }
        )
        const payload = parseLooseJson(text) as { lyric?: string; trans?: string } | null
        const lrc = decodeHtmlEntities(String(payload?.lyric || '')).replace(/\r/g, '').trim()
        const trans = decodeHtmlEntities(String(payload?.trans || '')).replace(/\r/g, '').trim()
        return lrc || trans
      } catch (error) {
        throwIfAborted(options.signal)
        if (isAbortError(error)) throw error
        return ''
      }
    }
  }
}

export function createQQSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createQQAdapter(deps)
}
