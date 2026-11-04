// vitest 优先读 vitest.config.ts，不加载含 vite-plugin-electron 的 vite.config.js，
// 否则测试会触发 electron main/preload 构建导致挂起。
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  server: {
    host: '127.0.0.1',
  },
  resolve: {
    alias: [
      { find: /^@\/platform\/electron$/, replacement: fileURLToPath(new URL('./src/platform/electron.ts', import.meta.url)) },
      { find: '@', replacement: fileURLToPath(new URL('../../packages/desktop-ui/src', import.meta.url)) },
    ],
  },
  test: {
    environment: 'node',
    setupFiles: ['./test-setup.ts'],
  },
})
