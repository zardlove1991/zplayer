/**
 * 粒子形变引擎（Canvas 2D + WebGL2 双实现）
 *
 * ## 为什么放在 shared 的子路径而不是顶层 `.`
 *
 * 顶层 `src/index.ts` 只 re-export core。引擎刻意走 `@zplayer/shared/particle`
 * 独立子路径，理由和 video/music 一样：**引擎要被"产物体积敏感"的场景单独取用**。
 * 目前有两个引用方，诉求完全不同：
 *
 *   - 落地页深底粒子区块（apps/landing）：GPU 主用 + Canvas 2D 兜底；
 *   - 桌面端启动画面（apps/desktop 的 boot.html）：**独立小 bundle**，
 *     必须能在主包（4.85MB）还在解析时就把画面画出来 ——
 *     一旦它顺带把 shared 的其它模块拉进产物，启动画面本身就慢了，失去意义。
 *
 * ## 零依赖是硬约束
 *
 * `canvas.ts` / `gpu.ts` 不 import 任何包内或包外模块（只互相引用 + 类型）。
 * 这不是巧合，是为了让上面两个场景都能安全地单独打包。新增功能时不要把
 * 外部依赖引进来 —— 需要工具函数就地实现，不要从 core 里 import。
 */

export * from './canvas'
export * from './gpu'
