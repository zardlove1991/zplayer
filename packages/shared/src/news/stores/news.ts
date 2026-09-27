// packages/shared/src/news/stores/news.ts
// 新闻配置 store：60s 服务地址 / 频道开关 / RSS 订阅（预设 + 自定义）。
// 预设源随应用内置（公开官方 RSS + MIT 公共聚合 API，定位同 weather 模块，
// 非 video/novel/live 的「零内置灰色源」基调）；列表数据一律内存缓存不落盘
// （cover 签名 URL 有时效），运行态在 useNews composable（同 torrent-search）。
// 隐私红线：本 store 不注册进 useSync（packages/shared/src/sync/useSync.ts），
// 订阅配置永不出本机（__tests__ 有防回归断言）。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { NEWS_60S_DEFAULT_BASE, PRESET_FEEDS } from '../client'
import { HOTLIST_CHANNELS } from '../types'
import type { HotlistChannel, NewsReaderMode, RssFeedConfig } from '../types'

/** 60s 公共实例默认地址（限流为分钟级低频场景可承受；用户可在设置换自部署实例） */
export const DEFAULT_HOTLIST_BASE_URL = NEWS_60S_DEFAULT_BASE

function genId(): string {
  // APP 逻辑层可能没有 crypto.randomUUID，退化为时间戳 + 随机段
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `feed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export interface RssFeedInput {
  name: string
  url: string
  enabled?: boolean
}

export const useNewsStore = defineStore(
  'news',
  () => {
    /** 60s 服务根地址（设置页可换自部署实例） */
    const hotlistBaseURL = ref(DEFAULT_HOTLIST_BASE_URL)
    /** 停用的热榜频道 */
    const disabledChannels = ref<HotlistChannel[]>([])
    /** RSS 订阅（预设 + 自定义混合列表；预设 builtIn 只可停用） */
    const feeds = ref<RssFeedConfig[]>(PRESET_FEEDS.map(f => ({ ...f })))
    /** 阅读方式（点击条目的主行为；条目旁 ↗ 按钮始终走系统浏览器） */
    const readerMode = ref<NewsReaderMode>('internal')

    const enabledChannels = computed(() =>
      HOTLIST_CHANNELS.filter(c => !disabledChannels.value.includes(c.id)),
    )
    const enabledFeeds = computed(() => feeds.value.filter(f => f.enabled))

    function setHotlistBaseURL(input: string): void {
      hotlistBaseURL.value = input.trim() || DEFAULT_HOTLIST_BASE_URL
    }

    function resetHotlistBaseURL(): void {
      hotlistBaseURL.value = DEFAULT_HOTLIST_BASE_URL
    }

    function setReaderMode(mode: NewsReaderMode): void {
      readerMode.value = mode === 'external' ? 'external' : 'internal'
    }

    function toggleChannel(id: HotlistChannel, disabled?: boolean): void {
      const isDisabled = disabledChannels.value.includes(id)
      const wantDisabled = disabled ?? !isDisabled
      if (wantDisabled === isDisabled) return
      disabledChannels.value = wantDisabled
        ? [...disabledChannels.value, id]
        : disabledChannels.value.filter(c => c !== id)
    }

    /** 预设合并：persist 恢复后补齐新版本新增的预设 id（用户停用状态不受影响） */
    function ensurePresetFeeds(): void {
      for (const preset of PRESET_FEEDS) {
        if (!feeds.value.some(f => f.id === preset.id)) {
          feeds.value = [...feeds.value, { ...preset }]
        }
      }
    }

    function addFeed(input: RssFeedInput): RssFeedConfig {
      const feed: RssFeedConfig = {
        id: genId(),
        name: input.name.trim() || '未命名订阅',
        url: input.url.trim(),
        builtIn: false,
        enabled: input.enabled ?? true,
      }
      feeds.value = [...feeds.value, feed]
      return feed
    }

    function updateFeed(id: string, patch: Partial<Omit<RssFeedConfig, 'id' | 'builtIn'>>): void {
      feeds.value = feeds.value.map(f => (f.id === id ? { ...f, ...patch, id: f.id, builtIn: f.builtIn } : f))
    }

    function removeFeed(id: string): void {
      // 预设不可删（隐私红线：内置清单固定，只可停用）
      feeds.value = feeds.value.filter(f => f.id !== id || f.builtIn)
    }

    function toggleFeed(id: string, enabled?: boolean): void {
      feeds.value = feeds.value.map(f => (f.id === id ? { ...f, enabled: enabled ?? !f.enabled } : f))
    }

    return {
      hotlistBaseURL,
      disabledChannels,
      feeds,
      readerMode,
      enabledChannels,
      enabledFeeds,
      setHotlistBaseURL,
      resetHotlistBaseURL,
      setReaderMode,
      toggleChannel,
      ensurePresetFeeds,
      addFeed,
      updateFeed,
      removeFeed,
      toggleFeed,
    }
  },
  {
    persist: true,
  },
)
