/** 内置音乐内容：示例曲目、精选歌单、公共电台。全部为可公开访问的音频直链。 */
import type { MusicPlaylist, MusicTrack } from './types'

export interface CoverPalette {
  from: string
  via: string
  to: string
  glow: string
}

/** 渐变封面调色板：本地文件没有内嵌封面时也能得到统一、高级的视觉 */
export const COVER_PALETTES: CoverPalette[] = [
  { from: '#6d28d9', via: '#a21caf', to: '#f43f5e', glow: '#c084fc' },
  { from: '#0369a1', via: '#0891b2', to: '#22d3ee', glow: '#67e8f9' },
  { from: '#b45309', via: '#dc2626', to: '#f43f5e', glow: '#fbbf24' },
  { from: '#065f46', via: '#0d9488', to: '#0ea5e9', glow: '#5eead4' },
  { from: '#4338ca', via: '#7c3aed', to: '#c026d3', glow: '#a78bfa' },
  { from: '#be123c', via: '#e11d48', to: '#f97316', glow: '#fda4af' },
  { from: '#115e59', via: '#14b8a6', to: '#84cc16', glow: '#6ee7b7' },
  { from: '#1e293b', via: '#475569', to: '#0f172a', glow: '#94a3b8' },
  { from: '#9d174d', via: '#7e22ce', to: '#4c1d95', glow: '#f0abfc' },
  { from: '#0e7490', via: '#1d4ed8', to: '#312e81', glow: '#7dd3fc' },
  { from: '#7f1d1d', via: '#b91c1c', to: '#f59e0b', glow: '#fca5a5' },
  { from: '#134e4a', via: '#047857', to: '#65a30d', glow: '#86efac' }
]

export function hashString(value: string): number {
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return Math.abs(hash)
}

export function paletteIndexFor(id: string, fallback?: number): number {
  if (typeof fallback === 'number' && fallback >= 0) return fallback % COVER_PALETTES.length
  return hashString(id) % COVER_PALETTES.length
}

export function paletteFor(id: string, fallback?: number): CoverPalette {
  return COVER_PALETTES[paletteIndexFor(id, fallback)]
}

const DEMO_BASE = 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-'

/** 2026-10 实测时长（秒），让曲库在未加载元数据前也能显示正确时长 */
const DEMO_DURATIONS = [373, 426, 344, 303, 354, 280, 421, 325, 389, 527, 551, 514]

/** 公共示例音源：SoundHelix 提供的免费演示曲目，用于首次打开即可试听 */
export const DEMO_TRACKS: MusicTrack[] = Array.from({ length: 12 }, (_, index) => {
  const n = index + 1
  return {
    id: `demo-${n}`,
    title: `SoundHelix Song ${n}`,
    artist: 'SoundHelix',
    album: '公共示例音源',
    duration: DEMO_DURATIONS[index] ?? 0,
    source: 'demo',
    url: `${DEMO_BASE}${n}.mp3`,
    gradient: index % COVER_PALETTES.length,
    builtin: true,
    addedAt: 0,
    description: '免版权演示曲目，可直接试听，也可导入自己的本地音乐。'
  }
})

const now = 0

/** 内置精选歌单（首次启动写入本地，之后可自由编辑/删除） */
export const BUILTIN_PLAYLISTS: MusicPlaylist[] = [
  {
    id: 'builtin-daily',
    name: '每日精选',
    description: '从示例音源里挑出的 12 首氛围曲，适合当作一天的声音底色。',
    trackIds: DEMO_TRACKS.map((t) => t.id),
    gradient: 0,
    builtin: true,
    createdAt: now,
    updatedAt: now
  },
  {
    id: 'builtin-night',
    name: '深夜代码',
    description: '低频脉冲与稳定节拍，写代码时的专注心流。',
    trackIds: ['demo-1', 'demo-3', 'demo-5', 'demo-7'],
    gradient: 4,
    builtin: true,
    createdAt: now,
    updatedAt: now
  },
  {
    id: 'builtin-drive',
    name: '城市夜航',
    description: '霓虹、车窗与环路，给夜归的人一点速度感。',
    trackIds: ['demo-2', 'demo-4', 'demo-6', 'demo-8'],
    gradient: 9,
    builtin: true,
    createdAt: now,
    updatedAt: now
  },
  {
    id: 'builtin-dawn',
    name: '晨光序曲',
    description: '清亮、舒展，适合在一天的开始慢慢醒来。',
    trackIds: ['demo-9', 'demo-10', 'demo-11', 'demo-12'],
    gradient: 2,
    builtin: true,
    createdAt: now,
    updatedAt: now
  },
  {
    id: 'builtin-space',
    name: '空灵宇宙',
    description: '没有歌词的漂浮感，把房间交给声音。',
    trackIds: ['demo-6', 'demo-9', 'demo-12', 'demo-3'],
    gradient: 1,
    builtin: true,
    createdAt: now,
    updatedAt: now
  }
]

