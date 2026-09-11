/**
 * 桌面端启动画面控制器（boot.html 的入口脚本）
 *
 * ## 为什么必须是独立入口，而不是主包里的一个组件
 *
 * 主窗入口 chunk 是 4.85MB（gzip 1.56MB / 12000+ 行）。Electron 在解析并执行完
 * 这一段之前，渲染进程画不出任何东西；而主窗是 `frame: false`（连原生标题栏都
 * 没有），所以首启就是一段纯空白的窗口。启动画面唯一的存在理由，就是自带一个
 * **几 KB 的小 chunk**，在主包还在解析时先把画面画出来。
 *
 * 因此本文件只允许 import `@zplayer/shared/particle`（引擎零依赖，见该目录
 * index.ts 的说明）。拉进任何别的模块都会让启动画面本身变慢 —— 本末倒置。
 *
 * ## 效果（与展示页 /demo/photo-particle 同一套参数路线）
 *
 *   1. 图标按 `fullFrame` 逐像素采样，粒子携带源像素本色（`colorMode: 'vertex'`）
 *      —— 这就是"照片粒子"那套原色还原，不是"提取轮廓画线条"；
 *   2. `introScatter` 把首帧起点填成画面外散布，粒子从四周飞入收敛成图标；
 *   3. 收敛完成后真图淡入叠上去、粒子层同时淡出（crossfade），交付"落位"感。
 *
 * ## 三条降级路径都必须能收场
 *
 * 启动画面握着主进程"何时揭示主窗"的信号，所以任何一条路径都不能中途不回话：
 *   - `prefers-reduced-motion`：不初始化 WebGL，直接静态显示图标；
 *   - 无 WebGL2（`createParticleMorphGpu` 返回 null）：同上；
 *   - 图标解码失败 / 采样失败 / 运行期异常：同上。
 * 以上全部在最后调 `signalDone()`；主进程另有兜底超时，双保险。
 */

import {
  createParticleMorphGpu,
  type MorphEngine,
  type MorphShape,
  type ShapeSource,
} from '@zplayer/shared/particle'

declare global {
  interface Window {
    /** 手动收场钩子（控制台排查 / 主进程兜底用）：调用即通知主进程可以揭示主窗 */
    __zplayerBootDone?: (reason?: string) => void
  }
}

/* ========== 常量 ========== */

/**
 * `buildPointCloud` 把素材包围盒映射到 ±(1 / 1.06)，即包围盒边长占 2 / 1.06 个
 * 归一化单位；引擎再按 `min(画布宽高) × scaleFill` 把 ±1 映到屏幕像素，于是
 *
 *     形态像素尺寸 = (2 / 1.06) × min(画布宽高) × scaleFill
 *
 * 启动画面要让「粒子形态」和「真图 <img>」严丝合缝地重合（交叉淡入淡出时才不会
 * 有错位抖动），就得按这个式子反解 scaleFill —— 而不是拍一个经验值。
 */
const SHAPE_SPAN = 2 / 1.06

/** 图标圆角比例，与 boot.html 里 `.boot-icon` 的 `border-radius: 22%` 保持一致 */
const ICON_RADIUS_RATIO = 0.22

/** 相对路径：生产走 file:// 加载，写成 `/icon-192.png` 会 404 */
const ICON_SRC = './icon-192.png'

const TIMING = {
  /**
   * 散落 → 收敛的形变时长，同时传给引擎的 transitionMs，两者必须同源。
   *
   * 引擎的缓动是 ease-in-out cubic（着色器里写死），前 40% 时长位移不足 7% —— 实测
   * 环形散布会"悬停"差不多半个时长才开始塌缩。1.15s 时这段静止观感明显偏长，
   * 压到 0.95s 后塌缩段仍占 0.6s，动作连贯又不拖沓。
   */
  convergeMs: 950,
  /** 真图淡入 / 粒子淡出的交叉时长，与 boot.html 里的 CSS transition 对齐 */
  crossfadeMs: 620,
  /** 降级路径：先让静态图标露一下再回话，避免"闪一下就不见了" */
  fallbackHoldMs: 420,
}

