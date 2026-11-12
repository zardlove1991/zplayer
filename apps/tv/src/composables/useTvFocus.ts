/**
 * useTvFocus —— TV 遥控器空间导航引擎。
 *
 * 交互模型（对齐 Android TV 规范）：
 *   方向键 = 在带 [data-tv-focus] 的可见元素间按几何最近邻移动焦点
 *   Enter  = 触发当前焦点元素 click()
 *   Esc    = router.back()（真机 BACK 由 MainActivity 转成同一语义）
 *
 * 用法：
 *   - 模板元素加 v-tv-focus 指令（原生元素直接生效；Naive UI 组件经属性透传落到根 DOM）
 *   - main.js 里 installTvFocus(app, router) 一次安装（指令 + 全局 keydown + 路由后自动聚焦）
 *   - 播放器等需要接管方向键的页面：suspendTvNavigation() / resumeTvNavigation()
 *
 * 焦点视觉：.tv-focused（style.css 里的焦点环）。所有 hover 交互在 TV 视图里都换成该态。
 * 鼠标点击会同步焦点（浏览器 dev 方便），不会互相打架。
 */
import { nextTick } from 'vue'
import type { App, Directive } from 'vue'
import type { Router } from 'vue-router'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

const FOCUS_ATTR = 'data-tv-focus'
const MANAGED_TABINDEX_ATTR = 'data-tv-managed-tabindex'
const FOCUS_CLASS = 'tv-focused'
/** Task C 按压态 class（Marco compression 语义：微缩 3% + 变暗 ~8%） */
const TV_PRESSED_CLASS = 'tv-pressed'
/** Task B 侧栏焦点记忆：内容区 → 侧栏这一跳的来源焦点（→ 精确回去用） */
let sidebarEntryFocus: HTMLElement | null = null
function inSidebar(el: HTMLElement | null): boolean {
  return !!el?.closest('.sidebar')
}
function inMain(el: HTMLElement | null): boolean {
  return !!el?.closest('.main-panel')
}
const ROOT_EXIT_INTERVAL = 2200

type TvRemoteAction = 'up' | 'down' | 'left' | 'right' | 'enter' | 'back' | 'menu'

const REMOTE_KEY_MAP: Record<TvRemoteAction, string> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  enter: 'Enter',
  back: 'Escape',
  menu: 'ContextMenu',
}

interface TvRuntimeInfo {
  isTv: boolean
  model: string
  manufacturer: string
  sdk: number
}

interface TvNativeBridge {
  setEditing(editing: boolean): void
  setRemoteReady(ready: boolean): void
  remoteAck(sequence: number): void
  exitToLauncher(): void
}

declare global {
  interface Window {
    __zplayerTv?: TvRuntimeInfo
    __zplayer_tv_remote?: (action: TvRemoteAction) => void
    ZPlayerTvNative?: TvNativeBridge
  }
}

let suspended = false
let currentFocused: HTMLElement | null = null
let installed = false
let lastRootExitPromptAt = 0

export const vTvFocus: Directive<HTMLElement> = {
  mounted(el) {
    el.setAttribute(FOCUS_ATTR, '')
    if (!el.hasAttribute('tabindex')) {
      el.setAttribute('tabindex', '-1')
      el.setAttribute(MANAGED_TABINDEX_ATTR, '')
    }
  },
  unmounted(el) {
    el.removeAttribute(FOCUS_ATTR)
    if (el.hasAttribute(MANAGED_TABINDEX_ATTR)) {
      el.removeAttribute('tabindex')
      el.removeAttribute(MANAGED_TABINDEX_ATTR)
    }
    if (currentFocused === el) {
      currentFocused = null
      el.classList.remove(FOCUS_CLASS)
    }
  },
}

export function suspendTvNavigation() {
  suspended = true
}

export function resumeTvNavigation() {
  suspended = false
}

/** 组件内编程式聚焦（如：搜索输入框 ArrowDown 进入联想列表）。 */
export function focusTvElement(el: HTMLElement | null) {
  setFocused(el)
}

