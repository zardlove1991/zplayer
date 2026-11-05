import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import UnoCSS from '@unocss/vite'
import { fileURLToPath } from 'node:url'

const host = process.env.TAURI_DEV_HOST

// P2 核心壳：渲染层与 apps/desktop 同构（同一 packages/desktop-ui），无 electron 插件。
// 端口 2011（P0 已定，避让 TV 2001 / Electron 2000 / H5 9423）。
// UnoCSS 共享 shortcuts/主题在 app-core/uno.config.ts——vite root 在 apps/desktop-tauri，
// UnoCSS 默认向上查找不会进 packages/，必须显式指定 configFile（desktop 同款）。
export default defineConfig({
  plugins: [
    vue(),
    vueJsx(),
    UnoCSS({ configFile: fileURLToPath(new URL('../../packages/app-core/uno.config.ts', import.meta.url)) }),
  ],
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../../packages/desktop-ui/src', import.meta.url)),
    },
    dedupe: ['pinia', 'pinia-plugin-persistedstate', 'vue', 'naive-ui'],
  },
  optimizeDeps: {
    exclude: ['@zplayer/app-core', '@zplayer/desktop-ui'],
  },
  server: {
    host: host || '127.0.0.1',
    port: 2011,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
})
