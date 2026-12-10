import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import Sidebar from './components/Sidebar'
import TitleBar from './components/TitleBar'
import BottomNav from './components/BottomNav'
import SpatialNavigation from './components/SpatialNavigation'
import Toast from './components/Toast'
import Loading from './components/Loading'
import HomePage from './pages/HomePage'
import MiniPlayer from './components/music/MiniPlayer'
import { useAppStore } from './state/app'
import { useMusicStore } from './state/music'
import { useStealthStore } from './state/stealth'
import { isAndroid } from './mobile/platform'
import { applyAccent } from './lib/prefs'
import { applyTvNavigation, useTvLayout } from './lib/tvMode'
import { checkForUpdatesOnStartup } from './state/updates'

// 首屏只保留 HomePage；其余页面按路由懒加载，避免把播放器/音乐/设置等代码塞进启动包
const DiscoverPage = lazy(() => import('./pages/DiscoverPage'))
const SearchPage = lazy(() => import('./pages/SearchPage'))
const DetailPage = lazy(() => import('./pages/DetailPage'))
const PlayerPage = lazy(() => import('./pages/PlayerPage'))
const LivePage = lazy(() => import('./pages/LivePage'))
const LivePlayerPage = lazy(() => import('./pages/LivePlayerPage'))
const FavoritesPage = lazy(() => import('./pages/FavoritesPage'))
const DownloadsPage = lazy(() => import('./pages/DownloadsPage'))
const HistoryPage = lazy(() => import('./pages/HistoryPage'))
const SourcesPage = lazy(() => import('./pages/SourcesPage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const MinePage = lazy(() => import('./pages/MinePage'))
const MusicHomePage = lazy(() => import('./pages/music/MusicHomePage'))
const MusicDiscoverPage = lazy(() => import('./pages/music/MusicDiscoverPage'))
const MusicLibraryPage = lazy(() => import('./pages/music/MusicLibraryPage'))
const MusicPlaylistPage = lazy(() => import('./pages/music/MusicPlaylistPage'))
const MusicRadioPage = lazy(() => import('./pages/music/MusicRadioPage'))
const NowPlayingPage = lazy(() => import('./pages/music/NowPlayingPage'))
const StealthOverlay = lazy(() => import('./components/stealth/StealthOverlay'))

function PageFallback(): JSX.Element {
  return <Loading className="h-full" title="加载中…" />
}

export default function App(): JSX.Element {
  const loadSettings = useAppStore((s) => s.loadSettings)
  const loadHistory = useAppStore((s) => s.loadHistory)
  const initStealth = useStealthStore((s) => s.init)
  const initMusic = useMusicStore((s) => s.init)
  const musicError = useMusicStore((s) => s.error)
  const stealthActive = useStealthStore((s) => s.active)
  const stealthPreview = useStealthStore((s) => s.previewTemplate)
  const location = useLocation()
  const tvLayout = useTvLayout()

  useEffect(() => {
    applyAccent()
    applyTvNavigation()
    void loadSettings()
    void loadHistory()
    if (!isAndroid) {
      void initStealth()
      // 双 rAF 确保主窗口已经真正绘制出首帧，再撤掉原生 splash 窗口；
      // 隐藏窗口的 rAF 可能被节流，补一个短定时器兜底
      let readySent = false
      const markReady = (): void => {
        if (readySent) return
        readySent = true
        window.libretv.system.appReady()
      }
      requestAnimationFrame(() => requestAnimationFrame(markReady))
      window.setTimeout(markReady, 250)
    }
  }, [loadSettings, loadHistory, initStealth])

  useEffect(() => {
    const timer = window.setTimeout(() => void checkForUpdatesOnStartup(), 12_000)
    return () => window.clearTimeout(timer)
  }, [])

  // 音乐库恢复会读 localStorage 并创建 audio/mediaSession；让首帧先出来，空闲时再做
  useEffect(() => {
    let cancelled = false
    const run = (): void => {
      if (!cancelled) initMusic()
    }
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 1000 })
      return () => {
        cancelled = true
        window.cancelIdleCallback(id)
      }
    }
    const timer = window.setTimeout(run, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [initMusic])

  // 安卓：原生播放器回写进度后通知前端刷新（播放页/首页的继续观看）
  useEffect(() => {
    if (!isAndroid) return
    const onChanged = (): void => {
      void useAppStore.getState().loadHistory()
    }
    window.addEventListener('native:history-changed', onChanged)
    return () => window.removeEventListener('native:history-changed', onChanged)
  }, [])

  // 摸鱼模式自动暂停：视频播放器与音乐播放器都要让路
  useEffect(() => {
    if (isAndroid) return
    return window.libretv.stealth.onAutoPause(() => {
      useMusicStore.getState().pause()
    })
  }, [])

  // 进入视频播放页时暂停音乐，避免两路声音叠加
  useEffect(() => {
    if (location.pathname.startsWith('/watch/') || location.pathname.startsWith('/live-watch')) {
      useMusicStore.getState().pause()
    }
  }, [location.pathname])

  // 播放失败（版权链、网络、直播断流）统一走 Toast
  useEffect(() => {
    if (musicError) useAppStore.getState().toastShow(musicError, 'error')
  }, [musicError])

  // 播放页全屏（桌面内嵌播放器；安卓会立即唤起原生 Activity，不留页面）
  const immersive = location.pathname.startsWith('/watch/') || location.pathname.startsWith('/live-watch')
  // 全屏音乐播放器：隐藏侧栏/底部导航，保留窗口控制
  const musicImmersive = location.pathname === '/music/now'

  // 桌面端伪装层：常驻遮罩，模板只在真正进入/预览时加载
  const stealthLayer = isAndroid ? null : (
    <>
      <div id="stealth-cover" />
      {(stealthActive || Boolean(stealthPreview)) && (
        <Suspense fallback={null}>
          <StealthOverlay />
        </Suspense>
      )}
    </>
  )

  const routes = (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/discover" element={<DiscoverPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/detail/:sourceId/:vodId" element={<DetailPage />} />
        <Route path="/live" element={<LivePage />} />
        <Route path="/favorites" element={<FavoritesPage />} />
        <Route path="/downloads" element={<DownloadsPage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/sources" element={<SourcesPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/music" element={<MusicHomePage />} />
        <Route path="/music/discover" element={<MusicDiscoverPage />} />
        <Route path="/music/library" element={<MusicLibraryPage />} />
        <Route path="/music/favorites" element={<MusicLibraryPage initialTab="favorites" />} />
        <Route path="/music/recent" element={<MusicLibraryPage initialTab="recent" />} />
        <Route path="/music/radio" element={<MusicRadioPage />} />
        <Route path="/music/playlist/:id" element={<MusicPlaylistPage />} />
        <Route path="/mine" element={<MinePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  )

  if (isAndroid) {
    if (immersive) {
      return (
        <div className="flex h-full flex-col bg-black" style={{ paddingTop: 'var(--safe-top, env(safe-area-inset-top))' }}>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/watch/:sourceId/:vodId" element={<PlayerPage />} />
              <Route path="/live-watch" element={<LivePlayerPage />} />
            </Routes>
          </Suspense>
          <SpatialNavigation />
          <Toast />
        </div>
      )
    }
    if (musicImmersive) {
      return (
        <div
          className="flex h-full flex-col bg-ink-1000"
          style={{
            paddingTop: 'var(--safe-top, env(safe-area-inset-top))',
            paddingBottom: 'var(--safe-bottom, env(safe-area-inset-bottom))'
          }}
        >
          <div className="min-h-0 flex-1">
            <Suspense fallback={<PageFallback />}>
              <NowPlayingPage />
            </Suspense>
          </div>
          <SpatialNavigation />
          <Toast />
        </div>
      )
    }
    return (
      <div
        className="tv-app-shell flex h-full bg-canvas"
        style={{ paddingTop: 'calc(var(--safe-top, env(safe-area-inset-top)) + var(--tv-safe-y, 0px))' }}
      >
        {tvLayout && <Sidebar />}
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            <div key={location.pathname} className="page-enter">
              {routes}
            </div>
          </main>
          <MiniPlayer compact={!tvLayout} />
          {!tvLayout && !location.pathname.startsWith('/detail/') && <BottomNav />}
        </div>
        <SpatialNavigation />
        <Toast />
      </div>
    )
  }

  if (immersive) {
    return (
      <div className="flex h-full flex-col bg-black">
        <TitleBar minimal />
        <div className="min-h-0 flex-1">
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/watch/:sourceId/:vodId" element={<PlayerPage />} />
              <Route path="/live-watch" element={<LivePlayerPage />} />
            </Routes>
          </Suspense>
        </div>
        <SpatialNavigation />
        <Toast />
        {stealthLayer}
      </div>
    )
  }

  if (musicImmersive) {
    return (
      <div className="flex h-full flex-col bg-ink-1000">
        <TitleBar minimal />
        <div className="min-h-0 flex-1">
          <Suspense fallback={<PageFallback />}>
            <NowPlayingPage />
          </Suspense>
        </div>
        <SpatialNavigation />
        <Toast />
        {stealthLayer}
      </div>
    )
  }

  return (
    <div className="relative flex h-full flex-col bg-canvas">
      <TitleBar />
      <div className="tv-app-shell relative z-10 flex min-h-0 flex-1 gap-0">
        <Sidebar />
        <div className="canvas-shell relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <main className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
            <div key={location.pathname} className="page-enter">
              {routes}
            </div>
          </main>
          <MiniPlayer />
        </div>
      </div>
      <SpatialNavigation />
      <Toast />
      {stealthLayer}
    </div>
  )
}
