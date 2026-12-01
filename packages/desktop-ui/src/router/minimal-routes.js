import HomeView from '@zplayer/app-core/views/Home.vue'

// 极简构建路由：只保留首页 / 详情 / 播放 / 搜索 / 片库 / 设置六条。
// Home 静态 import（首屏直达），其余懒加载，避免把播放器链打进首屏 chunk。
export const minimalRoutes = [
  { path: '/', name: 'Home', component: HomeView, meta: { keepAlive: true } },
  { path: '/detail/:id', name: 'Detail', component: () => import('@zplayer/app-core/views/Detail.vue') },
  { path: '/player', name: 'Player', component: () => import('../views/Player.vue') },
  { path: '/search', name: 'Search', component: () => import('../views/Search.vue'), meta: { keepAlive: true } },
  { path: '/favorites', name: 'Favorites', component: () => import('../views/library/Library.vue'), meta: { keepAlive: true } },
  { path: '/settings', name: 'Settings', component: () => import('../views/Settings.minimal.vue'), meta: { keepAlive: true } },
  { path: '/sources', redirect: { path: '/settings', query: { section: 'content-sources' } } },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]