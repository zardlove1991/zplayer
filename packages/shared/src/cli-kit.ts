// packages/shared/src/cli-kit.ts
// CLI 专用纯净子入口：只导出「零 Vue / 零 Pinia / 零 uni / 零副作用」的模块。
// 新增导出前先确认目标文件没有 import barrel、没有 defineStore、没有副作用语句。
// 门禁：packages/shared/scripts/verify-cli-kit.mts（纯 Node import）
//      + apps/cli/scripts/build.mjs（esbuild metafile 断言无 vue/pinia/persist-migrations/abort-shim）。
export * from './core/types'
export * from './core/http'
export * from './core/http-error'
export * from './core/concurrency'
export * from './core/url'
export * from './core/utils'
export * from './core/wbi-sign'
export * from './core/binary'
export * from './video/adapters/factory'
export * from './video/adapters/types'
export * from './video/site-probe'
export * from './video/utils/search-relevance'
export * from './video/utils/play-page-resolve'
export * from './tvbox/parse'
export * from './tvbox/client'
export * from './live/iptvParser'
export * from './live/types'
export * from './sync/types'
export * from './sync/crypto'
// 来自 pinia store 文件的类型只能 type-only re-export（编译期擦除，不进模块图）
export type { Site } from './video/stores/site'
// 类型增强（等价 shared/src/global.d.ts 的作用域）：export type 把 store 文件拖进 CLI 的
// tsc 程序后，其 { persist: true } 选项需要本增强才合法。type-only —— 编译期擦除，
// 不会把插件拉进运行时 bundle（门禁②兜底）。
import type {} from 'pinia-plugin-persistedstate'
