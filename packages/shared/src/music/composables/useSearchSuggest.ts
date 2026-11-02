import { ref } from 'vue'
import type { MusicSuggestion } from '../adapters/types'

/** 输入停顿多久后请求联想（对齐 mygo ui_suggest.go suggestDelay） */
export const SUGGEST_DEBOUNCE_MS = 220

/**
 * 搜索联想状态机：防抖 + gen 守卫（迟到响应不覆盖新输入）。
 * 数据源由调用方注入（netease searchSuggest），UI 端只管 onInput/dismiss。
 */
export function useSearchSuggest(fetcher: (keyword: string) => Promise<MusicSuggestion[]>) {
  const suggestions = ref<MusicSuggestion[]>([])
  const loading = ref(false)
  let timer: ReturnType<typeof setTimeout> | null = null
  let gen = 0

  function onInput(keyword: string) {
    const q = keyword.trim()
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!q) {
      gen++
      suggestions.value = []
      loading.value = false
      return
    }
    loading.value = true
    const myGen = ++gen
    timer = setTimeout(async () => {
      try {
        const list = await fetcher(q)
        if (myGen === gen)
          suggestions.value = list
      }
      catch {
        if (myGen === gen)
          suggestions.value = []
      }
      finally {
        if (myGen === gen)
          loading.value = false
      }
    }, SUGGEST_DEBOUNCE_MS)
  }

  function dismiss() {
    gen++
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    suggestions.value = []
    loading.value = false
  }

  return { suggestions, loading, onInput, dismiss }
}