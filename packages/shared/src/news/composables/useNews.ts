// packages/shared/src/news/composables/useNews.ts
// 新闻编排层：per-source 状态机（idle→loading→ready|error）、节流（热榜 3 分钟 / 日报按 date
// 跨天失效）、竞态守卫（HttpClient 无 AbortSignal，用模块级递增序号丢弃 stale 响应，pan/torrent
// 同款）。单源失败不拖垮整页：错误落 per-source 状态，由 UI 区分展示 + 重试。
// 运行态（items / 状态 / fetchedAt）在本 composable 持有（同 useTorrentSearch 的 sourceStates），
// 不落 store——persist 只存配置；route keepAlive 下视图实例存活，缓存自然存活。

import { computed, reactive, shallowRef } from 'vue'
import { NewsClientError, fetchFeed, fetchHotlist } from '../client'
import type { HotlistChannel, NewsError, NewsItem, NewsSourceState } from '../types'
import { useNewsStore } from '../stores/news'

/** 热榜/订阅最小重拉间隔（60s 主域限流的对策；手动刷新 force 穿透） */
export const NEWS_REFETCH_INTERVAL = 3 * 60_000

export type NewsSourceKey = string

function isFresh(state: NewsSourceState | undefined, force: boolean): boolean {
  if (force || !state) return false
  if (state.status !== 'ready') return false
  if (state.fetchedAt == null) return false
  return Date.now() - state.fetchedAt < NEWS_REFETCH_INTERVAL
}

/** 本地日期 YYYY-MM-DD（/v2/60s 按日缓存判据；时区偏移导致不匹配时自然退回 3 分钟节流） */
function todayStr(): string {
  return new Date().toLocaleDateString('en-CA')
}

/** 竞态守卫：每源独立序号（并发的两个源互不 stale）；模块级跨实例复用（torrent-search 同款） */
const seqMap = new Map<NewsSourceKey, number>()

export function useNews() {
  const store = useNewsStore()
  store.ensurePresetFeeds()

  /** 每个源 key 一份运行状态；reactive 记录按 key 增删，模板按当前激活 key 取 */
  const sourceStates = reactive<Record<NewsSourceKey, NewsSourceState>>({})

  /** 当前激活源（view 的 watch immediate 驱动；'hotlist:weibo' / 'rss:feedId'） */
  const activeKey = shallowRef<NewsSourceKey>('')

  function stateOf(key: NewsSourceKey): NewsSourceState {
    if (!sourceStates[key]) {
      sourceStates[key] = { status: 'idle', items: [] }
    }
    return sourceStates[key]
  }

  function setState(key: NewsSourceKey, patch: Partial<NewsSourceState>): void {
    sourceStates[key] = { ...stateOf(key), ...patch }
  }

  function errOf(err: unknown): NewsError {
    if (err instanceof NewsClientError) return { kind: err.kind, message: err.message }
    return { kind: 'network', message: err instanceof Error ? err.message : '请求失败' }
  }

  async function loadChannel(channel: HotlistChannel, options: { force?: boolean } = {}): Promise<void> {
    const key = `hotlist:${channel}`
    const state = sourceStates[key]
    if (isFresh(state, options.force === true)) return
    // 60s 日报一天只更一次：同日已就绪直接用缓存（对冲主域限流；force 穿透，跨日自动失效）
    if (
      channel === '60s' && !options.force
      && state?.status === 'ready' && state.daily?.date === todayStr()
    ) return

    const seq = (seqMap.get(key) ?? 0) + 1
    seqMap.set(key, seq)
    setState(key, { status: 'loading', error: undefined })

    try {
      const { items, daily } = await fetchHotlist(channel, store.hotlistBaseURL)
      if (seq !== seqMap.get(key)) return
      setState(key, { status: 'ready', items, daily, fetchedAt: Date.now() })
    }
    catch (err) {
      if (seq !== seqMap.get(key)) return
      // 失败不清 items：手动刷新遇瞬时失败时保留已展示内容（错误条叠加显示，同 torrent-search 语义）
      setState(key, { status: 'error', error: errOf(err) })
    }
  }

  async function loadFeed(feedId: string, options: { force?: boolean } = {}): Promise<void> {
    const feed = store.feeds.find(f => f.id === feedId)
    const key = `rss:${feedId}`
    if (!feed) {
      setState(key, { status: 'error', error: { kind: 'config', message: '订阅不存在或已被删除' }, items: [] })
      return
    }
    if (isFresh(sourceStates[key], options.force === true)) return

    const seq = (seqMap.get(key) ?? 0) + 1
    seqMap.set(key, seq)
    setState(key, { status: 'loading', error: undefined })

    try {
      const items = await fetchFeed(feed)
      if (seq !== seqMap.get(key)) return
      setState(key, { status: 'ready', items, fetchedAt: Date.now() })
    }
    catch (err) {
      if (seq !== seqMap.get(key)) return
      // 同 loadChannel：失败不清 items，保留已展示内容
      setState(key, { status: 'error', error: errOf(err) })
    }
  }

  /** 激活一个源并按需加载（watch immediate 驱动；节流命中直接返回缓存） */
  function activate(key: NewsSourceKey, options: { force?: boolean } = {}): void {
    activeKey.value = key
    if (key.startsWith('hotlist:')) {
      void loadChannel(key.slice('hotlist:'.length) as HotlistChannel, options)
    }
    else if (key.startsWith('rss:')) {
      void loadFeed(key.slice('rss:'.length), options)
    }
  }

  /** 手动刷新当前源（force 穿透节流） */
  function refreshActive(): void {
    activate(activeKey.value, { force: true })
  }

  /** 当前激活源的运行状态与条目（keepAlive 切回时直接命中缓存） */
  const activeState = computed<NewsSourceState | undefined>(() => sourceStates[activeKey.value])
  const activeItems = computed<NewsItem[]>(() => activeState.value?.items ?? [])

  const channelTabs = computed(() =>
    store.enabledChannels.map(meta => ({
      key: `hotlist:${meta.id}`,
      label: meta.name,
      layout: meta.layout,
      state: sourceStates[`hotlist:${meta.id}`],
    })),
  )

  const feedTabs = computed(() =>
    store.enabledFeeds.map(feed => ({
      key: `rss:${feed.id}`,
      label: feed.name,
      builtIn: feed.builtIn,
      state: sourceStates[`rss:${feed.id}`],
    })),
  )

  return {
    store,
    sourceStates,
    activeKey,
    activeState,
    activeItems,
    channelTabs,
    feedTabs,
    activate,
    refreshActive,
    loadChannel,
    loadFeed,
  }
}
