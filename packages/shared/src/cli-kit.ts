// packages/shared/src/cli-kit.ts
// CLI 专用纯净子入口：只导出「零 Vue / 零 Pinia / 零 uni / 零副作用」的模块。
// 新增导出前先确认目标文件没有 import barrel、没有 defineStore、没有副作用语句。
// 门禁：packages/shared/scripts/verify-cli-kit.mts（纯 Node import）
//      + apps/cli/scripts/build.mjs（esbuild metafile 断言无 vue/pinia/persist-migrations/abort-shim）。
export * from './core/types'
export * from './core/http'
export * from './core/storage'
export * from './core/http-error'
export * from './core/concurrency'
export * from './core/url'
export * from './core/utils'
export * from './core/wbi-sign'
export * from './core/binary'
export * from './video/adapters/factory'
export * from './video/adapters/types'
// 音乐：纯工厂 + 跨源搜索内核 + 网易 deviceId（零 store / 零 barrel），CLI 无 Pinia 也能用
export * from './music/adapters/types'
export * from './music/adapters/cli-adapters'
export { ensureNeteaseDeviceId } from './music/adapters/netease-device'
// 小说：规则适配器工厂 + 跨源搜索内核 + 匹配/合并纯函数（零 store / 零 barrel），
// CLI 无 Pinia 也能用。gate 的纯内核（超时 + 会话熔断）由 cli-search 间接引用。
export * from './novel/adapters/types'
export * from './novel/adapters/rule-types'
export * from './novel/adapters/match'
export * from './novel/adapters/cli-search'
export * from './novel/utils/novel-source-kernel'
// 漫画：内置站 + 规则适配器工厂 + 跨源搜索内核 + 合并纯函数（零 store / 零 barrel），
// CLI 无 Pinia 也能用。App 的 factory / useComic 保持原样读 store，CLI 走显式入参。
export * from './comic/adapters/types'
export * from './comic/adapters/rule-types'
export * from './comic/adapters/cli-search'
export * from './video/site-probe'
export * from './video/cross-search'
export * from './video/match-score'
export * from './video/utils/search-relevance'
export * from './video/utils/title-normalize'
export * from './video/utils/tmdb-keyword'
export * from './video/utils/play-page-resolve'
export * from './tvbox/parse'
export * from './tvbox/client'
export * from './live/iptvParser'
export * from './live/types'
export * from './live/catchup'
// xmltvParser 与 iptvParser 有两个同名符号（parseXmltv / parseXmltvTime），不能用 export *。
// 显式具名导出：稳健版 XMLTV 解析（支持 .xml.gz 与任意属性顺序）另起别名，保留旧名不破坏消费方。
export {
  decodeEpgText,
  parseEpg,
  parseEpgChannelNames,
  parseXmltv as parseEpgXmltv,
} from './live/xmltvParser'
export type { EpgPayload } from './live/xmltvParser'
// channel-probe 的纯函数判定层（CLI live 探活复用同一实现，防与批次 F 判定漂移；
// 该文件零 import 全自包含，编排器 probeOne/probeMany 不外泄——CLI 单级入口判定够用）
export { isM3u8Url, isM3u8Body, isErrorContentType, isPlaceholderUrl } from './live/channel-probe'
export * from './sync/types'
export * from './sync/crypto'
// 来自 pinia store 文件的类型只能 type-only re-export（编译期擦除，不进模块图）
export type { Site } from './video/stores/site'
// 类型增强（等价 shared/src/global.d.ts 的作用域）：export type 把 store 文件拖进 CLI 的
// tsc 程序后，其 { persist: true } 选项需要本增强才合法。type-only —— 编译期擦除，
// 不会把插件拉进运行时 bundle（门禁②兜底）。
import type {} from 'pinia-plugin-persistedstate'