/** 清除当前焦点环（如：播放页接管方向键后，避免快捷导航按钮挂着误导性的焦点环）。 */
export function clearTvFocus() {
  setFocused(null)
}

function isTypingContext(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || (el as HTMLElement).isContentEditable
}

function getRealFocusTarget(el: HTMLElement): HTMLElement {
  if (isTypingContext(el)) return el
  // Naive UI Input 的 v-tv-focus 落在根包装元素上；编辑态必须同步到内部 input。
  const editable = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([disabled]), textarea:not([disabled])',
  )
  return editable || el
}

function dispatchRemoteKey(action: TvRemoteAction) {
  const key = REMOTE_KEY_MAP[action]
  const target = document.activeElement || document.body
  target.dispatchEvent(new KeyboardEvent('keydown', {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
    composed: true,
  }))
}

function setupTvMode() {
  let capacitorNative = false
  try {
    capacitorNative = !!(window as any).Capacitor?.isNativePlatform?.()
  }
  catch {
    capacitorNative = false
  }
  const isTv = window.__zplayerTv ? window.__zplayerTv.isTv === true : capacitorNative
  document.documentElement.classList.toggle('tv-mode', isTv)
}

function syncNativeEditingState(event: FocusEvent) {
  if (event.type === 'focusout') {
    window.ZPlayerTvNative?.setEditing(false)
    return
  }
  const target = event.target
  window.ZPlayerTvNative?.setEditing(target instanceof Element && isTypingContext(target))
}

function syncFocusState(event: FocusEvent) {
  if (event.type === 'focusin') {
    const target = event.target
    if (target instanceof Element) {
      const candidate = target.closest<HTMLElement>(`[${FOCUS_ATTR}]`)
      if (candidate) setFocused(candidate)
    }
  }
  syncNativeEditingState(event)
}

function navigateBack(router: Router) {
  const isRoot = router.currentRoute.value.path === '/'
  if (isRoot && window.ZPlayerTvNative) {
    const now = Date.now()
    if (now - lastRootExitPromptAt < ROOT_EXIT_INTERVAL) {
      lastRootExitPromptAt = 0
      window.ZPlayerTvNative.exitToLauncher()
      return
    }
    lastRootExitPromptAt = now
    showToast({ title: '再按一次返回键退出' })
    return
  }

  const historyState = window.history.state as { back?: unknown } | null
  if (historyState?.back) {
    router.back()
    return
  }

  if (!isRoot) router.push('/')
}

/**
 * 当前打开的 n-modal 容器（Naive 弹层 teleport 到 body；关闭后容器留在 DOM 但 .n-modal 宽高为 0）。
 * 打开时返回容器节点，用于把焦点候选约束在弹窗子树内（方向键不可穿透遮罩）。
 */
function activeModalScope(): HTMLElement | null {
  const containers = document.querySelectorAll<HTMLElement>('.n-modal-container')
  for (let i = containers.length - 1; i >= 0; i--) {
    const modal = containers[i].querySelector('.n-modal')
    if (!modal) continue
    const rect = (modal as HTMLElement).getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return containers[i]
  }
  return null
}

function getCandidates(near?: { x: number, y: number, radiusX: number, radiusY: number }): HTMLElement[] {
  const modal = activeModalScope()
  const root: ParentNode = modal || document
  // 弹窗内：除 v-tv-focus 元素外，把 Naive 内部生成的动作按钮（preset="dialog" 的
  // 保存/取消等）一并纳入候选 —— 否则键盘无法提交表单。native <button disabled>
  // 的过滤对 n-button 同样生效（Naive 的禁用落在原生 disabled 属性上）。
  const selector = modal ? '[data-tv-focus], .n-button' : '[data-tv-focus]'
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter(el => {
      if ((el as any).disabled) return false
      const rect = el.getBoundingClientRect()
      // 宽高为 0 覆盖 display:none / v-show=false 的祖先
      if (rect.width <= 0 || rect.height <= 0) return false
      // 邻域剪枝（矩形相交粗判，在昂贵的 getComputedStyle 之前）：
      // 长列表下把每次按键的候选计算从 O(全部卡片) 降到 O(视口邻域)
      if (near
        && (rect.right < near.x - near.radiusX || rect.left > near.x + near.radiusX
          || rect.bottom < near.y - near.radiusY || rect.top > near.y + near.radiusY)) {
        return false
      }
      const style = window.getComputedStyle(el)
      if (style.visibility === 'hidden' || style.pointerEvents === 'none') return false
      return true
    })
}

