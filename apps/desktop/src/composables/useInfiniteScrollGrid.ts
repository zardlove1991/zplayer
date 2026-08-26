/**
 * useInfiniteScrollGrid — 桌面端 grid 列表无限滚动通用逻辑。
 *
 * 修一个常见的布局陷阱：n-infinite-scroll 内部用 NxScrollbar，只监听滚动事件。
 * 当首屏返回的 item 数铺不满视口（auto-fill grid 宽屏常见），滚动条不出现 →
 * n-infinite-scroll 永远触发不了 @load → 用户看到空白页无法继续加载。
 *
 * 本 composable 把以下逻辑封一处：
 * - fillViewportIfShort: 首屏渲染后用 DOM 测量 grid.scrollHeight vs 容器 clientHeight，
 *   没铺满串行拉后续页直到铺满或达到 maxFillPages（默认 4，足够覆盖 4K 屏）
 * - ResizeObserver: 窗口变大（全屏化/4K 屏）时主动再补几页
 * - onActivated: keepAlive 路由从其他页面返回时重新评估视区
 * - loadSeq: 每次发起新请求（reload / handleLoad）前 +1，旧请求完成后用 token 比对丢弃，
 *   防止快速切换分类/换源时，旧请求覆盖新状态导致列表错位
 * - 空页锁 hasMore：上游返回 [] 时立即停手，避免无限滚动空转
 *
 * 调用方约定：
 * - 监听 route/keyword/分类 等变化 → 调用 reload()
 * - fetchPage 返回的 list + hasMore 会被原样使用，不做隐式 dedup（需要 dedup 用 shouldAppend）
 * - 模板上：n-infinite-scroll 绑 handleLoad + scrollAreaRef，grid 容器绑 gridRef
 */
import { nextTick, onActivated, onBeforeUnmount, ref, shallowRef, watch, type ComponentPublicInstance, type Ref } from 'vue'

export interface InfiniteScrollGridOptions<T> {
  /**
   * 拉一页数据。返回的 list 会被追加到 items；hasMore 用于更新是否还有更多。
   * 抛错会被 composable 捕获 + hasMore 设为 false + console.warn，不向调用方传播。
   * 业务错误（API 返回空 list）应当用 `{ list: [], hasMore: false }` 表达。
   */
  fetchPage: (page: number) => Promise<{ list: T[]; hasMore: boolean }>
  /** 首屏不足一屏时串行拉后续页的最大页数（默认 4） */
  maxFillPages?: number
  /** 骨架屏占位数量（默认 12，对齐 Home.vue / ComicRanking.vue） */
  skeletonCount?: number
  /**
   * 可选：追加单条 item 前判断（跨源聚合搜索会用到去重）。
   * 返回 false 跳过该 item。省略 = 全部追加。
   */
  shouldAppend?: (item: T, existing: T[]) => boolean
}

export interface InfiniteScrollGridReturn<T> {
  items: Ref<T[]>
  page: Ref<number>
  loading: Ref<boolean>
  loadingMore: Ref<boolean>
  hasMore: Ref<boolean>
  scrollAreaRef: Ref<HTMLElement | ComponentPublicInstance | null>
  gridRef: Ref<HTMLElement | null>
  /** 骨架屏数量（暴露给模板 v-for） */
  skeletonCount: number
  /** 重置列表 + 拉第 1 页 + viewport-fill 补齐 */
  reload: () => Promise<void>
  /** n-infinite-scroll @load 回调：resolve=加载完成可继续，reject=无更多 */
  handleLoad: () => Promise<void>
}

interface InfiniteScrollInstance extends ComponentPublicInstance {
  scrollbarInstRef?: { containerRef?: unknown }
}

function resolveScrollArea(
  value: HTMLElement | ComponentPublicInstance | null,
): HTMLElement | null {
  if (value instanceof HTMLElement) return value

  const instance = value as InfiniteScrollInstance | null
  const container = instance?.scrollbarInstRef?.containerRef
  if (container instanceof HTMLElement) return container

  const el = instance?.$el
  return el instanceof HTMLElement ? el : null
}

