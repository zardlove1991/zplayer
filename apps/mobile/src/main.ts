import { createVersionedStorageLike, setPlatformHttp, setPlatformStorage  } from '@zplayer/shared/core'
// emby store 自绑定 server-lookup（adapter 已与 pinia 解耦，启动期必须加载注册）
import '@zplayer/shared/emby'
import { setVideoCachePlatform } from '@zplayer/shared/video-cache'
import { videoCachePlatform } from './utils/cache-video/fs-adapter'

import { createPinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createSSRApp } from 'vue'
import { proxyResourceUrl, proxyUrl, streamRequest, UniHttpClient } from './api/http'
import { setupNovelLocalIO } from './utils/novel-local-io'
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

// 注入 video-cache 平台缝（C11）：缓存根 '_doc/zplayer/下载'（plus.io 沙盒）+ 磁盘探测。
// 必须在任何 store/queue 使用前（模块顶层，与 setPlatformHttp 同位）。
setVideoCachePlatform(videoCachePlatform)

// 本地 TXT 导入（site=local 伪书源）的平台 IO：H5 IndexedDB / APP _doc 文件
setupNovelLocalIO()

// 注入 PlatformStorage：EPG 缓存等 shared store 内部调 getStorageSync/setStorageSync。
setPlatformStorage({
  getSync: <T = any>(key: string) => uni.getStorageSync<T>(key),
  setSync: (key: string, value: any) => uni.setStorageSync(key, value),
  removeSync: (key: string) => uni.removeStorageSync(key),
})

const pinia = createPinia()
// persist storage 套版本化包装器：已登记 store 走信封 {__v,data} + 逐级迁移；未登记 store 逐字节直通（零行为变化）
pinia.use(createPersistedState({
  storage: createVersionedStorageLike({
    getItem: (key: string) => uni.getStorageSync(key) || null,
    setItem: (key: string, value: string) => uni.setStorageSync(key, value),
    removeItem: (key: string) => uni.removeStorageSync(key),
  }),
}))

export function createApp() {
  const app = createSSRApp(App)
  app.use(pinia)
  return { app }
}
