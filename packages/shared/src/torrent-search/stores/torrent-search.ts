// packages/shared/src/torrent-search/stores/torrent-search.ts
// 磁力搜索源配置 store（多源 + 搜索历史），持久化。
// 服务由用户自备（torznab/torrents-csv）或私有聚合插件分发（web 规则源，importWebSources upsert），
// 公开仓库不内置任何源地址 / 实例 / 索引数据。
// 隐私边界（2026-11-14 用户拍板改口）：源配置进云同步（sync/domains.ts collection 域 'torrent-search'，
// 只同步 sources），搜索历史仍仅本机（SYNC_PRIVACY_EXCLUSIONS module 'torrent-search-history'）。
// web 源 rule 是 JSON 可序列化对象，随源配置一起同步。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { BUILTIN_APIBAY_SOURCE, BUILTIN_PANSOU_SOURCE } from '../types'
import type { TorrentEngineRule, TorrentSearchSourceConfig, TorrentSearchSourceKind } from '../types'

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
        updatedAt: Date.now(),
        enabled: input.enabled ?? true,
      }
      sources.value = [...sources.value, src]
      return src
    }

    function updateSource(id: string, patch: Partial<Omit<TorrentSearchSourceConfig, 'id'>>): void {
      sources.value = sources.value.map(s => (s.id === id ? { ...s, ...patch, id: s.id, updatedAt: Date.now() } : s))
    }

    function removeSource(id: string): void {
      sources.value = sources.value.filter(s => s.id !== id)
    }

    function toggleSource(id: string, enabled?: boolean): void {
      sources.value = sources.value.map(s => (s.id === id ? { ...s, enabled: enabled ?? !s.enabled, updatedAt: Date.now() } : s))
    }

    /** 插件清单/手动导入的 web 源批量 upsert（按 id）。内容相同跳过；内容不同走 LWW：
     * incoming.updatedAt（插件清单 builtAt / 手动导入 Date.now()）> 本地 updatedAt 才更新——
     * 插件重拉不回滚用户的本地编辑/开关（对齐 importSites 语义 + 用户编辑优先） */
    function importWebSources(items: Array<{
      id: string
      name: string
      baseURL: string
      rule?: TorrentEngineRule
      enabled?: boolean
      updatedAt?: number
    }>): { added: number, updated: number, skipped: number } {
      let added = 0
      let updated = 0
      let skipped = 0
      const next = [...sources.value]
      const indexById = new Map(next.map((s, i) => [s.id, i] as const))
      for (const item of items) {
        if (!item?.id || !item.name || !item.baseURL) {
          skipped++
          continue
        }
        const idx = indexById.get(item.id)
        const incomingUpdatedAt = item.updatedAt ?? Date.now()
        if (idx == null) {
          next.push({
            id: item.id,
            name: item.name,
            kind: 'web',
            baseURL: item.baseURL,
            rule: item.rule,
            enabled: item.enabled ?? true,
            updatedAt: incomingUpdatedAt,
          })
          // 同批重复 id 幂等：Map 指向新追加条目，后续同 id 条目走更新臂（与 importSites 每次现查同语义）
          indexById.set(item.id, next.length - 1)
          added++
          continue
        }
        const local = next[idx]
        const incoming = {
          ...local,
          name: item.name,
          baseURL: item.baseURL,
          rule: item.rule,
          enabled: item.enabled ?? local.enabled,
          updatedAt: incomingUpdatedAt,
        }
        // 内容相同（剥离 updatedAt 后 JSON 比对）→ skip
        const same = JSON.stringify({ ...local, updatedAt: 0 }) === JSON.stringify({ ...incoming, updatedAt: 0 })
        if (same) {
          skipped++
          continue
        }
        if (incomingUpdatedAt > (local.updatedAt ?? 0)) {
          next[idx] = incoming
          updated++
        }
        else {
          skipped++
        }
      }
      sources.value = next
      return { added, updated, skipped }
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
      importWebSources,
      addHistory,
      removeHistory,
      clearHistory,
    }
  },
  {
    persist: true,
  },
)
