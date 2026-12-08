/**
 * 内置直播源：随安装包分发，不依赖在线订阅地址。
 *
 * 频道地址 2026-10 逐条验证过（主列表 → 子列表 → 首个分片均可取）；
 * 直播地址可能随运营商/时段失效，用户仍可在「源管理」删除本内置源或自行导入 M3U。
 */
import type { LiveChannel } from '@shared/types'

export const BUILTIN_LIVE_URL = 'builtin:default'
export const BUILTIN_LIVE_NAME = '内置直播（央视/卫视）'

interface ChannelSeed {
  name: string
  group: string
  url: string
  /** 分片本身还是播放列表（173.208 源）：桌面 hls.js 可播，安卓需改用网页播放器 */
  nested?: boolean
}

const CCTV_BASE = 'http://173.208.212.130:8181'

const SEEDS: ChannelSeed[] = [
  ...Array.from({ length: 15 }, (_, index) => ({
    name: `CCTV${index + 1}`,
    group: '央视',
    url: `${CCTV_BASE}/3m1080p/cctv${index + 1}.m3u8`,
    nested: true
  })),
  { name: 'CCTV16', group: '央视', url: `${CCTV_BASE}/1080p/cctv16.m3u8`, nested: true },
  { name: 'CCTV17', group: '央视', url: `${CCTV_BASE}/1080p/cctv17.m3u8`, nested: true },
  {
    name: 'CCTV5+',
    group: '央视',
    url: 'http://223.78.65.165:9901/tsfile/live/0006_1.m3u8?key=txiptv&playlive=1&authid=0'
  },
  {
    name: '东方卫视',
    group: '卫视',
    url: 'https://bp-resource-dfl.bestv.cn/155/3/video.m3u8'
  },
  {
    name: '东方卫视4K',
    group: '卫视',
    url: 'https://bp-resource-dfl.bestv.cn/148/3/video.m3u8'
  },
  {
    name: '浙江卫视',
    group: '卫视',
    url: 'https://ali-m-l.cztv.com/channels/lantian/channel001/1080p.m3u8'
  },
  {
    name: '北京卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000083.m3u8'
  },
  {
    name: '广东卫视',
    group: '卫视',
    url: 'https://h5cul1yar48um3t.wcetv.com/hls/gdsatellite.m3u8'
  },
  {
    name: '深圳卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000100.m3u8'
  },
  {
    name: '山东卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000099.m3u8'
  },
  {
    name: '湖北卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000102.m3u8'
  },
  {
    name: '黑龙江卫视',
    group: '卫视',
    url: 'https://idclive.hljtv.com:4430/live/hljws_own.m3u8'
  },
  {
    name: '河北卫视',
    group: '卫视',
    url: 'https://event.pull.hebtv.com/live/live101.m3u8'
  },
  {
    name: '青海卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000111.m3u8'
  },
  {
    name: '广西卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000116.m3u8'
  },
  {
    name: '甘肃卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000119.m3u8'
  },
  {
    name: '西藏卫视',
    group: '卫视',
    url: 'http://112.27.5.218:9901/tsfile/live/0111_1.m3u8?key=txiptv&playlive=1&authid=0'
  },
  {
    name: '海南卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000473.m3u8'
  },
  {
    name: '云南卫视',
    group: '卫视',
    url: 'http://120.76.248.139/live/bfgd/4200000482.m3u8'
  },
  {
    name: '东南卫视',
    group: '卫视',
    url: 'http://live.zohi.tv/video/s10001-fztv-3/index.m3u8'
  },
  {
    name: '河南卫视',
    group: '卫视',
    url: 'http://111.59.139.82:11888/tsfile/live/0139_1.m3u8?key=txiptv&playlive=1&authid=0'
  },
  {
    name: '辽宁卫视',
    group: '卫视',
    url: 'http://61.136.172.236:9901/tsfile/live/0121_1.m3u8?key=txiptv&playlive=1&authid=0'
  },
  {
    name: '江西卫视',
    group: '卫视',
    url: 'http://112.27.5.218:9901/tsfile/live/faacts/0138_1.m3u8?key=txiptv&playlive=1&authid=0'
  },
  {
    name: '山西卫视',
    group: '卫视',
    url: 'http://119.39.9.8:9901/tsfile/live/0118_1.m3u8'
  },
  {
    name: '凤凰中文',
    group: '凤凰',
    url: 'https://7612-5516-affc-d88b.kylintv.tv/live/pxinhd_iphone.m3u8'
  }
]

export const BUILTIN_LIVE_CHANNELS: LiveChannel[] = SEEDS.map((seed, index) => ({
  id: `builtin-${index}`,
  name: seed.name,
  url: seed.url,
  group: seed.group,
  nested: seed.nested
}))
