/**
 * 安卓返回键处理：MainActivity 会调用 window.__androidBack()，
 * 返回 true 表示页面已消费（例如关闭浮层），false 则由原生处理（后退/退出）。
 */
let handler: (() => boolean) | null = null

export function installAndroidBackHandler(): void {
  window.__androidBack = () => {
    if (handler && handler()) return true
    // 播放页/全屏浮层由各自页面通过 registerAndroidBackHandler 优先处理
    return false
  }
}

/** 页面可注册自己的返回键处理（返回 true 表示已消费） */
export function registerAndroidBackHandler(fn: (() => boolean) | null): void {
  handler = fn
}