/** Task C：清除当前焦点元素的按压态（keyup/Escape/焦点切换共用） */
function clearPressed() {
  currentFocused?.classList.remove(TV_PRESSED_CLASS)
}

function setFocused(el: HTMLElement | null) {
  if (currentFocused && currentFocused !== el) {
    currentFocused.classList.remove(FOCUS_CLASS)
    currentFocused.classList.remove(TV_PRESSED_CLASS) // Task C：焦点移走时防 pressed 残留
    const active = document.activeElement
    if (active instanceof Node && currentFocused.contains(active)) {
      (active as HTMLElement).blur()
    }
  }
  currentFocused = el
  if (el) {
    el.classList.add(FOCUS_CLASS)
    const focusTarget = getRealFocusTarget(el)
    if (document.activeElement !== focusTarget) {
      focusTarget.focus({ preventScroll: true })
    }
    // 最近容器滚动（.main-content / n-infinite-scroll 内部滚动均生效）
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }
  // S1 焦点跟随切换的事件缝：焦点变化广播（消费方 useFocusDwell，TV 端注册）
  document.dispatchEvent(new CustomEvent('zplayer:tv-focus-changed', { detail: { el } }))
}

/** 几何最近邻移动：主轴距离为主，副轴偏移按 2 倍惩罚（抑制斜向跳行）。 */
function moveFocus(direction: 'up' | 'down' | 'left' | 'right') {
  // 无当前焦点（刚进页面）：取屏幕内最靠左上的候选（全量候选，此路径低频）
  if (!currentFocused || !currentFocused.isConnected) {
    const candidates = getCandidates()
    if (!candidates.length) return
    const inViewport = candidates.filter(el => {
      const r = el.getBoundingClientRect()
      return r.top >= 0 && r.top < window.innerHeight
    })
    setFocused((inViewport[0] || candidates[0]))
    return
  }

  const cur = currentFocused.getBoundingClientRect()
  const cx = cur.left + cur.width / 2
  const cy = cur.top + cur.height / 2

  // Task B 侧栏焦点记忆（MarcoMovie 借鉴，HomeDock 语义）：→ 从侧栏回内容区时精确
  // 回来源卡片（几何最近邻不保证回去）；来源失效（unmount/隐藏/路由已切）自然落兜底。
  if (direction === 'right' && inSidebar(currentFocused)) {
    const target = sidebarEntryFocus
    sidebarEntryFocus = null
    if (target && target.isConnected && getCandidates().includes(target)) {
      setFocused(target)
      return
    }
  }

  const pick = (candidates: HTMLElement[]): HTMLElement | null => {
    let best: HTMLElement | null = null
    let bestScore = Infinity
    for (const el of candidates) {
      if (el === currentFocused) continue
      const r = el.getBoundingClientRect()
      const ex = r.left + r.width / 2
      const ey = r.top + r.height / 2
      const dx = ex - cx
      const dy = ey - cy
      let primary: number
      let secondary: number
      if (direction === 'left') { primary = -dx; secondary = Math.abs(dy) }
      else if (direction === 'right') { primary = dx; secondary = Math.abs(dy) }
      else if (direction === 'up') { primary = -dy; secondary = Math.abs(dx) }
      else { primary = dy; secondary = Math.abs(dx) }
      // 主轴必须真正朝该方向前进（容差 2px 抵消同行元素微小错位）
      if (primary <= 2) continue
      const overlapBonus = secondary < 1 ? -50 : 0 // 正对齐的下一个元素优先
      const score = primary + secondary * 2 + overlapBonus
      if (score < bestScore) {
        bestScore = score
        best = el
      }
    }
    return best
  }

  // 邻域剪枝：最近邻只关心焦点附近元素，半径取 2 倍视口（覆盖滚动衔接处的下一个目标）。
  // 剪枝后无解时全量重找兜底（极端大间距布局不丢导航）。
  let best = pick(getCandidates({ x: cx, y: cy, radiusX: window.innerWidth * 2, radiusY: window.innerHeight * 2 }))
  if (!best) best = pick(getCandidates())
  // Task B 记录臂：内容区 → 侧栏这一跳记下来源（setFocused 前的 currentFocused 是来源）
  if (best && inSidebar(best) && inMain(currentFocused)) {
    sidebarEntryFocus = currentFocused
  }
  if (best) setFocused(best)
}

