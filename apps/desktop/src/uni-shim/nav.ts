/**
 * uni-shim/nav —— uni.navigateTo / navigateBack / switchTab / reLaunch 桌面化。
 *
 * 桌面端用 vue-router。这组 shim 仅在复制过来的 composable/store 用到时生效。
 * 通过 getRouter() 注入（由 main.js 启动时调用 setRouter）。
 */
import type { Router } from 'vue-router'

let _router: Router | null = null

export function setRouter(router: Router) {
  _router = router
}

export function getRouter(): Router | null {
  return _router
}

export function navigateTo(options: { url: string }) {
  const url = options.url
  if (_router) {
    // 主项目 url 形如 /pages-sub/detail/index?id=xxx，桌面端路由不同，由调用方适配
    _router.push(url)
  } else {
    window.location.hash = url
  }
}

export function navigateBack(_options?: { delta?: number }) {
  if (_router) _router.back()
  else window.history.back()
}

export function switchTab(options: { url: string }) {
  if (_router) _router.push(options.url)
  else window.location.hash = options.url
}

export function reLaunch(options: { url: string }) {
  if (_router) _router.replace(options.url)
  else window.location.href = options.url
}
