import { nextTick } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import { minimalRoutes } from './minimal-routes'

// 极简构建 router：与全量 router/index.js 同款滚动行为与错误兜底，
// 仅路由表换成 minimalRoutes（不抽公共模块，两份各自可读）。
const scrollPositions = new Map()

const router = createRouter({
  // Electron production 经 file:// 加载 dist/index.html：web history 会把整条
  // 文件路径当初始路由，hash history 始终从 "/" 启动。
  history: createWebHashHistory(import.meta.env.BASE_URL),
  routes: minimalRoutes,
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

// 动态 chunk 加载失败（包损坏/磁盘错误等）会让路由切换静默卡死。
// 兜底：重载一次重取全部 chunk，sessionStorage 防失败循环。
let reloadAttempted = false
router.onError((error, to) => {
  console.error('[router] navigation failed:', to?.fullPath, error)
  if (!reloadAttempted && !sessionStorage.getItem('__router_reload__')) {
    reloadAttempted = true
    try { sessionStorage.setItem('__router_reload__', '1') } catch {}
    window.location.reload()
  }
})