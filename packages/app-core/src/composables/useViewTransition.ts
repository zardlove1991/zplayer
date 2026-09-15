/**
 * 主题切换视觉过渡（Element Plus / GitHub / Vercel 同款 View Transitions API 模式）。
 *
 * - Chrome 111+ / Edge 111+ 原生支持；其它浏览器 / 启用了 prefers-reduced-motion 的用户降级为同步硬切。
 * - 圆形扩散原点在最后一次 pointerdown 的坐标（TV 遥控器不会触发 pointerdown，
 *   CSS 兜底用 viewport 中心，过渡效果不受影响）。
 * - 端差异：两端的同一个 watch（isDark / themeColorValue）都调本模块的同一份 setter，
 *   CSS 写在共享 tokens.css，desktop / tv 自动复用。
 */

type DocWithVT = Document & {
  startViewTransition?: (cb: () => void) => unknown
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined'
      && !!window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  catch {
    return false
  }
}

let pointerBound = false

function bindPointerOrigin() {
  if (pointerBound || typeof document === 'undefined') return
  pointerBound = true
  document.documentElement.style.setProperty('--vt-x', '50%')
  document.documentElement.style.setProperty('--vt-y', '50%')
  const onPointerDown = (e: PointerEvent) => {
    const root = document.documentElement
    root.style.setProperty('--vt-x', `${e.clientX}px`)
    root.style.setProperty('--vt-y', `${e.clientY}px`)
  }
  // capture: true 让设置按钮在 stopPropagation 后仍能记录坐标
  window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
}

/**
 * 把「改 DOM 的副作用」包进 View Transition。
 * 不可用 / reduce-motion 时同步执行，无视觉变化（等同旧行为）。
 */
export function withViewTransition(mutate: () => void): void {
  bindPointerOrigin()
  const doc = typeof document !== 'undefined' ? (document as DocWithVT) : null
  if (!doc?.startViewTransition || prefersReducedMotion()) {
    mutate()
    return
  }
  try {
    doc.startViewTransition(() => mutate())
  }
  catch {
    // startViewTransition 偶发在初始 layout 阶段抛错，回退硬切不阻塞功能
    mutate()
  }
}
