// TV 焦点跟随切换（MarcoMovie 借鉴 S1，HomeScreen.addTab 120ms focus-follow 语义）：
// 焦点落在首页分类 tab 上停留 ≥120ms 即自动 click 切换；快速滑过（<120ms）由
// 每次焦点变化先取消旧定时器自然取消。与确认键并存（additive，不替代 Enter click）。
// Marco 双重守卫对齐：① 触发时焦点仍持有该元素（.tv-focused）且仍挂载；
// ② 已选中 tab 不重复触发。只首页启用——Favorites/Novel 的 TabBar 是内容过滤
// tab，用户预期确认切换（Marco 也只对 Home 分类栏 focus-follow）。
// 焦点事件缝 = useTvFocus.setFocused 广播的 'zplayer:tv-focus-changed'。
const DWELL_MS = 120
const TAB_SELECTOR = '.tab-bar button[data-tv-focus]'

export function installFocusDwell(router: RouterLike): void {
  let dwellTimer: number | null = null

  function cancelPending() {
    if (dwellTimer !== null) {
      clearTimeout(dwellTimer)
      dwellTimer = null
    }
  }

  function onFocusChanged(e: Event) {
    const el = (e as CustomEvent<{ el: HTMLElement | null }>).detail?.el ?? null
    cancelPending()
    if (!el) return
    // 只首页 + 只分类 tab 进入 dwell 计时（其余焦点变化仅作取消信号）
    if (router.currentRoute.value.path !== '/') return
    if (!(el instanceof HTMLElement) || !el.matches(TAB_SELECTOR)) return
    dwellTimer = window.setTimeout(() => dwellActivate(el), DWELL_MS)
  }

  function dwellActivate(el: HTMLElement) {
    dwellTimer = null
    // 触发时守卫：仍挂载 + 焦点仍持有 + 未选中（Marco addTab 双重守卫）
    if (!el.isConnected || !el.classList.contains('tv-focused')) return
    if (el.classList.contains('active')) return
    el.click()
  }

  document.addEventListener('zplayer:tv-focus-changed', onFocusChanged)
}

/** 最小路由形状（避免 import vue-router 类型增加耦合；installTvFocus 同款 router 即可） */
interface RouterLike {
  currentRoute: { value: { path: string } }
}