export function useInfiniteScrollGrid<T>(opts: InfiniteScrollGridOptions<T>): InfiniteScrollGridReturn<T> {
  const maxFillPages = opts.maxFillPages ?? 4
  const skeletonCount = opts.skeletonCount ?? 12

  const items = shallowRef<T[]>([])
  const page = ref(1)
  const loading = ref(false)
  const loadingMore = ref(false)
  const hasMore = ref(true)

  // 模板 ref：用于 ResizeObserver 和 viewport-fill 判断
  // scrollAreaRef 绑的是 <n-infinite-scroll> 组件，Vue 赋的是 ComponentPublicInstance；
  // gridRef 绑的是原生 <div>，是 HTMLElement
  const scrollAreaRef = ref<HTMLElement | ComponentPublicInstance | null>(null)
  const gridRef = ref<HTMLElement | null>(null)
  let resizeObserver: ResizeObserver | null = null

  // loadSeq: 每次发起新顶层请求（reload / handleLoad）前 +1，
  // fetchAndMerge 拿调用方的 token 比对当前 loadSeq：不等则丢弃。
  // 注意 fillViewportIfShort 内部的多次 fetch 共享同一个 loadSeq（不递增），
  // 因为它们是同一次 reload 操作的延伸，不应该被自身互相打断。
  let loadSeq = 0
  let fillGeneration = 0
  let fillActive = false
  let fillRerunRequested = false

  /** 拉一页并按规则合并到 items。token 用于陈旧请求守卫（可选）。 */
  async function fetchAndMerge(
    targetPage: number,
    isAppend: boolean,
    token: number,
  ): Promise<{ added: boolean, hasMoreAfter: boolean }> {
    let result: { list: T[]; hasMore: boolean }
    try {
      result = await opts.fetchPage(targetPage)
    }
    catch (e) {
      console.warn('[useInfiniteScrollGrid] fetch page', targetPage, 'failed:', e)
      if (token !== loadSeq) return { added: false, hasMoreAfter: hasMore.value }
      // 失败：清空追加状态、锁 hasMore
      if (!isAppend) items.value = []
      hasMore.value = false
      return { added: false, hasMoreAfter: false }
    }
    if (token !== loadSeq) return { added: false, hasMoreAfter: hasMore.value }

    const list = result.list
    const callerHasMore = result.hasMore
    // 上游返回空页 → 锁 hasMore，避免无限滚动再发请求
    const more = callerHasMore && list.length > 0

    if (!isAppend) {
      // reset 路径：直接替换
      items.value = [...list]
      page.value = targetPage
    }
    else {
      // 追加路径：可选 dedup
      if (opts.shouldAppend) {
        const existing = items.value
        const next: T[] = []
        for (const it of list) {
          if (opts.shouldAppend(it, existing)) next.push(it)
        }
        if (next.length) items.value = [...existing, ...next]
      }
      else if (list.length) {
        items.value = [...items.value, ...list]
      }
      page.value = targetPage
    }
    hasMore.value = more
    return { added: list.length > 0, hasMoreAfter: more }
  }

  /**
   * viewport-fill：检查 grid 内容高度是否超过可视区高度，没超过则拉下一页。
   * 全屏场景下用户初次进入看到 1 页铺不满视口 → 滚动条不出现 → handleLoad 永远不触发。
   * 这个函数主动补齐 1~N 页让滚动条出现，但不会无限拉（maxFillPages 限制）。
   */
  async function fillViewportLoop(token: number, generation: number) {
    for (let i = 0; i < maxFillPages; i++) {
      if (token !== loadSeq || generation !== fillGeneration) return
      if (!hasMore.value) return // 已无更多

      await nextTick()
      if (token !== loadSeq || generation !== fillGeneration) return
      const area = resolveScrollArea(scrollAreaRef.value)
      const grid = gridRef.value
      if (!area || !grid) return
      // grid.scrollHeight: 内容总高度；area.clientHeight: 父容器可视高度
      // 内容高度 > 视口高度 → 滚动条已出现，无需再补
      if (grid.scrollHeight > area.clientHeight) return

      const next = page.value + 1
      const { added, hasMoreAfter } = await fetchAndMerge(next, true, token)
      if (token !== loadSeq || generation !== fillGeneration) return
      if (!added) {
        // 上游返回空页 → fetchAndMerge 已锁 hasMore
        return
      }
      if (!hasMoreAfter) return
    }
    // 达到 maxFillPages 后如果仍没铺满（4K 屏极端情况），放弃；
    // 用户实际滚动时 n-infinite-scroll 仍会接管后续加载。
  }

  /** Reload 和 ResizeObserver 首次回调可能同时到达，只保留一轮补页。 */
  async function fillViewportIfShort(token: number): Promise<void> {
    const generation = ++fillGeneration
    if (fillActive) {
      fillRerunRequested = true
      return
    }

    fillActive = true
    try {
      await fillViewportLoop(token, generation)
    }
    finally {
      fillActive = false
      if (fillRerunRequested) {
        fillRerunRequested = false
        void fillViewportIfShort(loadSeq)
      }
    }
  }

  /** 重置列表 + 拉第 1 页 + viewport-fill 补齐 */
  async function reload(): Promise<void> {
    loading.value = true
    items.value = []
    page.value = 1
    hasMore.value = true
    const myToken = ++loadSeq
    try {
      const { added } = await fetchAndMerge(1, false, myToken)
      if (myToken !== loadSeq) return // 旧请求已丢弃（reload 期间用户又触发了一次 reload）
      // 关键：拿到首屏响应后立刻清 loading。
      // 调用方模板通常用 v-else-if="loading" 区分 skeleton 与 n-infinite-scroll；
      // 不清的话 n-infinite-scroll 不在 DOM → scrollAreaRef/gridRef 永远是 null →
      // fillViewportIfShort 直接 early return，视区补齐根本不工作。
      loading.value = false
      await nextTick()
      if (added) await fillViewportIfShort(myToken)
    }
    finally {
      // 兜底：异常 / 早期 return 路径也要清 loading（避免永久 spinner）。
      // 已提前清过的这里再赋一次同值，Vue 响应式会去重，不会触发多余渲染。
      if (loadSeq === myToken) loading.value = false
    }
  }

  /** n-infinite-scroll @load 回调：resolve=可继续，reject=无更多 */
  async function handleLoad(): Promise<void> {
    if (!hasMore.value) return Promise.reject()
    if (loading.value || loadingMore.value) return Promise.resolve()
    loadingMore.value = true
    const myToken = ++loadSeq
    try {
      const next = page.value + 1
      const { added } = await fetchAndMerge(next, true, myToken)
      if (myToken !== loadSeq) return Promise.resolve() // 旧请求已丢弃
      if (!added) return Promise.reject() // 拉到空页 / 失败
      return Promise.resolve()
    }
    catch {
      return Promise.reject()
    }
    finally {
      // loadingMore 只在 token 仍是当前 seq 时清，避免覆盖更新的请求状态
      if (loadSeq === myToken) loadingMore.value = false
    }
  }

  watch(scrollAreaRef, (instance) => {
    resizeObserver?.disconnect()
    resizeObserver = null
    // NInfiniteScroll 的根元素不一定是滚动容器；优先取内部 scrollbar container。
    // 兼容原生 HTMLElement 与普通组件 $el；极少数情况 $el 可能是 Text/Comment 节点，
    // 必须用 instanceof HTMLElement 兜底验证，绝不传非 Element 给 ResizeObserver。
    const target = resolveScrollArea(instance)
    if (target && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        // 只在「已铺满」的边界附近判断：变大后才需要补；缩小不需要
        fillViewportIfShort(loadSeq)
      })
      resizeObserver.observe(target)
    }
  }, { immediate: true, flush: 'post' })

  // 大多数用 n-infinite-scroll 的列表页都标记了 keepAlive: true，
  // 从其他页返回时不会重新 onMounted，但 onActivated 会触发。
  // 此时需要重新评估可视区（用户可能从全屏阅读器回到列表页，视口高度变了）。
  onActivated(() => {
    nextTick(() => fillViewportIfShort(loadSeq))
  })

  onBeforeUnmount(() => {
    resizeObserver?.disconnect()
    resizeObserver = null
  })

  return {
    items,
    page,
    loading,
    loadingMore,
    hasMore,
    scrollAreaRef,
    gridRef,
    skeletonCount,
    reload,
    handleLoad,
  }
}
