import type { CreateDanmakuClientOptions, DanmakuClient } from './types'
import { createLocalDanmakuClient } from './local-client'
import { createPublicDanmakuClient } from './public-client'
import { createEmbeddedDanmakuClient } from './embedded-client'

export * from './types'

/**
 * 工厂函数:根据 kind 选 local / public 实现
 *
 * 端内典型用法(desktop):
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
