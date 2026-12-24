import { paletteIndexFor } from '../catalog'
import type { MusicQuality, MusicTrack } from '../types'
import { extFromUrl, normalizeExt, qualityTags } from './quality'
import { cleanText, errorMessage, throwIfAborted } from './text'
import { appendQueryParams, createDefaultRequester, parseLooseJson, requestText } from './request'
import type {
  MusicSourceAdapter,
  MusicSourceDescriptor,
  ProviderDeps,
  ResolvedAudio,
  ResolveOptions,
  SearchOptions,
  SourceRequester
} from './types'

const SEARCH_URL = 'https://songsearch.kugou.com/song_search_v2'
const PLAY_URL = 'https://m.kugou.com/app/i/getSongInfo.php'

export const KUGOU_DESCRIPTOR: MusicSourceDescriptor = {
  key: 'kugou',
  name: '酷狗音乐',
  short: '酷狗',
  accent: '#4a90e2',
  defaultEnabled: false,
  supportsLossless: true,
  canDownload: false,
  note: '搜索可用；未登录大多只能拿到免费曲目，付费曲会明确提示',
  homepage: 'https://www.kugou.com'
}

interface KugouRawItem {
  FileHash?: string
  EMixSongID?: string
  SQFileHash?: string
  HQFileHash?: string
  SQPrivilege?: number | string
  HQPrivilege?: number | string
  SongName?: string
  SingerName?: string
  AlbumName?: string
  AlbumID?: string | number
  Duration?: number
  Image?: string
}

function mapKugouItem(item: KugouRawItem): MusicTrack | null {
  if (!item || typeof item !== 'object') return null
  // FileHash 大小写原样保留
  const fileHash = String(item.FileHash || item.EMixSongID || '')
  if (!fileHash) return null
  const hasSq = Boolean(item.SQFileHash) || Number(item.SQPrivilege || 0) >= 5
  const hasHq = Boolean(item.HQFileHash) || Number(item.HQPrivilege || 0) >= 5
  const quality: MusicQuality = hasSq ? 'flac' : hasHq ? '320k' : '128k'
  let image = String(item.Image || '').trim()
  if (image.startsWith('//')) image = `https:${image}`
  const id = `kugou-${fileHash}`

  return {
    id,
    title: cleanText(item.SongName, '未知曲目'),
    artist: cleanText(item.SingerName, '未知艺术家'),
    album: cleanText(item.AlbumName, '') || undefined,
    duration: Math.max(0, Math.floor(Number(item.Duration) || 0)),
    cover: image || undefined,
    gradient: paletteIndexFor(id),
    source: 'online',
    provider: 'kugou',
    providerId: fileHash,
    downloadable: false,
    externalUrl: `https://www.kugou.com/song/#hash=${encodeURIComponent(fileHash)}`,
    quality,
    bitrate: quality === '320k' ? 320 : quality === '128k' ? 128 : undefined,
    providerMeta: {
      hash: fileHash,
      sqHash: item.SQFileHash ? String(item.SQFileHash) : '',
      hqHash: item.HQFileHash ? String(item.HQFileHash) : ''
    },
    tags: [...qualityTags(quality), '酷狗'],
    builtin: false,
    addedAt: Date.now()
  }
}

function createKugouAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  const requester: SourceRequester = deps.requester ?? createDefaultRequester()

  return {
    descriptor: KUGOU_DESCRIPTOR,
    async search(keyword: string, options: SearchOptions = {}): Promise<MusicTrack[]> {
      const kw = keyword.trim()
      if (!kw) return []
      const limit = Math.max(1, Math.floor(options.limit ?? 12))
      const url = appendQueryParams(SEARCH_URL, {
        keyword: kw,
        page: 1,
        pagesize: limit,
        platform: 'WebFilter',
        userid: -1,
        clientver: 2000,
        iscorrection: 1,
        privilege_filter: 0,
        filter: 10,
        token: '',
        appid: 1014,
        signature: ''
      })
      const text = await requestText(
        requester,
        {
          url,
          method: 'GET',
          headers: { Referer: 'https://www.kugou.com/' },
          timeoutMs: 10_000
        },
        { signal: options.signal, timeoutMs: 10_000 }
      )
      const payload = parseLooseJson(text) as { data?: { lists?: KugouRawItem[] } } | null
      const items = Array.isArray(payload?.data?.lists) ? payload.data!.lists! : []
      return items
        .map(mapKugouItem)
        .filter((track): track is MusicTrack => Boolean(track))
        .slice(0, limit)
    },

    async resolve(track: MusicTrack, options: ResolveOptions = {}): Promise<ResolvedAudio> {
      const hash = String(
        track.providerId || track.providerMeta?.hash || track.id.replace(/^kugou-/, '')
      )
      if (!hash) throw new Error('酷狗缺少 FileHash')
      const url = appendQueryParams(PLAY_URL, { cmd: 'playInfo', hash })
      const text = await requestText(
        requester,
        {
          url,
          method: 'GET',
          headers: { Referer: 'https://m.kugou.com/' },
          timeoutMs: 10_000
        },
        { signal: options.signal, timeoutMs: 10_000 }
      )
      let payload: { url?: string; error?: string; extName?: string; bitRate?: number; fileSize?: number }
      try {
        payload = parseLooseJson(text) as typeof payload
      } catch (error) {
        throw new Error(`酷狗解析失败：${errorMessage(error)}`)
      }
      const playUrl = String(payload?.url || '')
      if (!playUrl.startsWith('http')) {
        const reason = String(payload?.error || '该曲目没有公开播放地址（可能需要会员）')
        throw new Error(`酷狗音乐：${reason}`)
      }
      const ext = normalizeExt(String(payload?.extName || '').toLowerCase() || extFromUrl(playUrl, 'mp3'))
      const rawBitrate = Number(payload?.bitRate) || 0
      const bitrateKbps = rawBitrate > 1000 ? Math.round(rawBitrate / 1000) : rawBitrate
      const quality: MusicQuality = bitrateKbps <= 128 ? '128k' : '320k'
      return {
        url: playUrl,
        ext,
        quality,
        bitrate: bitrateKbps || undefined,
        size: Number(payload?.fileSize) > 0 ? Number(payload.fileSize) : undefined,
        duration: track.duration || undefined,
        cover: track.cover,
        title: track.title,
        headers: { Referer: 'https://m.kugou.com/' }
      }
    }
  }
}

export function createKugouSourceAdapter(deps: ProviderDeps = {}): MusicSourceAdapter {
  return createKugouAdapter(deps)
}
