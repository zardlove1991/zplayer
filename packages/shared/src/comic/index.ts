// comic shared barrel: 1 site adapter + factory + 4 stores + 2 composables + health utils。
// adapter class 不直接 export，调用方用 getComicAdapter(key)。
// 页面（Naive UI）留各端（desktop 6 views；mobile Phase 2）。
export * from './adapters/types'
export * from './adapters/factory'

export * from './stores/comic-bookshelf'
export * from './stores/comic-history'
export * from './stores/comic-setting'
export * from './stores/comic-source-health'

export * from './composables/useComic'
export * from './composables/useComicSourceHealth'

export * from './utils/comic-health'
export * from './types/comic-health'