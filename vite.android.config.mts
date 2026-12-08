import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * 安卓端 WebView 内的 React 界面构建。
 * 与 electron.vite.config.mts 的 renderer 配置一致，额外：
 *  - base: './'（file:// 加载）
 *  - define __PLATFORM__ = 'android'
 *  - 输出到 android/app/src/main/assets/web
 */
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  base: './',
  publicDir: resolve(import.meta.dirname, 'src/renderer/public'),
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@renderer': resolve(import.meta.dirname, 'src/renderer/src')
    }
  },
  plugins: [react()],
  define: {
    __PLATFORM__: JSON.stringify('android')
  },
  build: {
    // 保留 Vite 5 的浏览器基线，避免 Vite 8 默认目标抬高 Android WebView 要求。
    target: ['chrome87', 'edge88', 'firefox78', 'safari14'],
    cssTarget: 'chrome87',
    minify: 'oxc',
    outDir: resolve(import.meta.dirname, 'android/app/src/main/assets/web'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1600,
    assetsDir: 'assets',
    rolldownOptions: {
      input: resolve(import.meta.dirname, 'src/renderer/android.html')
    }
  }
})
