import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const shared = resolve(import.meta.dirname, 'src/shared')
const windowsUpdateMode = process.env.LIBRETV_WINDOWS_UPDATE_MODE ?? 'signed'
if (windowsUpdateMode !== 'signed' && windowsUpdateMode !== 'manual') {
  throw new Error('LIBRETV_WINDOWS_UPDATE_MODE must be signed or manual')
}

export default defineConfig({
  main: {
    define: {
      __LIBRETV_UPDATE_URL__: JSON.stringify(process.env.LIBRETV_UPDATE_URL ?? ''),
      __LIBRETV_WINDOWS_UPDATE_MODE__: JSON.stringify(windowsUpdateMode)
    },
    build: {
      externalizeDeps: true,
      lib: { formats: ['cjs'] },
      rolldownOptions: { output: { entryFileNames: 'index.js' } }
    },
    resolve: { alias: { '@shared': shared } }
  },
  preload: {
    build: {
      // 沙箱预加载只能 require Electron；其余依赖必须打进同一个 CommonJS 文件。
      externalizeDeps: false,
      lib: { formats: ['cjs'] },
      rolldownOptions: { output: { entryFileNames: 'index.js', codeSplitting: false } }
    },
    resolve: { alias: { '@shared': shared } }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@renderer': resolve(import.meta.dirname, 'src/renderer/src')
      }
    },
    plugins: [react()],
    define: {
      __PLATFORM__: JSON.stringify('desktop')
    },
    build: {
      minify: 'oxc',
      chunkSizeWarningLimit: 1600
    }
  }
})
