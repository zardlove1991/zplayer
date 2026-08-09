import { createApp } from 'vue'
import { createPinia } from 'pinia'
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'
import { setPlatformHttp } from '@zplayer/shared/core'
import { FetchHttpClient, proxyUrl, proxyResourceUrl, streamRequest } from './api/http'
import { createUniGlobal } from './uni-global'
import './style.css'
import App from './App.vue'
import router from './router'

// Naive UI + 图标
import NaiveUi from 'naive-ui'
import { setRouter } from './uni-shim/nav'

// 注入 PlatformHttp：FetchHttpClient fetch 包装（Electron 完整 Chromium 无 CORS/ATS，请求直连），
// proxyUrl/proxyResourceUrl 原样返回（无需 /__proxy/）。任何 store/adapter 调用 http 前执行（模块顶层最早）。
setPlatformHttp({
  client: new FetchHttpClient(),
  proxyUrl,
  proxyResourceUrl,
  streamRequest,
})

const app = createApp(App)

const pinia = createPinia()
// 注册 persist 插件：stores 里的 persist: true 才能把数据持久化到 localStorage
pinia.use(piniaPluginPersistedstate)
app.use(pinia)
app.use(NaiveUi)
app.use(router)

// 把 router 注入 uni-shim/nav，让复制过来的 composable 若调用 uni.navigateTo 也能走 vue-router
setRouter(router)
// 注入 window.uni：组合 uni-shim（nav/ui/storage），让 shared/video + desktop views/ 调用 uni.xxx 走 shim
window.uni = createUniGlobal()

app.mount('#app')
