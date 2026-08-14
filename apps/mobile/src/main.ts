import { createSSRApp } from 'vue'
import { createPinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { setPlatformHttp } from '@zplayer/shared/core'
import { setPlatformStorage } from '@zplayer/shared/core'
import { UniHttpClient, proxyUrl, proxyResourceUrl, streamRequest } from './api/http'
import App from './App.vue'
import 'uno.css'

// 注入 PlatformHttp：任何 store/adapter 调用 http 前执行（模块顶层 = main.ts 加载时立即注入，最早）。
// UniHttpClient 实现 shared 的 HttpClient 接口（uni.request 包装）；proxyUrl/proxyResourceUrl 是 mobile 的 /__proxy/ 代理。
// streamRequest 是 AI SSE 流式传输层（H5 fetch / APP plus.net XHR），未实现时 shared/ai 自动降级为非流式。
setPlatformHttp({
  client: new UniHttpClient(),
  proxyUrl,
  proxyResourceUrl,
  streamRequest,
})

// 注入 PlatformStorage：EPG 缓存等 shared store 内部调 getStorageSync/setStorageSync。
setPlatformStorage({
  getSync: <T = any>(key: string) => uni.getStorageSync<T>(key),
  setSync: (key: string, value: any) => uni.setStorageSync(key, value),
  removeSync: (key: string) => uni.removeStorageSync(key),
})

const pinia = createPinia()
pinia.use(createPersistedState({
  storage: {
    getItem: (key: string) => uni.getStorageSync(key) || null,
    setItem: (key: string, value: string) => uni.setStorageSync(key, value),
    removeItem: (key: string) => uni.removeStorageSync(key),
  },
}))

export function createApp() {
  const app = createSSRApp(App)
  app.use(pinia)
  return { app }
}
