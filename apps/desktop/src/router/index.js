import { nextTick } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import HomeView from '../views/Home.vue'
import DetailView from '../views/Detail.vue'
import PlayerView from '../views/Player.vue'
import SearchView from '../views/Search.vue'
import SourcesView from '../views/Sources.vue'
import FavoritesView from '../views/Favorites.vue'
import SettingsView from '../views/Settings.vue'

const routes = [
  { path: '/', name: 'Home', component: HomeView, meta: { keepAlive: true, title: '首页' } },
  { path: '/detail/:id', name: 'Detail', component: DetailView, meta: { title: '详情' } },
  { path: '/player/:id', name: 'Player', component: PlayerView, meta: { title: '播放' } },
  { path: '/search', name: 'Search', component: SearchView, meta: { keepAlive: true, title: '搜索' } },
  { path: '/sources', name: 'Sources', component: SourcesView, meta: { keepAlive: true, title: '源管理' } },
  { path: '/favorites', name: 'Favorites', component: FavoritesView, meta: { keepAlive: true, title: '收藏' } },
  { path: '/settings', name: 'Settings', component: SettingsView, meta: { keepAlive: true, title: '设置' } },
]

const scrollPositions = new Map()

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
  scrollBehavior(to, from, savedPosition) {
    const container = document.querySelector('.main-content')
    if (container) scrollPositions.set(from.fullPath, container.scrollTop)

    return new Promise((resolve) => {
      nextTick(() => {
        const el = document.querySelector('.main-content')
        if (!el) { resolve({ top: 0 }); return }
        if (to.meta?.keepAlive) {
          const saved = scrollPositions.get(to.fullPath)
          if (saved !== undefined) { el.scrollTop = saved; resolve({ left: 0, top: saved }); return }
        }
        el.scrollTop = 0
        resolve({ top: 0 })
      })
    })
  },
})

export default router
