import { defineConfig } from 'vitest/config'
import path from 'node:path'

// 独立于 vite.config（不带 CRXJS/vue 插件）：单测只跑纯函数，node 环境即可
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
})
