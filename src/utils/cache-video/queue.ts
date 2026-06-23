/**
 * 通用下载队列 —— 跨 m3u8 分片与 HTML 资源共用。
 *
 * 特性：
 * - 全局 concurrency=2
 * - 按 episodeKey 整体取消
 * - 单文件超时 30s,失败指数退避重试 3 次（1s/2s/4s）
 * - 暂停/恢复
 * - 不持久化（重启后任务丢失；store 用 `partial` 兜底）
 */

// #ifdef APP-PLUS
declare const plus: any
declare const uni: any
// #endif

export interface DownloadJob {
  episodeKey: string
  url: string
  destPath: string             // plus.io 沙盒路径（不含 file://）
  onDone: (bytes: number) => void
  onError: (err: Error) => void
}

interface InternalJob extends DownloadJob {
  retries: number
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
  _abort?: () => void
}

const MAX_CONCURRENCY = 2
const TIMEOUT_MS = 30000
const RETRY_DELAYS = [1000, 2000, 4000]

function sleep(ms: number) {
  return new Promise<void>(r => setTimeout(r, ms))
}

async function downloadOnce(job: InternalJob): Promise<number> {
  // #ifdef APP-PLUS
  return new Promise<number>((resolve, reject) => {
    const task = uni.downloadFile({
      url: job.url,
      timeout: TIMEOUT_MS,
      success: (res: any) => {
        if (res.statusCode >= 200 && res.statusCode < 300 && res.tempFilePath) {
          // 移动到目标路径
          const fs = plus.io.resolveLocalFileSystemURL(res.tempFilePath, (entry: any) => {
            const parentPath = job.destPath.replace(/\/[^/]+$/, '')
            plus.io.resolveLocalFileSystemURL(parentPath, (parent: any) => {
              entry.moveTo(
                parent,
                job.destPath.split('/').pop(),
                (newEntry: any) => {
                  newEntry.getMetadata(
                    (meta: any) => resolve(meta.size || 0),
                    (err: any) => reject(new Error(`getMetadata failed: ${err.message || err}`)),
                  )
                },
                (err: any) => reject(new Error(`moveTo failed: ${err.message || err}`)),
              )
            }, (err: any) => reject(new Error(`resolve parent failed: ${err.message || err}`)))
          }, (err: any) => reject(new Error(`resolveLocalFileSystemURL failed: ${err.message || err}`)))
        }
        else {
          reject(new Error(`HTTP ${res.statusCode}`))
        }
      },
      fail: (err: any) => reject(new Error(err.errMsg || 'downloadFile failed')),
    })
    // 任务可能被外部取消
    if (task && typeof (task as any).abort === 'function') {
      job._abort = () => (task as any).abort()
    }
  })
  // #endif
  // 非 APP 端：不支持
  throw new Error('download not supported in this environment')
}

class DownloadQueueImpl {
  private jobs: InternalJob[] = []
  private active = 0
  private paused = false
  private cancelledKeys = new Set<string>()

  enqueue(job: DownloadJob): void {
    this.jobs.push({ ...job, retries: 0, status: 'pending' })
    this.tick()
  }

  cancel(episodeKey: string): void {
    this.cancelledKeys.add(episodeKey)
    for (const j of this.jobs) {
      if (j.episodeKey === episodeKey) {
        if (j.status === 'running' && j._abort) j._abort()
        j.status = 'cancelled'
      }
    }
    this.jobs = this.jobs.filter(j => j.episodeKey !== episodeKey)
  }

  pause(): void { this.paused = true }

  resume(): void {
    this.paused = false
    this.tick()
  }

  private async tick(): Promise<void> {
    if (this.paused) return
    while (this.active < MAX_CONCURRENCY) {
      const job = this.jobs.find(j => j.status === 'pending')
      if (!job) return
      job.status = 'running'
      this.active++
      this.runOne(job).finally(() => {
        this.active--
        this.tick()
      })
    }
  }

  private async runOne(job: InternalJob): Promise<void> {
    if (this.cancelledKeys.has(job.episodeKey) || job.status === 'cancelled') return
    try {
      const bytes = await downloadOnce(job)
      job.status = 'done'
      job.onDone(bytes)
    }
    catch (err) {
      if (this.cancelledKeys.has(job.episodeKey) || job.status === 'cancelled') return
      if (job.retries < RETRY_DELAYS.length) {
        await sleep(RETRY_DELAYS[job.retries])
        job.retries++
        job.status = 'pending'
        this.tick()
      }
      else {
        job.status = 'failed'
        job.onError(err as Error)
      }
    }
  }
}

export const downloadQueue = new DownloadQueueImpl()