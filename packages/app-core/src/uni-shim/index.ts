/**
 * @zplayer/app-core/uni-shim —— 组合 ui / nav / storage 为一个 uni 对象。
 *
 * 取代两端各自维护的 apps/{desktop,tv}/src/uni-global.ts（已 100% 重复）。
 * main.js 必须在 setPlatformHttp / setAppPlatform 之后调用 setRouter(router)，
 * 否则 nav.* 会回退到 window.location.hash（旧 shim 行为保持兼容）。
 */
import * as ui from './ui'
import * as nav from './nav'
import * as storage from './storage'

export function createUniGlobal() {
  return {
    // ui
    showToast: ui.showToast,
    showModal: ui.showModal,
    showActionSheet: ui.showActionSheet,
    // nav（依赖 main.js 先 setRouter 注入 router）
    navigateTo: nav.navigateTo,
    navigateBack: nav.navigateBack,
    switchTab: nav.switchTab,
    reLaunch: nav.reLaunch,
    // storage
    getStorageSync: storage.getStorageSync,
    setStorageSync: storage.setStorageSync,
    removeStorageSync: storage.removeStorageSync,
  }
}

export type UniGlobal = ReturnType<typeof createUniGlobal>

export { setRouter, getRouter } from './nav'
export { showToast, showModal, showActionSheet, getUniShimEmitter } from './ui'
export { getStorageSync, setStorageSync, removeStorageSync } from './storage'

declare global {
  interface Window {
    uni: UniGlobal
  }
}