import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** 真实网络集成测试专用配置（不参与默认 npm test） */
export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared')
    }
  },
  test: {
    environment: 'node',
    include: ['src/main/integration.real.test.ts'],
    testTimeout: 120000
  }
})
