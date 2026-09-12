/**
 * useAudio —— 页面层统一入口。
 *
 * 职责：
 * - subscribeShow(id) / unsubscribeShow(id) —— 按 id (`kind:sourceId`) 路由到对应 adapter + 写订阅 store
 * - refreshShow(id) —— 重新拉元数据，更新 lastFetchedAt；episodes 由调用方缓存
 * - loadEpisodes(id) —— 拉单集列表（不缓存；调用方按节目页面缓存）
 * - searchPodcasts(keyword) —— Apple Search 发现层（限流由 adapter 内部处理）
 * - searchLrtsBooks(keyword) —— LRTS 懒人听书关键词搜索（/ajax/search → bookResult）
 * - searchNeteaseRadios(keyword) / loadNeteaseToplist() / loadNeteaseCategories() /
 *   loadNeteaseCategoryRadios(cateId) —— 网易云电台发现层（weapi 免登录）
 * - filterSubscribed(keyword) —— 本地订阅节目按 title/author 子串过滤（纯客户端）
 * - lookupPodcast(collectionId) —— 拿到 feedUrl 后一般跟 subscribeShow 串联使用
 * - loadHomeFeed() / loadCategories() / loadRankList(rankId) —— LRTS 原站体验入口
 *   （仅在 plugin audioBuiltins 启用 lrts 时可用）
 * - loadPlayUrl(episode) —— 单集播放 URL 二次获取（按 showId kind 路由到 lrts / netease）
 *
 * 注意：当前 episodes 不缓存在 store，避免 RSS 多、单集列表大的节目把 store 撑爆；
 *       UI 层用 Map<id, AudioEpisode[]> 自己做组件级缓存。
 *
 * id 模型（2026-08-26 LRTS 改造）：
 * - subscribeShow 接受 `kind:sourceId` 形式 id（如 `rss:https://...` / `lrts:73463570`）
 * - 手动添加 RSS URL 时，UI 层包成 `rss:<url>` 再传
 * - store 按 id 去重（不是 feedUrl）
 */

import { ref } from 'vue'
import { getAudioAdapter, getItunesDiscovery, getLrtsAdapter, getNeteaseRadioAdapter, getXimalayaAdapter } from '../adapters/factory'
import { useAudioSubscriptionStore } from '../stores/audio-subscription'
import { useAudioHistoryStore } from '../stores/audio-history'
import type { AudioEpisode, AudioShow, AudioSourceKind, LrtsBook, NeteaseRadio, NeteaseRadioCategory } from '../types'
import { makeAudioId, parseAudioId } from '../types'

