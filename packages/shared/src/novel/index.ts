// novel shared barrel: 4 site adapter + factory + 2 rules + 5 stores + 4 composables。
// 各 adapter class 不直接 export，调用方用 getNovelAdapter(key)。
// 页面（uni/Naive UI）+ uni composable 留各端（mobile 5 页 / desktop 7 views）。
export * from './adapters/types'
export * from './adapters/rule-types'
export * from './adapters/so-novel-converter'
export * from './adapters/match'
export * from './adapters/utils'
export * from './adapters/factory'

export * from './stores/novel-bookshelf'
export * from './stores/novel-history'
export * from './stores/novel-setting'
export * from './stores/novel-source'
export * from './stores/novel-export'
export * from './stores/novel-bookmark'
export * from './stores/novel-source-health'

export * from './composables/useNovel'
export * from './composables/useNovelRanking'
export * from './composables/useNovelCategory'
export * from './composables/novel-reader-engine'
export * from './composables/useNovelSourceHealth'
export * from './composables/useNovelTts'
export * from './tts'
export * from './utils/novel-resolve-cache'
export * from './utils/novel-health'
export * from './utils/novel-txt-export'
export * from './types/novel-health'
