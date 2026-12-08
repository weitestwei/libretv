import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@renderer': resolve(import.meta.dirname, 'src/renderer/src')
    }
  },
  test: {
    environment: 'node',
    // 限制并发，避免 Windows 磁盘 fixture 和模块冷加载争抢资源而误超时。
    maxWorkers: 4,
    include: ['src/**/*.test.ts'],
    // 需要真实网络环境的集成测试默认排除，用 `npm run test:integration` 单独运行
    exclude: ['**/node_modules/**', '**/*.real.test.ts']
  }
})
