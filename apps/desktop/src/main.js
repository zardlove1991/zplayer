import { createApp } from 'vue'
import { createPinia } from 'pinia'
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'
import './style.css'
import App from './App.vue'
import router from './router'

// Naive UI + 图标
import NaiveUi from 'naive-ui'
import { setRouter } from './uni-shim/nav'

const app = createApp(App)

const pinia = createPinia()
// 注册 persist 插件：stores 里的 persist: true 才能把数据持久化到 localStorage
pinia.use(piniaPluginPersistedstate)
app.use(pinia)
app.use(NaiveUi)
app.use(router)

// 把 router 注入 uni-shim/nav，让复制过来的 composable 若调用 uni.navigateTo 也能走 vue-router
setRouter(router)

app.mount('#app')
