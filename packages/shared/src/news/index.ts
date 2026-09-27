// packages/shared/src/news/index.ts
// 新闻模块 barrel：热榜（60s API）+ RSS 订阅。三端直编；当前消费方仅 desktop（/news 路由）。

export * from './types'
export {
  NEWS_60S_DEFAULT_BASE,
  NEWS_TIMEOUT,
  NewsClientError,
  PRESET_FEEDS,
  extractFirstImage,
  fetchFeed,
  fetchHotlist,
  formatHotValue,
  normalizeHotlistItem,
  normalizeNewsBaseUrl,
  parseFeed,
  parseHotlist,
  stripHtml,
} from './client'
export { NEWS_REFETCH_INTERVAL, useNews } from './composables/useNews'
export { useNewsStore } from './stores/news'
