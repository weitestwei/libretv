import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import App from './App'
import './assets/global.css'
import './assets/tv.css'
import { applyTvNavigation } from './lib/tvMode'
import { androidApi, installAndroidBridge } from './mobile/androidBridge'
import { installAndroidBackHandler } from './mobile/backHandler'

// 先安装原生桥，再渲染界面（页面组件初始化时就会调用 window.libretv）
installAndroidBridge()
installAndroidBackHandler()

// 移动端样式钩子：global.css 里所有 [data-platform='android'] 规则生效
document.documentElement.dataset.platform = 'android'
applyTvNavigation()

const rootEl = document.getElementById('root')!

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </React.StrictMode>
)

// React 第一次提交后再撤原生启动页；固定延时会在低端机上提前露出黑屏
let readySent = false
const markReady = (): void => {
  if (readySent) return
  readySent = true
  void androidApi.system.ready().catch(() => undefined)
}
const observer = new MutationObserver(() => {
  if (rootEl.childElementCount > 0) {
    observer.disconnect()
    requestAnimationFrame(() => requestAnimationFrame(markReady))
  }
})
observer.observe(rootEl, { childList: true })
