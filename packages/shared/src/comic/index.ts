// comic shared barrel: 1 site adapter + factory + 3 stores + 1 composable。
// adapter class 不直接 export，调用方用 getComicAdapter(key)。
// 页面（Naive UI）留各端（desktop 6 views；mobile Phase 2）。
export * from './adapters/types'
export * from './adapters/factory'

export * from './stores/comic-bookshelf'
export * from './stores/comic-history'
export * from './stores/comic-setting'

export * from './composables/useComic'