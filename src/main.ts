import { createSSRApp } from 'vue'
import { createPinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import App from './App.vue'
import 'uno.css'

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
