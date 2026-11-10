/**
 * 集级下载协调 —— 把一组下载项入队,等待全部完成或第一个错误（C11 收编，desktop 版基座）。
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
 *
 * token/timeoutMs 透传消费面（desktop 基座原样保留）：music-download 传
 * token+timeoutMs=120_000（单曲几十 MB；主进程/Rust 下载超时均为「无数据进展最长等待」
 * 的空闲超时语义——Electron cache-downloader.js resetIdleTimer 与 Tauri cache_cmd.rs
 * select sleep 同款，两壳一致）、comic-cache/novel-cache 传 run 自定义执行体
 * （token 仅联动队列取消）。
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
  /** 允许显式传入 token （音乐等需要预知 token 关联主进程进度事件的场景）。 */
  token?: string
  /** 单文件超时（毫秒），透传给队列 job。不传时用默认。 */
  timeoutMs?: number
  /** 失败保留断点文件供重试/续下续传（透传给 job.keepPart）。视频段/静态资源开、
   *  音乐勿开（签名轮换流拼接会坏文件）。语义详 queue.ts::DownloadJob.keepPart。 */
  keepPart?: boolean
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
 * clearCancellation 由 download() 入口负责：若在此处清，cancel 在 downloadM3U8
 * 探测阶段（enqueue 之前）触发时，这里会把刚记下的取消标记清掉 → 暂停无效。
 *
 * @throws 第一个失败的 Error
 */
export async function enqueueEpisode(opts: EnqueueOptions): Promise<EnqueueResult> {
  const { episodeKey, items, onProgress } = opts

  if (items.length === 0) {
    return { cachedBytes: 0, done: 0, total: 0 }
  }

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
      const accepted = downloadQueue.enqueue({
        episodeKey,
        url: item.url,
        destPath: item.destPath,
        token: opts.token,
        timeoutMs: opts.timeoutMs,
        keepPart: opts.keepPart,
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
      // 探测窗口已被取消 → 队列拒收,整集按取消失败收场(否则 done 永远到不了
      // items.length,promise 挂起)(2026-09 审查 P1-1/P2-4 配套)
      if (!accepted) finishError(new Error('cancelled'))
    })
  })
}
