// 漫画搜索顶栏触发总线：keyword / searched 状态模块级单例，
// ComicSearchField（顶栏）与 ComicSearch.vue（页面）各自注入拿同一份状态。
// 搜索编排（doSearch）留在页面，setup 时经 registerSearcher 注册，字段组件经 doSearch 委托触发。
import { ref } from 'vue'

const keyword = ref('')
const searched = ref(false)

type Searcher = (kw?: string) => unknown
let searcher: Searcher | null = null

export function useComicSearchTrigger() {
  return {
    keyword,
    searched,
    /** 页面 setup 时注册自己的搜索编排（页面卸载时传 null 注销） */
    registerSearcher(fn: Searcher | null) {
      searcher = fn
    },
    /** 字段组件触发搜索（委托页面实现） */
    doSearch(kw?: string) {
      return searcher?.(kw)
    },
  }
}