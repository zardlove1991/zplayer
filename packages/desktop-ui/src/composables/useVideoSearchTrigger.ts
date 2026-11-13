// 影视搜索顶栏触发总线：keyword 状态模块级单例，
// VideoSearchField（顶栏）与 Search.vue（页面）各自注入拿同一份状态。
// 搜索编排（handleSearch/doSearch/模式分发）留在页面，setup 时经 registerSearcher 注册，
// 字段组件经 handleSearch 委托触发（等价旧 handleSearch：同词 router.replace 不触发 watcher 时直搜）。
import { ref } from 'vue'

const keyword = ref('')

type Searcher = () => unknown
let searcher: Searcher | null = null

export function useVideoSearchTrigger() {
  return {
    keyword,
    /** 页面 setup 时注册自己的搜索编排（页面卸载时注册自己的编排，卸载时传 null 注销） */
    registerSearcher(fn: Searcher | null) {
      searcher = fn
    },
    /** 字段组件触发搜索（委托页面 handleSearch） */
    handleSearch() {
      return searcher?.()
    },
  }
}