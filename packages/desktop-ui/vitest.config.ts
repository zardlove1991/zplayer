import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'node',
    setupFiles: ['./test-setup.ts'],
    // 包 dist 入口带 side-effect CSS import，Node 原生加载 .css 会抛 Unknown extension；
    // inline 让 Vite 转换该依赖（CSS 变空模块）。
    server: { deps: { inline: ['@motion-effects/vue'] } },
  },
})
