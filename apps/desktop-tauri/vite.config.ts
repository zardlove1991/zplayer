import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import UnoCSS from '@unocss/vite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { variantAliases } from '../../packages/desktop-ui/variant/alias.js'

const host = process.env.TAURI_DEV_HOST

// P2 核心壳：渲染层与 apps/desktop 同构（同一 packages/desktop-ui），无 electron 插件。
// 端口 2011（P0 已定，避让 TV 2001 / Electron 2000 / H5 9423）。
// UnoCSS 共享 shortcuts/主题在 app-core/uno.config.ts——vite root 在 apps/desktop-tauri，
// UnoCSS 默认向上查找不会进 packages/，必须显式指定 configFile（desktop 同款）。
export default defineConfig(() => {
  // 构建变体：未设置 VITE_APP_VARIANT 时走全量入口，行为与今天完全一致。
  const minimal = process.env.VITE_APP_VARIANT === 'minimal'
  const uiRoot = fileURLToPath(new URL('../../packages/desktop-ui/src', import.meta.url))
  // 版本号供极简关于页使用；显式 define 避免依赖 .env 是否存在。
  const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')).version
  return {
  plugins: [
    vue(),
    vueJsx(),
    UnoCSS({ configFile: fileURLToPath(new URL('../../packages/app-core/uno.config.ts', import.meta.url)) }),
  ],
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(version),
  },
  resolve: {
    alias: [
      // 变体入口：全量 index.ts / 极简 index.minimal.ts，仅替换裸包名。
      ...variantAliases(uiRoot, minimal),
      { find: '@', replacement: uiRoot },
    ],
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
    // 多入口：主窗口 index.html + 桌面宠物悬浮窗 pet.html（透明无边框小窗）
    //  + 桌面歌词 lyric.html + 启动画面 boot.html（首启加载动画，见 src/boot/main.ts）。
    // 与 apps/desktop 四入口同构：Rust 侧按文件名建窗（boot 静态窗 url=boot.html、
    // pet/lyric 走 WebviewUrl::App），四个 html 必须都产在 frontendDist 根上。
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        // 极简版没有桌宠/桌面歌词窗口，不产出对应入口。
        ...(minimal ? {} : {
          pet: fileURLToPath(new URL('./pet.html', import.meta.url)),
          lyric: fileURLToPath(new URL('./lyric.html', import.meta.url)),
        }),
        // 启动画面独立小 chunk：主包（数 MB）解析期间窗口画不出东西，
        // 页面与脚本必须与主包完全解耦，才能先一步把画面画出来。
        boot: fileURLToPath(new URL('./boot.html', import.meta.url)),
      },
    },
  },
  }
})
