import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerIpc } from './ipc'
import { IPC } from '@shared/ipc'
import { isSupportedSource } from '@shared/dyxia'
import { initStore, saveNow } from './store'
import { startProxy, stopProxy } from './proxy'
import { initStealth } from './stealth'
import { warmHome } from './homeCache'

let mainWindow: BrowserWindow | null = null
let splashWindow: BrowserWindow | null = null
let splashFallback: NodeJS.Timeout | null = null
const devRendererUrl = process.env.ELECTRON_RENDERER_URL

function isTrustedRendererUrl(value: string): boolean {
  if (devRendererUrl) {
    try {
      const expected = new URL(devRendererUrl)
      const actual = new URL(value)
      return actual.origin === expected.origin && actual.pathname.startsWith(expected.pathname)
    } catch {
      return false
    }
  }
  try {
    const actual = new URL(value)
    const expected = resolve(__dirname, '../renderer/index.html')
    return actual.protocol === 'file:' && fileURLToPath(actual) === expected
  } catch {
    return false
  }
}

function isTrustedSender(event: Electron.IpcMainInvokeEvent): boolean {
  return Boolean(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === event.sender.mainFrame &&
      isTrustedRendererUrl(event.senderFrame.url)
  )
}

function createSplashWindow(): void {
  if (splashWindow && !splashWindow.isDestroyed()) return
  splashWindow = new BrowserWindow({
    width: 420,
    height: 260,
    frame: false,
    resizable: false,
    movable: true,
    show: true,
    center: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    backgroundColor: '#07090f',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  splashWindow.on('closed', () => {
    splashWindow = null
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    void splashWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}/splash.html`)
  } else {
    void splashWindow.loadFile(join(__dirname, '../renderer/splash.html'))
  }
}

function closeSplash(): void {
  if (splashFallback) {
    clearTimeout(splashFallback)
    splashFallback = null
  }
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close()
  splashWindow = null
}

function showMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show()
  closeSplash()
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    return
  }

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    // 允许拉到接近手机宽度：渲染层在窄窗下自动切换为图标侧栏与单列布局
    minWidth: 400,
    minHeight: 300,
    show: false,
    frame: false,
    backgroundColor: '#07090f',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // 渲染层首帧就绪后等 React 提交信号；最多再等 1.5s 兜底
  mainWindow.once('ready-to-show', () => {
    if (splashFallback) clearTimeout(splashFallback)
    splashFallback = setTimeout(showMainWindow, 1500)
  })
  splashFallback = setTimeout(showMainWindow, 15000)

  // 系统级最大化/还原（双击标题栏、Win+↑、贴边吸附）同步给渲染层
  const notifyMaximized = (value: boolean): void => {
    mainWindow?.webContents.send(IPC.windowMaximizedChanged, value)
  }
  mainWindow.on('maximize', () => notifyMaximized(true))
  mainWindow.on('unmaximize', () => notifyMaximized(false))
  mainWindow.on('closed', () => {
    mainWindow = null
    closeSplash()
  })
  mainWindow.webContents.on('render-process-gone', () => {
    closeSplash()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show()
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isTrustedRendererUrl(url)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })

  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault()
  })

  // External links use the system browser; renderer windows are never created.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  initStealth(mainWindow)
}

// 渲染层 React 首次提交后主动通知；比 ready-to-show（首帧可能是空白背景）更贴近可用状态
  ipcMain.on(IPC.appReady, (event) => {
    if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents &&
      event.senderFrame === event.sender.mainFrame && isTrustedRendererUrl(event.senderFrame.url)) {
      showMainWindow()
    }
  })


app.whenReady().then(() => {
  const db = initStore()
  registerIpc(isTrustedSender)

  // 启动预热：与 Electron 窗口/渲染进程启动重叠，首页首次请求可直接命中
  void warmHome(db.settings, db.sources.filter((s) => s.enabled && isSupportedSource(s)))

  createSplashWindow()
  createWindow()

  // 代理只服务播放，不参与首屏；并行启动，proxyInfo 调用会等待它完成
  void startProxy().catch((err) => {
    console.error('[proxy] 启动失败', err)
  })

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createSplashWindow()
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  closeSplash()
  try {
    saveNow()
  } catch {
    /* ignore */
  }
  stopProxy()
})
