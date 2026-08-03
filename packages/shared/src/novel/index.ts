// novel shared barrel: 4 site adapter + factory + 2 rules + 5 stores + 4 composables。
// 各 adapter class 不直接 export，调用方用 getNovelAdapter(key)。
// 页面（uni/Naive UI）+ uni composable 留各端（mobile 5 页 / desktop 7 views）。
//
// ⚠️ Task 1 阶段为避免引用尚未存在的模块导致 barrel 编译/测试失败，
// 只 export 当前已存在的文件。后续 task 搬完 adapter / 其他 store /
// composables 后，再把以下 export 行逐条打开（保持最终 barrel 形态）：
//   export * from './adapters/rule-types'
//   export * from './adapters/match'
//   export * from './adapters/utils'
//   export * from './adapters/factory'
//   export * from './stores/novel-bookshelf'
//   export * from './stores/novel-history'
//   export * from './stores/novel-setting'
//   export * from './stores/novel-source'
//   export * from './composables/useNovel'
//   export * from './composables/useNovelRanking'
//   export * from './composables/novel-reader-engine'

export * from './adapters/types'

export * from './stores/novel-bookmark'

export * from './utils/novel-resolve-cache'