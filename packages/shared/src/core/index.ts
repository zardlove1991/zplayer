// packages/shared/src/core/index.ts
// shared/core barrel: 跨端 HTTP 抽象 + 注入点 + WBI 签名 + 通用工具。video/music 子模块在 Task 6 / Phase 2 加。
export * from './types'

export * from './binary'
// 副作用：APP 逻辑层缺 AbortController 时安装最小垫片（必须在任何业务使用前）
import './abort-shim'
export * from './http'
export * from './http-error'
export * from './source-health'
export * from './storage'
export * from './storage-schema'
export * from './wbi-sign'
export * from './pic-host-fix'
export * from './utils'
export * from './format-time'
export * from './datetime'
export * from './url'
export * from './webdav'
export * from './github'
export * from './rule-diagnostics'
export * from './concurrency'
// 副作用：登记各持久化 store 的 schema 迁移（import @zplayer/shared/core 即生效，三个 main 不必各自记得）
import './persist-migrations'
