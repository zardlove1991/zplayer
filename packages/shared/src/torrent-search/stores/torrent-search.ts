// packages/shared/src/torrent-search/stores/torrent-search.ts
// 磁力搜索源配置 store（多源 + 搜索历史），持久化。
// 同 pan store：服务由用户自备，地址手动配置，公开仓库不内置任何源地址 / 实例 / 索引数据。
// 隐私红线：本 store 不注册进 useSync（packages/shared/src/sync/useSync.ts），
// 源配置与搜索历史永不出本机（同 desktop torrent store 的红线；__tests__ 有防回归断言）。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { BUILTIN_APIBAY_SOURCE, BUILTIN_PANSOU_SOURCE } from '../types'
import type { TorrentSearchSourceConfig, TorrentSearchSourceKind } from '../types'

/** 搜索历史上限（防 localStorage 膨胀） */
export const TORRENT_SEARCH_MAX_HISTORY = 20

function genId(): string {
  // APP 逻辑层可能没有 crypto.randomUUID，退化为时间戳 + 随机段
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `ts-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export interface TorrentSearchSourceInput {
  name: string
  kind: TorrentSearchSourceKind
  baseURL: string
  apiKey?: string
  enabled?: boolean
}

export const useTorrentSearchStore = defineStore(
  'torrent-search',
  () => {
    /** 搜索源列表（设置页 CRUD；内置聚合源不在此列，见 builtinPansouEnabled） */
    const sources = ref<TorrentSearchSourceConfig[]>([])
    /** 搜索历史（队首最新，去重，仅存本机） */
    const searchHistory = ref<string[]>([])
    /** 内置聚合默认源开关（pansou 服务复用网盘搜索页配置；默认开，装好即可搜） */
    const builtinPansouEnabled = ref(true)
    /** 内置 TPB 索引源开关（apibay.org，seeders/size 齐全；默认开） */
    const builtinApibayEnabled = ref(true)

    const enabledSources = computed(() => sources.value.filter(s => s.enabled))
    /** 参与搜索的全部目标源（chip 展示顺序：内置 TPB 索引 → 内置聚合 → 自建；结果列表另按 seeders 降序） */
    const enabledTargets = computed(() => [
      ...(builtinApibayEnabled.value ? [BUILTIN_APIBAY_SOURCE] : []),
      ...(builtinPansouEnabled.value ? [BUILTIN_PANSOU_SOURCE] : []),
      ...enabledSources.value,
    ])
    const isConfigured = computed(() => sources.value.length > 0)
    /** 是否还有任何可用搜索目标（内置 + 自建；UI 空态判断用） */
    const hasAnySource = computed(() => builtinPansouEnabled.value || builtinApibayEnabled.value || sources.value.length > 0)

    function addSource(input: TorrentSearchSourceInput): TorrentSearchSourceConfig {
      const src: TorrentSearchSourceConfig = {
        id: genId(),
        name: input.name.trim() || '未命名源',
        kind: input.kind,
        baseURL: input.baseURL.trim(),
        apiKey: input.apiKey?.trim() || undefined,
        enabled: input.enabled ?? true,
      }
      sources.value = [...sources.value, src]
      return src
    }

    function updateSource(id: string, patch: Partial<Omit<TorrentSearchSourceConfig, 'id'>>): void {
      sources.value = sources.value.map(s => (s.id === id ? { ...s, ...patch, id: s.id } : s))
    }

    function removeSource(id: string): void {
      sources.value = sources.value.filter(s => s.id !== id)
    }

    function toggleSource(id: string, enabled?: boolean): void {
      sources.value = sources.value.map(s => (s.id === id ? { ...s, enabled: enabled ?? !s.enabled } : s))
    }

    function addHistory(kw: string) {
      const value = kw.trim()
      if (!value) return
      searchHistory.value = [value, ...searchHistory.value.filter(k => k !== value)].slice(0, TORRENT_SEARCH_MAX_HISTORY)
    }

    function removeHistory(kw: string) {
      searchHistory.value = searchHistory.value.filter(k => k !== kw)
    }

    function clearHistory() {
      searchHistory.value = []
    }

    return {
      sources,
      searchHistory,
      builtinPansouEnabled,
      builtinApibayEnabled,
      enabledSources,
      enabledTargets,
      isConfigured,
      hasAnySource,
      addSource,
      updateSource,
      removeSource,
      toggleSource,
      addHistory,
      removeHistory,
      clearHistory,
    }
  },
  {
    persist: true,
  },
)
