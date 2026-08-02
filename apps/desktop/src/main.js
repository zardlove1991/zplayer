import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './style.css'
import App from './App.vue'
import router from './router'

// Naive UI + 图标
import NaiveUi from 'naive-ui'
import { setRouter } from './uni-shim/nav'

const app = createApp(App)

const pinia = createPinia()
app.use(pinia)
app.use(NaiveUi)
app.use(router)

// 把 router 注入 uni-shim/nav，让复制过来的 composable 若调用 uni.navigateTo 也能走 vue-router
setRouter(router)

app.mount('#app')
