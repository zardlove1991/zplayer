import type { CreateDanmakuClientOptions, DanmakuClient } from './types'
import { createLocalDanmakuClient } from './local-client'
import { createPublicDanmakuClient } from './public-client'
import { createEmbeddedDanmakuClient } from './embedded-client'

export * from './types'
export * from './shield'
export * from './dedupe'

/**
 * 工厂函数:根据 kind 选 local / public / embedded 实现
 *
 * - local:localStorage 单机弹幕(需要 storage)
 * - public:弹弹 play 协议 v2 远程 API(需要 baseUrl,可选 token)
 * - embedded:资源站 m3u8 内置弹幕轨道(需要 matchId + entries,
 *   数据由端内提前 fetch + parse,本 client 只读)
 *
 * 端内典型用法(desktop,三级 fallback:内嵌 → 远程 → 本地):
 * ```ts
 * import { createDanmakuClient } from '@zplayer/shared/danmaku'
 *
 * const apiUrl = playerStore.danmakuApi.trim().replace(/\/v3\/?$/i, '')
 * const client = createDanmakuClient({
 *   kind: apiUrl ? 'public' : 'local',
 *   baseUrl: apiUrl || undefined,
 *   storage: window.localStorage,
 *   fetchImpl: window.fetch.bind(window),
 * })
 * ```
 */
export function createDanmakuClient(options: CreateDanmakuClientOptions): DanmakuClient {
  if (options.kind === 'local') {
    if (!options.storage) {
      throw new Error('createDanmakuClient: kind=local 需要 storage 实现')
    }
    return createLocalDanmakuClient(options.storage)
  }
  if (options.kind === 'embedded') {
    if (!options.matchId || !options.entries) {
      throw new Error('createDanmakuClient: kind=embedded 需要 matchId + entries')
    }
    return createEmbeddedDanmakuClient({
      matchId: options.matchId,
      entries: options.entries,
    })
  }
  // public
  if (!options.baseUrl) {
    throw new Error('createDanmakuClient: kind=public 需要 baseUrl')
  }
  return createPublicDanmakuClient({
    baseUrl: options.baseUrl,
    token: options.token,
    fetchImpl: options.fetchImpl,
  })
}