/**
 * 调试慢放：`boot.html?slow=3` 把形变与交叉淡入按倍数拉长，便于逐帧审阅动画
 * （浏览器自动化截图只能抓到某一瞬间，0.95s 的飞行很容易整段错过）。
 * 默认 1 = 正常启动速度；electron 主进程加载 boot.html 时不带该参数。
 */
const SLOW = (() => {
  const v = Number(new URLSearchParams(window.location.search).get('slow'))
  return Number.isFinite(v) && v > 1 && v <= 20 ? v : 1
})()

const CONVERGE_MS = TIMING.convergeMs * SLOW
const CROSSFADE_MS = TIMING.crossfadeMs * SLOW

if (SLOW !== 1) {
  // 让 CSS 的交叉淡入跟上慢放，否则粒子层会先淡完、动画还在飞
  document.documentElement.style.setProperty('--boot-fade', `${CROSSFADE_MS}ms`)
}

/**
 * 粒子数。图标采样档 192² 的实心面积约 2.85 万像素（见 SAMPLE_SIZE），
 * 4.5 万粒子的 stride ≈ 1.6：每个前景像素分到 1~2 颗抖动粒子，
 * 实心铺满且**一个像素都不丢**（stride > 1 才会丢像素，色面会发稀）。
 */
const PARTICLE_COUNT = 45000

/**
 * 固定采样档，跳过 `buildPointCloud` 的逐档试探。
 * 不传 size 时它会从 512 开始逐档构建 mask 直到像素数落进预算内 ——
 * 7 次 mask 构建 ≈ 数十毫秒**同步**阻塞，正好堵在启动画面第一帧前面。
 *
 * 取 192 而非更高档：图标显示尺寸就是 190px，192 档约 1:1，再往上采样只是
 * 把同一批像素拆得更细、白白拖慢首帧（见 landing 那边 portraitSample 的同款结论）。
 */
const SAMPLE_SIZE = 192

/* ========== 元素引用 ========== */

const bootEl = document.getElementById('boot')
const canvasEl = document.getElementById('boot-canvas') as HTMLCanvasElement | null
const iconEl = document.getElementById('boot-icon') as HTMLImageElement | null
const statusEl = document.getElementById('boot-status')

/** 当前存活的引擎实例：运行期兜底（error / unhandledrejection）要能停掉它的 rAF 循环 */
let activeEngine: MorphEngine | null = null

function setStatus(text: string): void {
  if (statusEl) statusEl.textContent = text
}

/* ========== 收场信号 ========== */

let done = false

/** 通知主进程：启动画面已经交付完毕（幂等，重复调用无副作用） */
function signalDone(reason = 'manual'): void {
  if (done) return
  done = true
  console.log('[boot] done:', reason)
  try {
    window.electronAPI?.bootDone?.()
  } catch {
    // 直接在普通浏览器里打开 boot.html 时没有桥，忽略即可
  }
}

window.__zplayerBootDone = signalDone

/* ========== 落位 ========== */

/** 粒子收敛完成：真图淡入 + 粒子层淡出（两者都是 CSS transition），状态文案收尾 */
function land(): void {
  bootEl?.classList.add('landed')
  setStatus('准备就绪')
}

/* ========== 素材准备 ========== */

/**
 * 等一次绘制机会。用于把后面那次**同步**采样排到首帧之后 ——
 * `buildPointCloud` 会在主线程阻塞几十毫秒，夹在首帧前面会让「底色 + 文案」整体
 * 晚一步出现，看起来像先卡了一下。
 *
 * 兜底 setTimeout 是必须的：窗口尚未 show 时 Chromium 可能不派发 rAF，
 * 只等 rAF 会把整个启动流程挂死（主进程只能等 6s 超时兜底，动画也就看不到了）。
 */
function nextPaint(maxMs = 60): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    requestAnimationFrame(finish)
    window.setTimeout(finish, maxMs)
  })
}

