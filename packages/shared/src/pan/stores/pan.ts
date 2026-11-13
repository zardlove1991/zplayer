// packages/shared/src/pan/stores/pan.ts
// 网盘搜索配置 store（pansou 服务地址 / token / 盘类型过滤 / 搜索历史），持久化。
// 同 ai store：服务由用户自建或使用已知实例，地址手动配置，公开仓库不内置。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { PanCloudType } from '../types'

/** 搜索历史上限（防 localStorage 膨胀） */
export const PAN_MAX_HISTORY = 20

export interface PanStoreConfig {
  baseURL?: string
  token?: string
  cloudTypes?: PanCloudType[] | string[]
}

export const usePanStore = defineStore(
  'pan',
  () => {
    /** pansou 服务地址，如 http://192.168.1.10:8888 */
    const baseURL = ref('')
    /** 服务端 AUTH_ENABLED=true 时填写 */
    const token = ref('')
    /** 盘类型过滤，空数组 = 不过滤（全部类型） */
    const cloudTypes = ref<string[]>([])
    /** 搜索后自动批量检测链接有效性（偏好卡开关，检测落地后视图层过滤 bad 链接） */
    const autoCheck = ref(true)
    /** 搜索历史（队首最新，去重） */
    const searchHistory = ref<string[]>([])

    const isConfigured = computed(() => Boolean(baseURL.value.trim()))

    function setConfig(cfg: PanStoreConfig) {
      if (cfg.baseURL !== undefined) baseURL.value = cfg.baseURL.trim()
      if (cfg.token !== undefined) token.value = cfg.token.trim()
      if (cfg.cloudTypes !== undefined) cloudTypes.value = [...cfg.cloudTypes]
    }

    function addHistory(kw: string) {
      const value = kw.trim()
      if (!value) return
      searchHistory.value = [value, ...searchHistory.value.filter(k => k !== value)].slice(0, PAN_MAX_HISTORY)
    }

    function removeHistory(kw: string) {
      searchHistory.value = searchHistory.value.filter(k => k !== kw)
    }

    function clearHistory() {
      searchHistory.value = []
    }

    return {
      baseURL,
      token,
      cloudTypes,
      autoCheck,
      searchHistory,
      isConfigured,
      setConfig,
      addHistory,
      removeHistory,
      clearHistory,
    }
  },
  {
    persist: true,
  },
)