/** 页面切换后聚焦第一个候选元素（数据异步渲染，做两次延时重试）。
 *  优先聚焦主内容区（.main-panel）内第一个候选 —— 侧栏「首页」永远排 DOM 前面，
 *  不加偏好的话每次进页面焦点都落在侧栏，遥控器要多按一次右键才能进内容。 */
export function focusFirst(retries = 2) {
  nextTick(() => {
    if (currentFocused?.isConnected && getCandidates().includes(currentFocused)) return
    const tryFocus = (left: number) => {
      // 播放页等 suspend 态不抢焦点：路由 afterEach 晚于页面 onMounted 的 clearTvFocus，
      // 不判 suspended 会把焦点环重新挂到播放页按钮上（且方向键推不动）。
      if (suspended) return
      if (currentFocused?.isConnected) return
      const candidates = getCandidates()
      if (candidates.length) {
        const mainPanel = document.querySelector('.main-panel')
        const preferred = mainPanel
          ? candidates.filter(c => mainPanel.contains(c))
          : candidates
        const pool = preferred.length ? preferred : candidates
        const inViewport = pool.find(el => {
          const r = el.getBoundingClientRect()
          return r.top >= 0 && r.top < window.innerHeight
        })
        setFocused(inViewport || pool[0])
      }
      else if (left > 0) {
        setTimeout(() => tryFocus(left - 1), 300)
      }
    }
    tryFocus(retries)
  })
}