/**
 * 等窗口真正可见。`transitionStart` 在 goTo（即 setShapes）那一刻定格，而隐藏窗口里
 * rAF 不派发 —— 若引擎在 hidden 状态下初始化，粒子会在窗口 show 出来的那一刻从
 * 动画中段开始播（飞入开头被跳过）。引擎初始化必须排在 visible 之后。
 * maxMs 兜底：宿主环境万一永远不报 visible 也不能把启动挂在半路，
 * 最坏退化为原行为（中段起播）。
 */
function waitVisible(maxMs = 2000): Promise<void> {
  if (document.visibilityState === 'visible') return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      document.removeEventListener('visibilitychange', finish)
      resolve()
    }
    document.addEventListener('visibilitychange', finish)
    window.setTimeout(finish, maxMs)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`image load failed: ${src}`))
    img.src = src
  })
}

/**
 * 把图标画进一张带圆角透明的离屏画布。
 *
 * 图标 PNG 本身是 100% 不透明的满幅方形（实测角落 alpha = 255），如果直接拿去
 * 采样，粒子会聚成一个**方块**，而真图是圆角的 —— 交叉淡入淡出时四角会穿帮。
 * 采样源先按同样的圆角裁掉，粒子剪影就和真图完全一致。
 *
 * 返回的 `kind: 'image'` 是 ShapeSource 判别字段，不能省：canvas.ts 的 renderSource
 * 靠它区分 draw 型与 image 型素材（少了它虽然能"碰巧"走对分支，但类型上不成立）。
 */
function roundedIconSource(img: HTMLImageElement): Extract<ShapeSource, { kind: 'image' }> {
  // 上限 256：再大也不会更清晰（显示尺寸只有 190px 上下），只会拖慢采样
  const size = Math.min(Math.max(img.naturalWidth || 192, 64), 256)
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const source = { kind: 'image' as const, image: canvas, width: size, height: size }
  if (!ctx) return source

  const r = size * ICON_RADIUS_RATIO
  // 手写圆角矩形路径：canvas.ts 的 fillRoundRect 是给 draw 型素材的绘制助手，签名不匹配
  ctx.beginPath()
  ctx.moveTo(r, 0)
  ctx.arcTo(size, 0, size, size, r)
  ctx.arcTo(size, size, 0, size, r)
  ctx.arcTo(0, size, 0, 0, r)
  ctx.arcTo(0, 0, size, 0, r)
  ctx.closePath()
  ctx.clip()
  ctx.drawImage(img, 0, 0, size, size)
  return source
}

/* ========== 主流程 ========== */

/** 降级收场：静态显示图标 → 短暂停留 → 回话。三条降级路径共用。 */
function fallback(message: string | null, reason: string): void {
  land()
  if (message) setStatus(message)
  window.setTimeout(() => signalDone(reason), TIMING.fallbackHoldMs)
}

