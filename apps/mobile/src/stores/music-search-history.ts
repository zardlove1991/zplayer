import { defineStore } from 'pinia'

const MAX_HISTORY = 10

export const useMusicSearchHistoryStore = defineStore('music-search-history', () => {
  const history = ref<string[]>([])

  function add(keyword: string) {
    const kw = keyword.trim()
    if (!kw) return
    // 移到队首 + 去重
    history.value = [kw, ...history.value.filter(k => k !== kw)].slice(0, MAX_HISTORY)
  }

  function remove(keyword: string) {
    history.value = history.value.filter(k => k !== keyword)
  }

  function clear() {
    history.value = []
  }

  return { history, add, remove, clear }
}, {
  persist: true,
})