export function installTvFocus(app: App, router: Router) {
  if (installed) return
  installed = true

  app.directive('tv-focus', vTvFocus)
  setupTvMode()
  window.__zplayer_tv_remote = dispatchRemoteKey
  window.ZPlayerTvNative?.setRemoteReady(true)

  // 输入态从页面同步到原生层，让 D-pad/OK 交给 WebView 原生编辑行为。
  window.addEventListener('focusin', syncFocusState, true)
  window.addEventListener('focusout', syncFocusState, true)
  window.ZPlayerTvNative?.setEditing(isTypingContext(document.activeElement))

  // ── S2 三击 ↑ 回顶（MarcoMovie 借鉴，HomeKeyTracker 语义）：仅首页路由生效；
  // 1s 窗口内 3 次离散按下（repeat 不计数且重开窗口——按住不放永不触发）；
  // 任何非 ↑ 键 reset。命中即拦截本次焦点移动，滚回顶部 + 焦点落分类栏首 tab。
  let upTripleFirstAt = 0
  let upTripleCount = 0
  function resetUpTriple() {
    upTripleFirstAt = 0
    upTripleCount = 0
  }
  function feedUpTriple(e: KeyboardEvent): boolean {
    if (router.currentRoute.value.path !== '/') {
      resetUpTriple()
      return false
    }
    const now = Date.now()
    if (e.repeat || now - upTripleFirstAt > 1000) {
      resetUpTriple()
      if (e.repeat) return false
    }
    if (upTripleCount === 0) upTripleFirstAt = now
    upTripleCount += 1
    if (upTripleCount < 3) return false
    resetUpTriple()
    window.scrollTo({ top: 0 })
    const firstTab = document.querySelector('.tab-bar button[data-tv-focus]') as HTMLElement | null
    setFocused(firstTab || getCandidates()[0] || null)
    return true
  }

  window.addEventListener('keydown', (e) => {
    // 输入框里打字：方向键/Enter 交给原生编辑行为（搜索输入等）。
    // Escape/GoBack 例外 → blur 退出输入框回到导航态，否则遥控器会被困死在输入框里。
    const typing = isTypingContext(document.activeElement)
    if (typing) {
      if (e.key === 'Escape' || e.key === 'GoBack') {
        e.preventDefault()
        ;(document.activeElement as HTMLElement | null)?.blur()
      }
      return
    }

    // 弹窗打开时焦点若还滞留在遮罩背后的旧元素（弹窗打开前点过的侧栏/按钮），
    // 任意按键先把焦点收回弹窗内第一个候选 —— 否则 Enter 会隔空点击背景元素。
    const modalScope = activeModalScope()
    if (modalScope && currentFocused && !modalScope.contains(currentFocused)) {
      setFocused(getCandidates()[0] || null)
      return
    }

    // S2：任何非 ↑ 键打断三击窗口（Marco HomeKeyTracker 语义）
    if (e.key !== 'ArrowUp') resetUpTriple()

    switch (e.key) {
      case 'ArrowUp': {
        if (suspended) return // 播放器接管（seek/音量）
        e.preventDefault()
        // S2 三击 ↑ 回顶命中即拦截（不 moveFocus）；未命中落到下方方向键合并处理
        if (feedUpTriple(e)) break
        moveFocus('up')
        break
      }
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (suspended) return // 播放器接管（seek/音量）
        e.preventDefault()
        const dir = e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowLeft' ? 'left' : 'right'
        moveFocus(dir)
        break
      }
      case 'Enter': {
        if (suspended) return
        if (currentFocused?.isConnected) {
          e.preventDefault()
          // Task C 按压反馈：视觉先行（Marco FocusMotion.press 语义：微缩+变暗），click 后 keyup 移除
          currentFocused.classList.add(TV_PRESSED_CLASS)
          currentFocused.click()
        }
        break
      }
      case 'Escape':
      case 'GoBack': {
        // Task C：Esc 后焦点元素可能随页面/弹窗消失，防 pressed 残留
        clearPressed()
        // 弹窗打开时不做路由返回：交给 Naive 的 close-on-esc 关弹窗，
        // 否则「关弹窗 + 退页面」两个动作会同时发生。
        if (activeModalScope()) return
        // 返回上一级；根路由由原生壳处理 TV 常见的“再按一次退出”。
        navigateBack(router)
        break
      }
    }
  })

  // Task C 按压态清理：keyup 移除（press 与 click 同步发生，keyup 恒在后）
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Enter') clearPressed()
  })

  // 鼠标点击同步焦点（浏览器 dev 友好，不会与键盘导航打架）
  window.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement | null)?.closest?.(`[${FOCUS_ATTR}]`) as HTMLElement | null
    if (target) setFocused(target)
  })

  // 路由切换后自动聚焦新页面第一个元素
  router.afterEach(() => {
    resetUpTriple() // S2：换页清三击窗口
    sidebarEntryFocus = null // Task B：换页后旧来源焦点不跨页恢复（KeepAlive 下 isConnected 仍 true，必须显式清），残留计数不跨页生效
    // 先移除旧元素的焦点环再置空指针 —— 只置空会残留 .tv-focused,持久壳(Sidebar)
    // 上出现双焦点环(2026-09 审计 4.3)
    if (currentFocused) {
      currentFocused.classList.remove(FOCUS_CLASS)
      currentFocused = null
    }
    focusFirst()
  })
}
