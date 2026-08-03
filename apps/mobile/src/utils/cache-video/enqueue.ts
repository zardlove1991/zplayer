/**
 * 集级下载协调 —— 把一组下载项入队,等待全部完成或第一个错误。
 *
 * 职责:
 * - 入队 items 到 downloadQueue
 * - 跟踪 done 计数与累计字节数
 * - 第一个错误时取消整集所有 pending/running,reject 第一个错误
 * - 全部成功 resolve { cachedBytes, done, total }
 *
 * 不直接触碰 store;caller 通过 onProgress 实时更新 UI/store。
 *
 * 故意抽离 useVideoCache:race condition 修复逻辑只活在一处,
 * 未来加新类型(MP4 / 直播)只需复用本函数。
 */

import { downloadQueue } from './queue'

export interface EnqueueItem {
  url: string
  destPath: string
}

export interface EnqueueOptions {
  episodeKey: string
  items: EnqueueItem[]
  /** 每次 done 触发(全部 done 或失败时不再触发)。 */
  onProgress?: (done: number, total: number, cachedBytes: number) => void
}

export interface EnqueueResult {
  cachedBytes: number
  done: number
  total: number
}

/**
 * 入队一组下载项,等待全部完成或第一个错误。
 *
 * 失败时已 reject 的 Promise 不会再次变更状态 — 调用方无需担心
 * "后续 onDone 误触发 resolve"这种 race condition。
 *
 * @throws 第一个失败的 Error
 */
export async function enqueueEpisode(opts: EnqueueOptions): Promise<EnqueueResult> {
  const { episodeKey, items, onProgress } = opts

  if (items.length === 0) {
    return { cachedBytes: 0, done: 0, total: 0 }
  }

  // 关键: 用户取消后再次下载(续下场景),cancelledKeys 还残留着 episodeKey 会让
  // runOne 第一行静默过滤掉新 job + 'running' 状态吃 MAX_CONCURRENCY 槽位 → 下载不触发。
  downloadQueue.clearCancellation(episodeKey)
  console.log(`[cache-queue] enqueueEpisode ${episodeKey} 入队 ${items.length} 个 job`)

  return new Promise<EnqueueResult>((resolve, reject) => {
    let cachedBytes = 0
    let done = 0
    let firstError: Error | null = null
    let cancelled = false

    const finishError = (err: Error) => {
      if (cancelled || firstError) return
      firstError = err
      cancelled = true
      // 立即取消整集所有 pending/running job,避免后续 onDone 误判"全部完成"
      downloadQueue.cancel(episodeKey)
      console.warn(`[cache-queue] enqueueEpisode reject episodeKey=${episodeKey} err=${err.message}`)
      reject(err)
    }

    const finishDone = () => {
      // 在 cancel/出错前已触发过 resolve 时,这里就不再 resolve
      if (cancelled) return
      if (done === items.length) {
        console.log(`[cache-queue] enqueueEpisode resolve episodeKey=${episodeKey} done=${done}/${items.length}`)
        resolve({ cachedBytes, done, total: items.length })
      }
    }

    items.forEach((item) => {
      downloadQueue.enqueue({
        episodeKey,
        url: item.url,
        destPath: item.destPath,
        onDone: (bytes) => {
          if (cancelled) return
          cachedBytes += bytes
          done++
          onProgress?.(done, items.length, cachedBytes)
          finishDone()
        },
        onError: (err) => {
          // cancelled 期间到达的 onError 是 cancel 触发的二次回调,忽略
          finishError(err)
        },
      })
    })
  })
}