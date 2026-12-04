import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import UnoCSS from '@unocss/vite'
import path from 'path'
import fs from 'fs'
import electron from 'vite-plugin-electron'
import { variantAliases } from '../../packages/desktop-ui/variant/alias.js'

// 直接复制 electron/*.cjs → dist-electron/，不做任何编译。
// vite-plugin-electron 0.29.x 会把 preload 编译成 ESM（import 语法）并追加乱码，
// 但 Electron sandbox 预加载脚本必须用 CJS，这里绕过它的编译输出。
// drpy-sandbox/drpy-shell 同理：utilityProcess.fork 的入口不进 Rollup bundle
// （gateway 只 require 引用），必须随构建拷到 dist-electron/ 旁（2026-09-28 审查 Critical 1）。
// vite 加载本文件时用 esbuild 打包：**顶层 const 在打包产物里不可靠**（求值期
// 可能拿到 undefined，见 copyPreloadPlugin 崩溃），插件用的常量一律内联进工厂函数。
function copyPreloadPlugin() {
  const COPY_CJS_FILES = ['preload.cjs', 'drpy-sandbox.cjs', 'drpy-shell.cjs']
  const copy = () => {
    for (const name of COPY_CJS_FILES) {
      const src = path.resolve(__dirname, 'electron', name)
      const dest = path.resolve(__dirname, 'dist-electron', name)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(src, dest)
    }
    console.log('[copy-preload] copied to dist-electron/:', COPY_CJS_FILES.join(' '))
  }
  const srcs = COPY_CJS_FILES.map(name => path.resolve(__dirname, 'electron', name))
  return {
    name: 'copy-preload',
    configResolved() {
      copy()
    },
    configureServer(server) {
      server.watcher.on('change', (file) => {
        if (srcs.includes(path.resolve(file))) {
          copy()
          server.ws.send({ type: 'full-reload' })
        }
      })
    },
  }
}

// https://vitejs.dev/config/
// 参考 D:\wlsk\singer-memorial\apps\desktop\vite-plugin-electron 双入口配置。
// 端口 2000：避开现有 H5 dev 的 9423 / Vite 默认 5173。
export default defineConfig(() => {
  // 构建变体：未设置 VITE_APP_VARIANT 时走全量入口，行为与今天完全一致。
  const minimal = process.env.VITE_APP_VARIANT === 'minimal'
  const uiRoot = path.resolve(__dirname, '../../packages/desktop-ui/src')
  return {
  plugins: [
    vue(),
    vueJsx(),
    // 共享 shortcuts/主题在 app-core/uno.config.ts；vite root 在 apps/desktop，
    // UnoCSS 默认向上查找不会进 packages/，必须显式指定 configFile
    UnoCSS({ configFile: path.resolve(__dirname, '../../packages/app-core/uno.config.ts') }),
    electron([
      {
        // Main process
        entry: 'electron/main.js',
        onstart(options) {
          options.startup()
        },
        vite: {
          // 主进程用 __MINIMAL__ 区分极简版（托盘菜单、窗口标题），构建期常量替换。
          define: { __MINIMAL__: JSON.stringify(minimal) },
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['electron', 'socket.io', 'webtorrent', 'parse-torrent', 'ffmpeg-static'],
            },
          },
        },
      },
    ]),
    copyPreloadPlugin(),
  ],
  // 版本号供极简关于页使用；显式 define 避免依赖 .env 是否存在。
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(
      JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8')).version,
    ),
  },
  resolve: {
    alias: [
      // 变体入口：全量 index.ts / 极简 index.minimal.ts，仅替换裸包名。
      ...variantAliases(uiRoot, minimal),
      // @/ 指向 src/（Task 7 monorepo: data/ 视频副本删除，改用 @zplayer/shared/*）。
      // 注意：alias 是全局的 —— @zplayer/app-core 包内禁止写 '@/xxx'，否则会被解析成 apps/desktop/src/xxx。
      { find: '@', replacement: uiRoot },
    ],
    // Monorepo: shared 与 desktop 各自装了一份 pinia（peer 解析不同），生产构建会把两份 Pinia 打进同一 bundle。
    // createPinia/app.use 注册到一份实例，而 shared 的 store 用另一份实例的 activePinia，导致 undefined._s 黑屏。
    // 强制所有 import 统一解析到项目根（apps/desktop）的同一副本，与 dev 预打包行为一致。
    // naive-ui 为引入 app-core 后新增：包内组件（SearchInput）用到 NInput，不 dedupe 会打出两份 naive-ui。
    dedupe: ['pinia', 'pinia-plugin-persistedstate', 'vue', 'naive-ui'],
  },
  optimizeDeps: {
    // app-core 是 workspace 源码包（exports 直接指向 .ts / .vue），必须排除预打包：
    // esbuild 预打包不会走 plugin-vue，包内 SearchInput.vue 会解析失败。
    exclude: ['@zplayer/app-core', '@zplayer/desktop-ui', '@motion-effects/vue'],
  },
  build: {
    // 多入口：主窗口 index.html + 桌面宠物悬浮窗 pet.html（透明无边框小窗）
    //  + 桌面歌词 lyric.html + 启动画面 boot.html（首启加载动画，见 src/boot/main.ts）
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        // 极简版没有桌宠/桌面歌词窗口，不产出对应入口。
        ...(minimal ? {} : {
          pet: path.resolve(__dirname, 'pet.html'),
          lyric: path.resolve(__dirname, 'lyric.html'),
        }),
        // 启动画面独立小 chunk：主包（4.85MB）解析期间 Electron 画不出东西，
        // 页面与脚本必须与主包完全解耦，才能先一步把画面画出来。
        boot: path.resolve(__dirname, 'boot.html'),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 2000,
    strictPort: true,
    watch: {
      ignored: ['**/release/**'],
    },
    // app-core 在 workspace 根之外（相对本 app），dev server 默认 fs 限制会拦截其源码请求
    fs: {
      allow: [path.resolve(__dirname, '../..')],
    },
  },
  }
})
