import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import path from 'path'
import electron from 'vite-plugin-electron'

// https://vitejs.dev/config/
// 参考 D:\wlsk\singer-memorial\apps\desktop\vite-plugin-electron 双入口配置。
// 端口 2000：避开现有 H5 dev 的 9423 / Vite 默认 5173。
export default defineConfig({
  plugins: [
    vue(),
    vueJsx(),
    electron([
      {
        // Main process
        entry: 'electron/main.js',
        onstart(options) {
          options.startup()
        },
        vite: {
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              external: ['electron'],
            },
          },
        },
      },
      {
        // Preload scripts - CommonJS 格式
        entry: 'electron/preload.js',
        onstart(options) {
          options.reload()
        },
        vite: {
          build: {
            outDir: 'dist-electron',
            lib: {
              entry: 'electron/preload.js',
              formats: ['cjs'],
              fileName: () => 'preload.js',
            },
            rollupOptions: {
              external: ['electron'],
              output: {
                entryFileNames: 'preload.js',
                format: 'cjs',
              },
            },
          },
        },
      },
    ]),
  ],
  resolve: {
    alias: {
      // @/ 指向 src/（Task 7 monorepo: data/ 视频副本删除，改用 @zplayer/shared/*）。
      // - @/api/http → src/api/http.ts（FetchHttpClient, Task 7 改造）
      // - @/uni-shim/* → src/uni-shim/（nav/ui/storage）
      // - @/utils/m3u8-ad-strip/ad-strip-loader → src/utils/m3u8-ad-strip/（desktop 特有 hls.js loader）
      // - 其余（@/adapters|stores|composables|utils）已改 @zplayer/shared/*，不依赖 @ alias
      '@': path.resolve(__dirname, 'src'),
    },
  },
  define: {
    __INCLUDE_DEFAULT_SOURCES__: JSON.stringify(process.env.VITE_DEFAULT_SOURCES !== 'false'),
  },
  server: {
    host: '127.0.0.1',
    port: 2000,
    strictPort: true,
  },
})
