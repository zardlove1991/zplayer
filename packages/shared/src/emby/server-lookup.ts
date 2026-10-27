// packages/shared/src/emby/server-lookup.ts
// Emby 服务器凭据解析缝（照 progress.ts 的 bindEmbyServerResolver 同款模式）。
// emby store（pinia）在本模块加载时自绑定 deferred 闭包；CLI 等无 pinia 环境不加载
// store 模块 → lookupEmbyServer 返回 undefined，调用方按「凭据不可得」处理。
// 本文件必须保持零 vue / 零 pinia 依赖（CLI 门禁②扫 pinia，见 apps/cli/scripts/build.mjs）。
import type { EmbyServer } from './types'

export type EmbyServerLookup = (serverId: string) => EmbyServer | undefined

let lookup: EmbyServerLookup | null = null

export function bindEmbyServerLookup(fn: EmbyServerLookup): void {
  lookup = fn
}

export function lookupEmbyServer(serverId: string): EmbyServer | undefined {
  return lookup?.(serverId)
}
