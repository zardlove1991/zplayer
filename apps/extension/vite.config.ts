import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { crx } from '@crxjs/vite-plugin'
import manifest from './manifest.config'

// 端口 2002：避开 desktop 2000 / tv 2001 / h5 9423
export default defineConfig({
  plugins: [vue(), crx({ manifest })],
  server: {
    port: 2002,
  },
  build: {
    // manifest 之外的自定义扩展页（popup 结果的「浏览器播放」新标签页）
    // —— CRXJS 只构建 manifest 引用的条目，自建页要显式进 input
    rollupOptions: {
      input: {
        player: 'src/player/index.html',
      },
    },
  },
})
