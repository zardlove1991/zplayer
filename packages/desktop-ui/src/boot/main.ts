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
 * index.ts 的说明）与平台契约的两个小模块（`@/platform/current` / `@/platform/types`，
 * 显式平台入口的注入缝，见 P1 Task 7）。拉进任何更重的模块都会让启动画面本身变慢
 * —— 本末倒置。
 *
 * ## 入口形态（P1 Task 7）
 *
 * 导出 `startBootApp(platform)`：由薄壳 apps/desktop/src/boot/main.ts 构造
 * Electron 平台并注入后调用。本文件不再保留「加载即执行」的默认副作用——
 * 原模块顶层的初始化代码（常量/DOM 引用/事件监听/start() 调度）整体移入
 * startBootApp，执行顺序不变。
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
import { setDesktopPlatform } from '@/platform/current'
import type { DesktopPlatform } from '@/platform/types'

declare global {
  interface Window {
    /** 手动收场钩子（控制台排查 / 主进程兜底用）：调用即通知主进程可以揭示主窗 */
    __zplayerBootDone?: (reason?: string) => void
  }
}

export function startBootApp(platform: DesktopPlatform): void {
  setDesktopPlatform(platform)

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
    /** 短编排收敛时长：频控触发时用（见 shouldPlayFullShow），观感保留、耗时减半 */
    convergeMsShort: 560,
    /**
     * 真图淡入 / 粒子淡出的交叉时长，运行时经 --boot-fade 写回 boot.html 的 CSS
     * transition —— JS 收场定时器与 CSS 过渡必须同源，这里改了那边自动跟上。
     */
    crossfadeMs: 420,
    /** 短编排交叉时长 */
    crossfadeMsShort: 300,
    /** 降级路径：先让静态图标露一下再回话，避免"闪一下就不见了" */
    fallbackHoldMs: 420,
  }

  /* ========== 启动频控 ========== */

  /**
   * 完整动画的冷却窗口：窗口内的再次启动走「短编排」（更快收敛 + 更快交棒）。
   * 每天启动几十次的媒体播放器，同样的开场看到第三次就成负担 —— 动画的边际价值
   * 随频率递减，完整版留给"当天第一次"就够。localStorage 按来源分区：dev
   * (http://127.0.0.1:2000) 与 prod(file://) 各自独立计数，互不影响。
   * 读/写失败一律按完整版处理 —— 频控是体验优化，不能变成启动故障。
   */
  const FULL_SHOW_INTERVAL_MS = 6 * 60 * 60 * 1000
  const LAST_RUN_KEY = '__zplayer_boot_last_run_at__'

  function shouldPlayFullShow(): boolean {
    try {
      const now = Date.now()
      const last = Number(window.localStorage.getItem(LAST_RUN_KEY))
      window.localStorage.setItem(LAST_RUN_KEY, String(now))
      return !Number.isFinite(last) || now - last > FULL_SHOW_INTERVAL_MS
    } catch {
      return true
    }
  }

  const FULL_SHOW = shouldPlayFullShow()

  /**
   * 调试慢放：`boot.html?slow=3` 把形变与交叉淡入按倍数拉长，便于逐帧审阅动画
   * （浏览器自动化截图只能抓到某一瞬间，0.95s 的飞行很容易整段错过）。
   * 默认 1 = 正常启动速度；electron 主进程加载 boot.html 时不带该参数。
   */
  const SLOW = (() => {
    const v = Number(new URLSearchParams(window.location.search).get('slow'))
    return Number.isFinite(v) && v > 1 && v <= 20 ? v : 1
  })()

  const CONVERGE_MS = (FULL_SHOW ? TIMING.convergeMs : TIMING.convergeMsShort) * SLOW
  const CROSSFADE_MS = (FULL_SHOW ? TIMING.crossfadeMs : TIMING.crossfadeMsShort) * SLOW

  // 交叉淡入时长无条件写回 CSS（.boot-canvas / .boot-icon 的 transition 都挂在
  // --boot-fade 上）：短编排 300ms 交棒时若样式表还在用 620ms，淡入只走到一半
  // 就被主窗盖掉。之前只在调试慢放时写，漏了这条同源约束。
  document.documentElement.style.setProperty('--boot-fade', `${CROSSFADE_MS}ms`)

  console.log('[boot] choreography:', FULL_SHOW ? 'full' : 'short', `slow=x${SLOW}`)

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
      platform.boot.done()
    } catch {
      // 直接在普通浏览器里打开 boot.html 时平台未注入/无桥，忽略即可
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
      // 双检：读状态与挂监听之间窗口可能恰好 show —— 翻转事件已错过、开头的
      // 轮询值又已过期，不补这一查最坏白等 maxMs 才起播。
      if (document.visibilityState === 'visible') finish()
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

    // 3. 先让启动画面的底色/文案落屏，再开始后面的重活（首帧之前零阻塞）。
    await nextPaint()

    // 4. 引擎构造 + 取景测量：全是纯计算、不锚定 transitionStart，趁窗口通常还
    //    没 show 提前做掉 —— show 出来后只剩一次 setShapes（内含 10-40ms 同步
    //    采样）粒子就能起飞，消掉原先 show 之后干等 shader 编译的一两百毫秒空窗。
    //    904c39b 修的可见性竞态锚定在 setShapes→goTo，构造提前不触发它。
    //    scaleFill 只在构造时读一次，测量仍必须在构造引擎前完成。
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
      // 启动画面只有 ~2s 寿命：'default' 避免为它唤醒独显 —— 双显卡笔记本上
      // high-performance 意味着每次启动多一次 GPU 切换的功耗与唤醒延迟
      powerPreference: 'default',
      palette: [
        [4, 37, 42],
        [153, 246, 228],
      ],
      // WebGL 上下文运行中丢失（驱动重置 / 双显卡切换）：引擎在 handleContextLost
      // 里已 preventDefault + 自毁，这里落位交棒即可 —— 不能干等主进程 8s watchdog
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
     * 6. 等窗口真正可见后再 setShapes：transitionStart 在 setShapes→goTo 那一刻
     * 定格，hidden 状态下初始化会让飞入动画在窗口 show 出来时从中段开始播
     * （见 waitVisible 注释）。构造/测量已提前到这里之前，可见后零重活。
     */
    await waitVisible()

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

    // 7. 收敛完成 → 交叉淡入淡出 → 停掉 rAF（粒子层已淡出，继续渲染只是白耗电）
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

  /**
   * 已知良性错误不中止：Chromium 会把 ResizeObserver 的布局竞争以 window error
   * 事件抛出（"ResizeObserver loop completed with undelivered notifications"），
   * 而引擎 start() 恰好挂了 ResizeObserver —— 不滤掉的话，一次布局竞争就会把
   * 正常飞行的动画掐成静态图标。其余未知错误仍走 abortToFallback：真正的挂死
   * 有主进程 6→8s watchdog 兜底，但页面自己断总比冻结在粒子半空 6 秒强。
   */
  const BENIGN_ERROR_PATTERN = /resizeobserver loop/i

  window.addEventListener('error', (event) => {
    if (done) return
    const message = `${event.message ?? ''} ${event.error instanceof Error ? event.error.message : ''}`
    if (BENIGN_ERROR_PATTERN.test(message)) return
    abortToFallback('window-error')
  })
  window.addEventListener('unhandledrejection', () => {
    if (done) return
    abortToFallback('unhandled-rejection')
  })

  start().catch((err) => {
    console.error('[boot] failed:', err)
    abortToFallback('exception')
  })
}
