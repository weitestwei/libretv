import { useEffect, useMemo, useState } from 'react'
import { useMusicStore } from '../../state/music'
import { RADIO_COUNTRIES, RADIO_TAGS } from '../../music/online'
import { useRadioStations } from '../../music/useOnline'
import { isAndroid } from '../../mobile/platform'
import ModeSwitch from '../../components/music/ModeSwitch'
import Equalizer from '../../components/music/Equalizer'
import FilterChip from '../../components/music/FilterChip'
import { RadioCard } from '../../components/music/MusicCards'
import AddTrackDialog from '../../components/music/AddTrackDialog'
import MusicNav from '../../components/music/MusicNav'
import Button from '../../components/ui/Button'
import Icon from '../../components/ui/Icon'
import IconButton from '../../components/ui/IconButton'

export default function MusicRadioPage(): JSX.Element {
  const init = useMusicStore((state) => state.init)
  const tracks = useMusicStore((state) => state.tracks)
  const currentId = useMusicStore((state) => state.currentId)
  const playing = useMusicStore((state) => state.playing)
  const playOnlineQueue = useMusicStore((state) => state.playOnlineQueue)
  const [addOpen, setAddOpen] = useState(false)
  const [country, setCountry] = useState('ALL')
  const [tag, setTag] = useState('all')
  const [keyword, setKeyword] = useState('')
  const directory = useRadioStations({ country, tag, name: keyword, limit: 60 })

  useEffect(() => {
    init()
  }, [init])

  const curatedStations = useMemo(
    () => tracks.filter((track) => track.radio && track.provider !== 'radio-browser'),
    [tracks]
  )
  const current = tracks.find((station) => station.id === currentId && station.radio)
  const builtinCount = curatedStations.filter((station) => station.builtin).length
  const customCount = curatedStations.length - builtinCount

  return (
    <div className="music-page stream-page music-radio-page music-studio" data-accent="rose">
      <MusicNav active="radio" />
      <header className="mb-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.26em] text-emerald-300/80">
              <span className="live-dot h-1 w-1" />
              Live Radio
            </div>
            <h1 className="mt-1 text-[24px] font-bold tracking-tight text-white sm:text-[28px]">电台</h1>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {curatedStations.length} 个精选频道 · 内置 {builtinCount} 个 · 自定义 {customCount} 个 · 全球目录实时搜索
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isAndroid && <ModeSwitch iconsOnly />}
            <IconButton icon="plus" label="添加自定义电台" variant="soft" onClick={() => setAddOpen(true)} />
          </div>
        </div>
      </header>

      {/* LIVE Hero */}
      <section className="music-featured relative mb-6 overflow-hidden rounded-[28px] border border-white/[0.1] bg-gradient-to-br from-emerald-500/[0.18] via-accent/[0.09] to-transparent p-5 shadow-cinema sm:p-7">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -right-16 -top-20 h-64 w-64 rounded-full bg-emerald-400/20 blur-[90px]" />
          <div className="absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-accent/20 blur-[100px]" />
          <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent" />
          <Icon name="radio" size={220} strokeWidth={0.8} className="absolute -bottom-14 right-4 text-white/[0.045]" />
        </div>
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-1 text-[9.5px] font-semibold tracking-[0.16em] text-emerald-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
                <span className="live-dot" />
                ON AIR
              </span>
              {current && <Equalizer playing={playing} bars={4} className="h-3 text-emerald-300/80" />}
            </div>
            <h2 className="mt-3 text-[23px] font-bold tracking-tight text-white sm:text-[30px]">
              {current ? current.title : '把频道交给此刻'}
            </h2>
            <p className="mt-1.5 max-w-xl text-[12px] leading-relaxed text-slate-300/80">
              {current
                ? `${current.artist} · ${current.description ?? '正在直播'}`
                : '来自世界各地的公共电台：中文新闻、氛围、爵士、古典与深夜电子。选中即播，不需要等待。'}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="flex h-10 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.07] px-4 text-[11.5px] font-medium text-slate-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] backdrop-blur-md transition hover:bg-white/[0.12]"
            >
              <Icon name="plus" size={13} />
              自定义电台
            </button>
          </div>
        </div>
      </section>

      {/* 精选频道 */}
      <section className="mb-7">
        <div className="mb-3 flex items-end justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-white">精选频道</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">中文、爵士、古典与独立音乐，选中即播</p>
          </div>
          <span className="rounded-full bg-white/[0.04] px-2.5 py-0.5 text-[10px] text-slate-500">
            {curatedStations.length} 个
          </span>
        </div>
        <div className="h-scroll sm:grid sm:grid-cols-2 sm:gap-3 lg:grid-cols-3 xl:grid-cols-4">
          {curatedStations.map((station) => (
            <RadioCard
              key={station.id}
              station={station}
              className="w-[224px] shrink-0 min-h-[172px] sm:w-full sm:shrink"
            />
          ))}
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="flex w-[224px] shrink-0 min-h-[172px] flex-col items-center justify-center gap-2 rounded-[22px] border border-dashed border-white/[0.13] bg-white/[0.02] text-slate-500 transition hover:border-emerald-400/35 hover:bg-emerald-400/[0.05] hover:text-emerald-300 sm:w-auto sm:shrink"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.05] ring-1 ring-white/[0.09]">
              <Icon name="plus" size={18} />
            </span>
            <span className="text-[11.5px] font-medium">添加自定义电台</span>
            <span className="text-[9.5px] text-slate-600">粘贴 mp3 / aac 直播流地址</span>
          </button>
        </div>
      </section>

      {/* 全球电台目录 */}
      <section className="mb-4" data-radio-state={directory.loading ? 'loading' : directory.error ? 'error' : 'ready'}>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-white">全球电台目录</h2>
              <span className="rounded-full border border-emerald-400/30 bg-emerald-400/[0.1] px-2 py-0.5 text-[8.5px] font-semibold tracking-wider text-emerald-300">
                RADIO BROWSER
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500">
              按国家与风格筛选，来自社区维护的公共电台目录
            </p>
          </div>
          <IconButton
            icon="refresh"
            label="刷新电台目录"
            variant="soft"
            onClick={directory.reload}
            disabled={directory.loading}
          />
        </div>

        <div className="relative mb-3">
          <Icon
            name="search"
            size={14}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500"
          />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索全球电台名称…"
            className="music-input h-10 w-full pl-9 pr-9"
            inputMode="search"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword('')}
              className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-slate-500 transition hover:bg-white/[0.06] hover:text-slate-200"
              aria-label="清空搜索"
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>

        <div className="mb-3.5 flex flex-col gap-2.5 rounded-2xl border border-white/[0.07] bg-white/[0.022] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
          <div className="flex items-center gap-2">
            <span className="w-12 shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-slate-500">国家</span>
            <div className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-0.5">
              {RADIO_COUNTRIES.map((item) => (
                <FilterChip
                  key={item.id}
                  active={country === item.id}
                  onClick={() => setCountry(item.id)}
                  className="shrink-0"
                >
                  {item.label}
                </FilterChip>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 border-t border-white/[0.05] pt-2.5">
            <span className="w-12 shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-slate-500">风格</span>
            <div className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-0.5">
              {RADIO_TAGS.map((item) => (
                <FilterChip
                  key={item.id}
                  active={tag === item.id}
                  onClick={() => setTag(item.id)}
                  className="shrink-0"
                >
                  {item.label}
                </FilterChip>
              ))}
            </div>
          </div>
        </div>

        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 px-1">
          <p className="text-[11px] text-slate-500">
            {directory.loading
              ? '正在搜索…'
              : `${directory.tracks.length} 个可直接播放的频道${directory.page > 0 ? ` · 第 ${directory.page + 1} 批` : ''}`}
          </p>
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="refresh" size={12} />}
            onClick={directory.nextPage}
            disabled={directory.loading}
          >
            换一批
          </Button>
        </div>

        {directory.loading && directory.tracks.length === 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }, (_, index) => (
              <div key={index} className="h-[172px] animate-pulse rounded-[22px] bg-white/[0.04]" />
            ))}
          </div>
        ) : directory.error && directory.tracks.length === 0 ? (
          <div className="rounded-2xl border border-rose-500/20 bg-rose-500/[0.05] p-4">
            <div className="flex items-center gap-2 text-[12px] font-medium text-rose-200">
              <Icon name="alert" size={14} />
              电台目录加载失败
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">{directory.error}</p>
            <Button size="sm" variant="secondary" className="mt-3" onClick={directory.reload}>
              重试
            </Button>
          </div>
        ) : directory.tracks.length === 0 ? (
          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-10 text-center">
            <p className="text-[13px] text-slate-300">这个筛选条件下没有找到电台</p>
            <p className="mt-1 text-[11px] text-slate-500">试试切换国家或风格，或清空搜索关键词。</p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {directory.tracks.map((station) => (
              <RadioCard
                key={station.id}
                station={station}
                className="w-full min-h-[172px]"
                onPlay={(item) => playOnlineQueue([item], item.id)}
              />
            ))}
          </div>
        )}
      </section>

      <p className="pb-3 pt-5 text-center text-[10px] leading-relaxed text-slate-600">
        精选频道与目录电台均由各电台提供直播流，Radio Browser 目录由社区维护；可用性与节目内容由电台方负责
      </p>

      <AddTrackDialog open={addOpen} onClose={() => setAddOpen(false)} radio />
    </div>
  )
}
