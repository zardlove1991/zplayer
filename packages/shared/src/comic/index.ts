// comic shared barrel: 站点适配器 + factory + stores + composables + 规则漫画源 + health utils。
// adapter class 不直接 export，调用方用 getComicAdapter(key)。
// 页面（Naive UI）留各端（desktop 6 views；mobile Phase 2）。
export * from './adapters/types'
export * from './adapters/factory'
export * from './adapters/rule-types'
export * from './adapters/utils'

export * from './stores/comic-bookshelf'
export * from './stores/comic-history'
export * from './stores/comic-setting'
export * from './stores/comic-source'
export * from './stores/comic-source-health'
export * from './stores/comic-updates'

export * from './composables/useComic'
export * from './composables/useComicSourceHealth'

export * from './utils/comic-health'
export * from './types/comic-health'
