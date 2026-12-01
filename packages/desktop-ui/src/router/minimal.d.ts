// router/minimal.js 的相邻类型声明（与 router/index.d.ts 同形态：极简 router 实现为 JS，
// 类型按 vue-router Router 处理，供 createDesktopApp.minimal.ts 的 push 注入使用）。
declare const router: import('vue-router').Router
export default router
