/**
 * Audio 搜索历史 store —— 用户搜索过的关键词。
 *
 * 与 music-search-history 同款设计：
 * - Pinia + persist: true（默认 localStorage，按需白名单）
 * - add(keyword) 时移到队首 + 去重，超出 MAX_HISTORY 截断
 * - remove(keyword) / clear() 暴露给 UI 用
 *
 * 本地搜索结果（匹配用户已订阅节目）走 useAudio.searchAll() 的本地分支，
 * 持久化只用这个 store 存关键词。
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'

const MAX_HISTORY = 10

export const useAudioSearchHistoryStore = defineStore('audio-search-history', () => {
  const history = ref<string[]>([])

  function add(keyword: string) {
    const kw = keyword.trim()
    if (!kw) return
    // 移到队首 + 去重
    history.value = [kw, ...history.value.filter((k: string) => k !== kw)].slice(0, MAX_HISTORY)
  }

  function remove(keyword: string) {
    history.value = history.value.filter((k: string) => k !== keyword)
  }

  function clear() {
    history.value = []
  }

  return { history, add, remove, clear }
}, {
  persist: true,
})