async function start(): Promise<void> {
  if (!canvasEl || !iconEl) {
    setStatus('启动画面元素缺失')
    signalDone('missing-dom')
    return
  }

  // 1. 图标（失败 → 静态图标，不阻塞收场）
  let img: HTMLImageElement
  try {
    img = await loadImage(ICON_SRC)
  } catch {
    fallback('图标加载失败，直接进入', 'icon-error')
    return
  }

  // 2. 无障碍：不做平移动画（粒子飞入属于"运动"，reduced-motion 下要克制）
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    fallback(null, 'reduced-motion')
    return
  }

  // 3. 先让启动画面的底色/文案落屏、窗口 show 出来，再做后面那次同步采样。
  //    顺序不能反：transitionStart 在 setShapes→goTo 那一刻定格，hidden 状态下
  //    初始化引擎会让飞入动画在窗口可见时从中段开始播（见 waitVisible 注释）。
  await nextPaint()
  await waitVisible()

  // 4. 让粒子形态正好等于真图尺寸 —— 必须在构造引擎前量，因为 scaleFill 只在构造时读一次
  const iconRect = iconEl.getBoundingClientRect()
  const canvasRect = canvasEl.getBoundingClientRect()
  const iconSize = Math.min(iconRect.width, iconRect.height) || 190
  const minSide = Math.min(canvasRect.width, canvasRect.height) || 380
  const scaleFill = iconSize / SHAPE_SPAN / minSide

  // 5. 引擎（无 WebGL2 → null，不抛错）
  const engine = createParticleMorphGpu(canvasEl, {
    count: PARTICLE_COUNT,
    transitionMs: CONVERGE_MS,
    holdMs: 0,
    autoRotate: false, // 一次性收敛，不轮播
    introScatter: true, // 首帧从画面外四散飞入，这是"启动画面"要的观感
    scaleFill,
    dotRadius: 1.25, // 与采样像素间距同量级 → 色面铺满不透底
    coreAlpha: 1,
    glowAlpha: 0.09, // 亮部轻微泛光，"线条 + 泛光"是这套引擎的观感来源
    glowStrength: 1.3,
    drift: 1,
    pointerPush: 0, // 启动画面不接受交互（窗口本身也不聚焦）
    palette: [
      [4, 37, 42],
      [153, 246, 228],
    ],
    // WebGL 上下文运行中丢失（驱动重置 / 双显卡切换）：引擎在 handleContextLost
    // 里已 preventDefault + 自毁，这里落位交棒即可 —— 不能干等 6s watchdog
    onContextLost: () => {
      activeEngine = null
      fallback('图形初始化中断，直接进入', 'context-lost')
    },
  })
  if (!engine) {
    fallback('此设备不支持 WebGL2', 'no-webgl2')
    return
  }
  // 挂到模块级引用：运行期兜底（window error 等）要能停掉引擎的 rAF 循环
  activeEngine = engine

  const shape: MorphShape = {
    key: 'boot-icon',
    label: 'ZPlayer',
    source: roundedIconSource(img),
    sample: {
      size: SAMPLE_SIZE,
      fullFrame: true, // 满覆盖：整幅图标（含深色底）都是形态，不做前景判定
      colorMode: 'vertex', // 逐粒子携带素材本色 —— 原色还原
      driftScale: 0.3, // 落位后要"稳"，怠速漂移压到最小
    },
  }

  /*
   * setShapes 内部就会走一次 goTo(0)：此刻 started 还是 false，
   * introScatter 生效 → from 被填成画面外散布。**不要再手动 goTo**：
   * 第二次 goTo 会走 `from.set(this.to)` 分支，把刚填好的散布覆盖成目标位，
   * 飞入动画会直接消失（这是引擎两条分支的语义差别）。
   */
  engine.setShapes([shape])

  // 采样失败时 goTo 会静默返回，active 停在 -1 → 画面永远是空的，必须显式兜底
  if (engine.activeIndex < 0) {
    engine.destroy()
    activeEngine = null
    fallback('图标采样失败', 'sample-failed')
    return
  }

  engine.start()
  setStatus('正在启动…')

  // 6. 收敛完成 → 交叉淡入淡出 → 停掉 rAF（粒子层已淡出，继续渲染只是白耗电）
  window.setTimeout(() => {
    land()
    window.setTimeout(() => {
      engine.destroy()
      activeEngine = null
      signalDone('converged')
    }, CROSSFADE_MS)
  }, CONVERGE_MS)
}

/* ========== 运行期兜底 ========== */

/**
 * 未捕获异常 / Promise 拒绝的兜底。不能只 signalDone 了事 —— 只回话不落位的话，
 * 主窗还没 ready 时启动画面会冻结在粒子半空（没图标、没进度条），观感像卡死。
 * 这里改走 fallback：图标交叉淡入盖住可能已冻结的粒子层，短暂停留后交棒；
 * 引擎一并停掉（destroy 幂等，重复调用安全），防止报错中的 rAF 循环继续空转。
 * 与正常收敛路径全链路幂等：signalDone 幂等、land 类名重复添加无效。
 */
function abortToFallback(reason: string): void {
  try {
    activeEngine?.destroy()
  } catch {
    // 引擎销毁失败不影响交棒
  }
  activeEngine = null
  fallback(null, reason)
}

window.addEventListener('error', () => abortToFallback('window-error'))
window.addEventListener('unhandledrejection', () => abortToFallback('unhandled-rejection'))

start().catch((err) => {
  console.error('[boot] failed:', err)
  abortToFallback('exception')
})
