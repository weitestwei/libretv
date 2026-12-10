/**
 * 安卓返回键处理：MainActivity 会调用 window.__androidBack()，
 * 返回 true 表示页面已消费（例如关闭浮层），false 则由原生处理（后退/退出）。
 */
type AndroidBackHandler = () => boolean

interface HandlerEntry {
  fn: AndroidBackHandler
}

const handlers: HandlerEntry[] = []

export function installAndroidBackHandler(): void {
  window.__androidBack = () => {
    for (let index = handlers.length - 1; index >= 0; index -= 1) {
      if (handlers[index].fn()) return true
    }
    // 播放页/全屏浮层由各自页面通过 registerAndroidBackHandler 优先处理
    return false
  }
}

/** 页面可注册自己的返回键处理（返回 true 表示已消费） */
export function registerAndroidBackHandler(fn: AndroidBackHandler | null): () => void {
  if (!fn) return () => undefined

  const entry: HandlerEntry = { fn }
  handlers.push(entry)
  let registered = true
  return () => {
    if (!registered) return
    registered = false
    const index = handlers.indexOf(entry)
    if (index >= 0) handlers.splice(index, 1)
  }
}
