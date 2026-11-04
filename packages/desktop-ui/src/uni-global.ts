// apps/desktop/src/uni-global.ts
// 共享 createUniGlobal 已下沉到 @zplayer/app-core/uni-shim（期 2c 落地后两端完全一致）。
// main.js 注入 window.uni:让 shared/video 或 desktop views/ 调用 uni.xxx 走 shim:
//   - navigateTo / navigateBack → vue-router（依赖 main.js 先 setRouter）
//   - showToast / showModal → 事件总线 + ToastHost 组件渲染
//   - getStorageSync 等 → localStorage

export { createUniGlobal } from '@zplayer/app-core/uni-shim'