interface RadioSeed {
  id: string
  title: string
  artist: string
  url: string
  description: string
  tags: string[]
  gradient: number
}

const RADIO_SEEDS: RadioSeed[] = [
  {
    id: 'radio-groove-salad',
    title: 'Groove Salad',
    artist: 'SomaFM',
    url: 'https://ice1.somafm.com/groovesalad-128-mp3',
    description: '慵懒的 downtempo 与 ambient 节拍，适合阅读和长时间工作。',
    tags: ['Ambient', 'Downtempo', '专注'],
    gradient: 3
  },
  {
    id: 'radio-lush',
    title: 'Lush',
    artist: 'SomaFM',
    url: 'https://ice1.somafm.com/lush-128-mp3',
    description: '人声与电子交织的柔和氛围，像深夜的一盏暖灯。',
    tags: ['Vocal', 'Chill', '夜晚'],
    gradient: 8
  },
  {
    id: 'radio-rthk-1',
    title: 'RTHK Radio 1',
    artist: '香港电台第一台',
    url: 'https://stm1.rthk.hk/radio1',
    description: '香港电台第一台，粤语新闻、时事与公共事务节目。',
    tags: ['粤语', '新闻', '香港'],
    gradient: 5
  },
  {
    id: 'radio-rthk-2',
    title: 'RTHK Radio 2',
    artist: '香港电台第二台',
    url: 'https://stm2.rthk.hk/radio2',
    description: '香港电台第二台，粤语流行音乐、青年文化与生活节目。',
    tags: ['粤语', '流行', '香港'],
    gradient: 9
  },
  {
    id: 'radio-rthk-4',
    title: 'RTHK Radio 4',
    artist: '香港电台第四台',
    url: 'https://stm.rthk.hk/radio4',
    description: '香港电台第四台，古典音乐、爵士与文化艺术节目。',
    tags: ['古典', '爵士', '文化'],
    gradient: 3
  },
  {
    id: 'radio-rthk-pth',
    title: 'RTHK 普通话台',
    artist: '香港电台',
    url: 'https://stm.rthk.hk/radiopth',
    description: '香港电台普通话台，普通话新闻、财经与生活节目。',
    tags: ['普通话', '新闻', '香港'],
    gradient: 1
  },
  {
    id: 'radio-rfi-chinese',
    title: 'RFI 中文',
    artist: '法国国际广播电台',
    url: 'https://rfienchinois64k.ice.infomaniak.ch/rfienchinois-64.mp3',
    description: '法国国际广播电台中文台，国际新闻、文化与音乐。',
    tags: ['普通话', '国际', '新闻'],
    gradient: 8
  },
  {
    id: 'radio-drone-zone',
    title: 'Drone Zone',
    artist: 'SomaFM',
    url: 'https://ice1.somafm.com/dronezone-128-mp3',
    description: '极简长音与空间感，适合冥想、写作与放空。',
    tags: ['Drone', '冥想', '空间'],
    gradient: 7
  },
  {
    id: 'radio-deep-space-one',
    title: 'Deep Space One',
    artist: 'SomaFM',
    url: 'https://ice1.somafm.com/deepspaceone-128-mp3',
    description: '深邃的太空环境音，把注意力交给更远的地方。',
    tags: ['Space', 'Ambient', '沉浸'],
    gradient: 9
  },
  {
    id: 'radio-beat-blender',
    title: 'Beat Blender',
    artist: 'SomaFM',
    url: 'https://ice1.somafm.com/beatblender-128-mp3',
    description: 'Deep house 与 soulful 律动，给夜晚一点温和的节奏。',
    tags: ['House', 'Groove', '律动'],
    gradient: 0
  },
  {
    id: 'radio-paradise',
    title: 'Radio Paradise',
    artist: 'Main Mix',
    url: 'https://stream.radioparadise.com/mp3-128',
    description: '由真人选曲的跨风格音乐电台，常有意外的惊喜。',
    tags: ['Eclectic', '选曲', '发现'],
    gradient: 5
  },
  {
    id: 'radio-fip',
    title: 'FIP',
    artist: 'Radio France',
    url: 'https://icecast.radiofrance.fr/fip-midfi.mp3',
    description: '来自巴黎的多元音乐电台，爵士、电子与世界音乐自由切换。',
    tags: ['Jazz', 'World', '巴黎'],
    gradient: 2
  },
  {
    id: 'radio-kexp',
    title: 'KEXP',
    artist: 'Seattle',
    url: 'https://kexp-mp3-128.streamguys1.com/kexp128.mp3',
    description: '西雅图独立音乐电台，新声与经典现场都在这里。',
    tags: ['Indie', 'Live', '西雅图'],
    gradient: 6
  },
  {
    id: 'radio-rthk-3',
    title: 'RTHK Radio 3',
    artist: '香港电台第三台',
    url: 'https://stm.rthk.hk/radio3',
    description: '香港电台第三台，英语新闻、时事与音乐节目。',
    tags: ['English', 'News', '香港'],
    gradient: 11
  },
  {
    id: 'radio-rthk-5',
    title: 'RTHK Radio 5',
    artist: '香港电台第五台',
    url: 'https://stm1.rthk.hk/radio5',
    description: '香港电台第五台，教育、长者、戏曲与文化节目。',
    tags: ['戏曲', '文化', '香港'],
    gradient: 7
  },
  {
    id: 'radio-fip-jazz',
    title: 'FIP Jazz',
    artist: 'Radio France',
    url: 'https://icecast.radiofrance.fr/fipjazz-midfi.mp3',
    description: 'Radio France 旗下爵士频道，从传统爵士到当代即兴。',
    tags: ['Jazz', '即兴', '巴黎'],
    gradient: 4
  },
  {
    id: 'radio-fip-groove',
    title: 'FIP Groove',
    artist: 'Radio France',
    url: 'https://icecast.radiofrance.fr/fipgroove-midfi.mp3',
    description: 'Funk、soul、disco 与律动音乐，让身体先醒过来。',
    tags: ['Funk', 'Soul', 'Groove'],
    gradient: 0
  },
  {
    id: 'radio-fip-electro',
    title: 'FIP Electro',
    artist: 'Radio France',
    url: 'https://icecast.radiofrance.fr/fipelectro-midfi.mp3',
    description: '电子音乐精选，house、techno 与实验电子。',
    tags: ['Electronic', 'House', 'Techno'],
    gradient: 9
  },
  {
    id: 'radio-france-musique',
    title: 'France Musique',
    artist: 'Radio France',
    url: 'https://icecast.radiofrance.fr/francemusique-midfi.mp3',
    description: '法国古典音乐电台，音乐会、歌剧与室内乐。',
    tags: ['Classical', '古典', '巴黎'],
    gradient: 2
  }
]

/** 内置公共电台（直播流） */
export const RADIO_STATIONS: MusicTrack[] = RADIO_SEEDS.map((seed) => ({
  id: seed.id,
  title: seed.title,
  artist: seed.artist,
  album: 'LIVE RADIO',
  duration: 0,
  source: 'radio',
  url: seed.url,
  radio: true,
  builtin: true,
  description: seed.description,
  tags: seed.tags,
  gradient: seed.gradient,
  addedAt: 0
}))

export const DEMO_TRACK_IDS = new Set(DEMO_TRACKS.map((t) => t.id))
export const BUILTIN_RADIO_IDS = new Set(RADIO_STATIONS.map((t) => t.id))
export const FEATURED_PLAYLIST_ID = 'builtin-daily'

export function getDemoTrack(index: number): MusicTrack {
  return DEMO_TRACKS[index % DEMO_TRACKS.length]
}