export function useAudio() {
  const subscriptionStore = useAudioSubscriptionStore()
  const historyStore = useAudioHistoryStore()
  const loading = ref(false)
  const lastError = ref<string | null>(null)

  function clearError() {
    lastError.value = null
  }

  /** id 是 `kind:sourceId` 形式；adapter 按 kind 路由。 */
  async function subscribeShow(id: string): Promise<AudioShow | null> {
    const trimmed = id.trim()
    if (!trimmed) {
      lastError.value = '请输入节目 id'
      return null
    }
    const parsed = parseAudioId(trimmed)
    if (!parsed) {
      lastError.value = '节目 id 必须是 `kind:sourceId` 形式（如 `rss:https://...` 或 `lrts:73463570`）'
      return null
    }
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter(parsed.kind)
      if (!adapter) throw new Error(`${parsed.kind} adapter 未注册（或未启用）`)
      const show = await adapter.fetchShow(trimmed)
      subscriptionStore.subscribe(show)
      return show
    }
    catch (e: any) {
      lastError.value = `订阅失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  /** 取消订阅。id 是 `kind:sourceId` 形式。 */
  async function unsubscribeShow(id: string): Promise<void> {
    subscriptionStore.unsubscribe(id)
  }

  async function refreshShow(id: string): Promise<AudioShow | null> {
    const parsed = parseAudioId(id)
    if (!parsed) {
      lastError.value = '节目 id 格式不合法'
      return null
    }
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter(parsed.kind)
      if (!adapter) throw new Error(`${parsed.kind} adapter 未注册（或未启用）`)
      const show = await adapter.fetchShow(id)
      // 保留 subscribed 状态：upsertShow 强制覆盖为 true 不对；
      // 沿用 store 里的 subscribed 字段
      const prev = subscriptionStore.getShow(id)
      subscriptionStore.upsertShow(show, prev?.subscribed ?? false)
      subscriptionStore.touchLastFetched(id)
      return show
    }
    catch (e: any) {
      lastError.value = `刷新失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  /**
   * 拉单集列表（分页）。LRTS 走 getBookMenu 分页接口；其他 adapter 一次返完（hasMore=false）。
   *
   * 入参：
   * - id: show id（`kind:sourceId`）
   * - pageNum: 页码（从 1 开始），默认 1
   * - pageSize: 每页条数，默认 50
   *
   * 出参：{ episodes, total, hasMore }
   */
  async function loadEpisodes(id: string, pageNum = 1, pageSize = 50): Promise<{
    episodes: AudioEpisode[]
    total: number
    hasMore: boolean
  }> {
    const parsed = parseAudioId(id)
    if (!parsed) return { episodes: [], total: 0, hasMore: false }
    loading.value = true
    lastError.value = null
    try {
      const adapter = getAudioAdapter(parsed.kind)
      if (!adapter) throw new Error(`${parsed.kind} adapter 未注册（或未启用）`)
      return await adapter.fetchEpisodes(id, pageNum, pageSize)
    }
    catch (e: any) {
      lastError.value = `拉取单集失败：${e?.message || '未知错误'}`
      return { episodes: [], total: 0, hasMore: false }
    }
    finally {
      loading.value = false
    }
  }

  async function searchPodcasts(keyword: string, country?: string): Promise<AudioShow[]> {
    const kw = keyword.trim()
    if (!kw) return []
    loading.value = true
    lastError.value = null
    try {
      const discovery = getItunesDiscovery()
      if (!discovery) throw new Error('iTunes discovery 未注册')
      return await discovery.searchPodcasts(kw, country)
    }
    catch (e: any) {
      lastError.value = `搜索失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /**
   * LRTS 懒人听书关键词搜索。
   * 调 /ajax/search → bookResult.list，返回 LrtsBook[]。
   * 空关键词返回 []（不调网络）。
   */
  async function searchLrtsBooks(keyword: string): Promise<LrtsBook[]> {
    const kw = keyword.trim()
    if (!kw) return []
    loading.value = true
    lastError.value = null
    try {
      const adapter = getLrtsAdapter()
      if (!adapter) throw new Error('LRTS adapter 未启用（请检查 audioBuiltins 设置）')
      return await adapter.searchBooks(kw)
    }
    catch (e: any) {
      lastError.value = `LRTS 搜索失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /**
    本地订阅过滤：按 keyword 匹配 title / author（大小写不敏感、子串匹配）。
    不走网络，纯客户端 store 过滤。空 keyword 返全部订阅。
  */
  function filterSubscribed(keyword: string): AudioShow[] {
    const all = subscriptionStore.subscribedShows
    const kw = keyword.trim().toLowerCase()
    if (!kw) return all
    return all.filter((s) => {
      const t = (s.title || '').toLowerCase()
      const a = (s.author || '').toLowerCase()
      return t.includes(kw) || a.includes(kw)
    })
  }

  async function lookupPodcast(collectionId: string, country?: string): Promise<AudioShow | null> {
    loading.value = true
    lastError.value = null
    try {
      const discovery = getItunesDiscovery()
      if (!discovery) throw new Error('iTunes discovery 未注册')
      const show = await discovery.lookupByCollectionId(collectionId, country)
      // 不自动订阅，只返回 show 让 UI 引导用户点订阅
      return show
    }
    catch (e: any) {
      lastError.value = `查询失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  /** LRTS 原站体验入口：首页推荐（轮播 + 推荐书 + 分组）。仅在 lrts adapter 启用时可用。 */
  async function loadHomeFeed() {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getLrtsAdapter()
      if (!adapter) throw new Error('LRTS adapter 未启用（请检查 audioBuiltins 设置）')
      return await adapter.fetchHomeFeed()
    }
    catch (e: any) {
      lastError.value = `加载 LRTS 首页失败：${e?.message || '未知错误'}`
      return null
    }
    finally {
      loading.value = false
    }
  }

  /** LRTS 分类列表。 */
  async function loadCategories() {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getLrtsAdapter()
      if (!adapter) throw new Error('LRTS adapter 未启用')
      return await adapter.fetchCategories()
    }
    catch (e: any) {
      lastError.value = `加载 LRTS 分类失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /** LRTS 排行榜详情。 */
  async function loadRankList(rankId: number, rangeType?: number) {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getLrtsAdapter()
      if (!adapter) throw new Error('LRTS adapter 未启用')
      return await adapter.fetchRankList(rankId, rangeType)
    }
    catch (e: any) {
      lastError.value = `加载 LRTS 排行榜失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /**
    单集播放 URL 二次获取（按 showId 的 kind 路由）。目前 lrts / netease 的单集
    audioUrl 为空、播放前现取时效签名直链；rss/itunes 单集自带直链不会走到这里。
    失败抛错由 UI 决定 toast 内容。
  */
  async function loadPlayUrl(episode: AudioEpisode): Promise<string> {
    const parsed = parseAudioId(episode.showId)
    if (parsed?.kind === 'netease') {
      const adapter = getNeteaseRadioAdapter()
      if (!adapter) throw new Error('网易云电台 adapter 未启用')
      return await adapter.fetchPlayUrl(episode)
    }
    if (parsed?.kind === 'ximalaya') {
      const adapter = getXimalayaAdapter()
      if (!adapter) throw new Error('喜马拉雅 adapter 未启用')
      return await adapter.fetchPlayUrl(episode)
    }
    // rss/itunes 单集自带直链，正常播放路径不会走到这里；给 kind 明确的报错而不是误导进 LRTS 路由
    if (parsed?.kind === 'rss' || parsed?.kind === 'itunes') {
      throw new Error('该单集自带直链，无需二次获取播放 URL')
    }
    const adapter = getLrtsAdapter()
    if (!adapter) throw new Error('LRTS adapter 未启用')
    return await adapter.fetchPlayUrl(episode)
  }

  /**
   * 分类下的书籍列表（分页）。仅 LRTS adapter 可用。
   * 入参：categoryId 分类 id；pageNum 从 1 开始；pageSize 默认 20。
   * 出参：{ books, total, hasMore }
   */
  async function loadCategoryBooks(categoryId: number, pageNum = 1, pageSize = 20): Promise<{
    books: LrtsBook[]
    total: number
    hasMore: boolean
  }> {
    const adapter = getLrtsAdapter()
    if (!adapter) throw new Error('LRTS adapter 未启用')
    loading.value = true
    lastError.value = null
    try {
      return await adapter.fetchCategoryBooks(categoryId, pageNum, pageSize)
    }
    catch (e: any) {
      lastError.value = `拉取分类书籍失败：${e?.message || '未知错误'}`
      return { books: [], total: 0, hasMore: false }
    }
    finally {
      loading.value = false
    }
  }
  function rssId(feedUrl: string): string {
    return makeAudioId('rss', feedUrl)
  }

  /** 便利函数：LRTS bookId → show id。 */
  function lrtsId(bookId: string | number): string {
    return makeAudioId('lrts', bookId)
  }

  /** 便利函数：网易云 radioId → show id。 */
  function neteaseId(radioId: string | number): string {
    return makeAudioId('netease', radioId)
  }

  /** 便利函数：喜马拉雅 albumId → show id。 */
  function ximalayaId(albumId: string | number): string {
    return makeAudioId('ximalaya', albumId)
  }

  /** 网易云电台搜索（type=1009）。空关键词返回 []（不调网络）。 */
  async function searchNeteaseRadios(keyword: string, pageSize = 30): Promise<NeteaseRadio[]> {
    const kw = keyword.trim()
    if (!kw) return []
    loading.value = true
    lastError.value = null
    try {
      const adapter = getNeteaseRadioAdapter()
      if (!adapter) throw new Error('网易云电台 adapter 未启用（请检查 audioBuiltins 设置）')
      return await adapter.searchRadios(kw, pageSize)
    }
    catch (e: any) {
      lastError.value = `网易云电台搜索失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /** 网易云电台总榜。 */
  async function loadNeteaseToplist(): Promise<NeteaseRadio[]> {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getNeteaseRadioAdapter()
      if (!adapter) throw new Error('网易云电台 adapter 未启用')
      return await adapter.fetchToplist()
    }
    catch (e: any) {
      lastError.value = `加载网易云榜单失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /** 网易云电台分类列表（动态拉取，不硬编码）。 */
  async function loadNeteaseCategories(): Promise<NeteaseRadioCategory[]> {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getNeteaseRadioAdapter()
      if (!adapter) throw new Error('网易云电台 adapter 未启用')
      return await adapter.fetchCategories()
    }
    catch (e: any) {
      lastError.value = `加载网易云分类失败：${e?.message || '未知错误'}`
      return []
    }
    finally {
      loading.value = false
    }
  }

  /** 网易云分类下的电台列表（分页）。cateId 来自 loadNeteaseCategories（如 10001=有声书）。 */
  async function loadNeteaseCategoryRadios(cateId: number, pageNum = 1, pageSize = 30): Promise<{
    radios: NeteaseRadio[]
    total: number
    hasMore: boolean
  }> {
    loading.value = true
    lastError.value = null
    try {
      const adapter = getNeteaseRadioAdapter()
      if (!adapter) throw new Error('网易云电台 adapter 未启用')
      return await adapter.fetchCategoryRadios(cateId, pageNum, pageSize)
    }
    catch (e: any) {
      lastError.value = `拉取分类电台失败：${e?.message || '未知错误'}`
      return { radios: [], total: 0, hasMore: false }
    }
    finally {
      loading.value = false
    }
  }

  function getHistory(showId: string, episodeId: string) {
    return historyStore.get(showId, episodeId)
  }

  function clearError_() {
    clearError()
  }

  return {
    loading,
    lastError,
    clearError: clearError_,
    subscribeShow,
    unsubscribeShow,
    refreshShow,
    loadEpisodes,
    filterSubscribed,
    searchPodcasts,
    searchLrtsBooks,
    lookupPodcast,
    loadHomeFeed,
    loadCategories,
    loadCategoryBooks,
    loadRankList,
    loadPlayUrl,
    rssId,
    lrtsId,
    neteaseId,
    ximalayaId,
    searchNeteaseRadios,
    loadNeteaseToplist,
    loadNeteaseCategories,
    loadNeteaseCategoryRadios,
    getHistory,
  }
}
