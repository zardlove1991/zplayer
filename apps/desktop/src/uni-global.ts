// apps/desktop/src/uni-global.ts
// 组合现有 uni-shim/（nav/ui/storage）成 uni 对象，main.js 注入 window.uni。
// 让 shared/video 或 desktop views/ 调用 uni.xxx 时走 desktop shim：
// - navigateTo 等 → vue-router（nav shim，需 main.js 先 setRouter）
// - showToast/showModal → naive-ui（ui shim，通过 emitter）
// - getStorageSync 等 → localStorage（storage shim）

import * as ui from '@zplayer/app-core/uni-shim/ui'
// nav / storage 已下沉到 @zplayer/app-core（两端 0% 差异）
import * as nav from '@zplayer/app-core/uni-shim/nav'
import * as storage from '@zplayer/app-core/uni-shim/storage'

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

declare global {
  interface Window {
    uni: ReturnType<typeof createUniGlobal>
  }
}
