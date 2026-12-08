#!/usr/bin/env node
/**
 * 安卓端移动界面构建脚本：
 *  1) 用 vite.android.config.mts 构建 React 界面（平台标识 android）
 *  2) 输出到 android/app/src/main/assets/web/
 * 用法: node scripts/build-android-web.mjs
 */
import { build } from 'vite'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renameSync, existsSync } from 'node:fs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'android/app/src/main/assets/web')

console.log('[android-web] 构建移动端界面…')
await build({
  configFile: resolve(root, 'vite.android.config.mts'),
  mode: 'production'
})

// vite 以入口文件名输出 android.html；原生侧固定加载 index.html
const built = resolve(outDir, 'android.html')
const target = resolve(outDir, 'index.html')
if (existsSync(built)) renameSync(built, target)

if (!existsSync(target)) {
  console.error('[android-web] 构建产物缺少 index.html')
  process.exit(1)
}
console.log(`[android-web] 完成 → ${outDir}`)
