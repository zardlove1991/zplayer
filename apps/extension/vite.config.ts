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
})
