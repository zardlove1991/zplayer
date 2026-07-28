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
          plus.io.resolveLocalFileSystemURL(res.tempFilePath, (entry: any) => {
            const parentPath = job.destPath.replace(/\/[^/]+$/, '')
            const parentName = parentPath.split('/').pop() || ''
            const grandPath = parentPath.replace(/\/[^/]+$/, '')
            const destName = job.destPath.split('/').pop() || ''
            // 不直接 resolveLocalFileSystemURL(parentPath) —— 某些 5+ runtime 对不存在的
            // 路径会返回最近的存在父目录的 entry(见 fs.ts::ensureDir 注释)。如果 segments/
            // 子目录没建好,这里会拿到 EP 目录 entry,moveTo 就把文件移到 EP 目录层级(跟
            // manifest.m3u8 同级),manifest 引用 `segments/00000.ts` 找不到 → 缓存播不了。
            // 改成: 先 resolve 祖父目录(EP 目录,必然存在),再 getDirectory(create:true)
            // 拿 segments/ 的 entry —— 不存在就建,存在就拿,语义明确,绕开 quirk。
            plus.io.resolveLocalFileSystemURL(
              grandPath,
              (grand: any) => {
                grand.getDirectory(
                  parentName,
                  { create: true, exclusive: false },
                  (parent: any) => {
                    console.log(`[cache-queue] moveTo parent.fullPath=${parent?.fullPath} dest=${destName}`)
                    entry.moveTo(
                      parent,
                      destName,
                      (newEntry: any) => {
                        newEntry.getMetadata(
                          (meta: any) => resolve(meta.size || 0),
                          (err: any) => reject(new Error(`getMetadata failed: ${err.message || err}`)),
                        )
                      },
                      (err: any) => reject(new Error(`moveTo failed: ${err.message || err}`)),
                    )
                  },
                  (err: any) => reject(new Error(`getDirectory ${parentName} failed: ${err.message || err}`)),
                )
              },
              (err: any) => reject(new Error(`resolve grand ${grandPath} failed: ${err.message || err}`)),
            )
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
      job._abort = () => {
        try { (task as any).abort() } catch { /* ignore */ }
        // 兜底 reject:某些 5+ runtime 下 task.abort() 不触发 fail callback,
        // runOne 会永远 await → active 卡在 MAX_CONCURRENCY,新 enqueue 的 job 永远 pending。
        // 主动 reject 让 runOne 立即响应(cancelledKeys 已在 cancel 里 add,runOne catch 直接 return)。
        // 重复 reject 不会出错(Promise 只能 settle 一次)。
        reject(new Error('cancelled by abort'))
      }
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
  /**
   * 按入队顺序记录在飞的 episodeKey (保插入顺序,不去重)。tick() 跨集轮转 pick pending,
   * 避免集 N 一次入队 1000 段时把 MAX_CONCURRENCY(=2) 槽位全吃掉、后续集 0 段轮到的
   * 集间饿死。修这条之前批量 2 集仅先入队那集会下,后入队的集永远 pending (2026-07-28
   * 「只能下载一集」根因)。单集场景 keys.length=1,== FIFO,行为不变。
   */
  private pendingEpisodeKeys: string[] = []
  /** tick 轮转游标。pickNextJob 命中后推进到下一个 episodeKey,保证下次从下一个集拿。 */
  private nextPickIndex = 0

  enqueue(job: DownloadJob): void {
    this.jobs.push({ ...job, retries: 0, status: 'pending' })
    if (!this.pendingEpisodeKeys.includes(job.episodeKey)) {
      this.pendingEpisodeKeys.push(job.episodeKey)
    }
    this.tick()
  }

  cancel(episodeKey: string): void {
    this.cancelledKeys.add(episodeKey)
    const matchCount = this.jobs.filter(j => j.episodeKey === episodeKey).length
    console.log(`[cache-queue] cancel episodeKey=${episodeKey} jobs=${matchCount}`)
    for (const j of this.jobs) {
      if (j.episodeKey === episodeKey) {
        const wasRunning = j.status === 'running'
        if (wasRunning && j._abort) j._abort()
        j.status = 'cancelled'
        // 所有 jobs(running + pending)都调 onError,让等待的 enqueueEpisode Promise settle。
        // runOne catch 因 cancelledKeys.has 早返回不调 onError;且 batch 多集 + MAX_CONCURRENCY(=2)
        // < 集数时,该集 jobs 可能全 pending(没轮到 run),只对 wasRunning 调会漏掉这些集 →
        // enqueueEpisode 永不 settle → worker 卡死 → batchStates 泄漏 → isBatchRunning 永远 true。
        // enqueueEpisode.finishError 有 idempotent 守卫(if cancelled||firstError return),多次 onError 只 settle 一次。
        console.log(`[cache-queue] cancel 调 onError epKey=${j.episodeKey} wasRunning=${wasRunning}`)
        try { j.onError(new Error('cancelled')) }
        catch { /* onError 已被调过则忽略 */ }
      }
    }
    this.jobs = this.jobs.filter(j => j.episodeKey !== episodeKey)
    this.pendingEpisodeKeys = this.pendingEpisodeKeys.filter(k => k !== episodeKey)
    // 防止 nextPickIndex 越界:被取消的集若是游标指向的那一个,游标原地推进一步。
    if (this.pendingEpisodeKeys.length > 0) {
      this.nextPickIndex = this.nextPickIndex % this.pendingEpisodeKeys.length
    } else {
      this.nextPickIndex = 0
    }
  }

  /**
   * 清除某 episodeKey 的取消标记 —— 用户点"取消"后再次点"缓存",新 enqueue 的 job 不能
   * 因为 cancelledKeys 还残留就被 runOne 第一行 `if (cancelledKeys.has(...)) return`
   * 静默过滤掉(同时 'running' 状态吃 MAX_CONCURRENCY 槽位 → 后续真活儿的 job 永远等不到)。
   *
   * 修这条之前用户报"续下有日志但下载不触发",根因就是 cancelledKeys 泄漏。
   */
  clearCancellation(episodeKey: string): void {
    this.cancelledKeys.delete(episodeKey)
  }

  pause(): void { this.paused = true }

  resume(): void {
    this.paused = false
    this.tick()
  }

  /**
   * 跨集轮转挑下一个 pending job。
   *
   * 逻辑:从上次的 nextPickIndex 起,顺时针扫 pendingEpisodeKeys 里**未被取消**的集,
   * 第一个还有 pending job 的集 wins,nextPickIndex 推进到下一集。
   * 这样 MAX_CONCURRENCY=2 跑 2 集批量时,2 路并发自然分给 2 集各 1 段,
   * 集 0 完成一段就让集 0 立刻拿到下一段,而不是饿死集 1。
   * 单集场景 keys.length=1,只挑自己,等价 FIFO。
   */
  private pickNextJob(): InternalJob | undefined {
    const keys = this.pendingEpisodeKeys.filter(k => !this.cancelledKeys.has(k))
    if (keys.length === 0) return undefined
    for (let i = 0; i < keys.length; i++) {
      const idx = (this.nextPickIndex + i) % keys.length
      const key = keys[idx]
      const job = this.jobs.find(j => j.episodeKey === key && j.status === 'pending')
      if (job) {
        // 命中后,游标推到下一个集。下次 tick 从 key+1 开始挑,实现 round-robin。
        this.nextPickIndex = (idx + 1) % keys.length
        return job
      }
    }
    return undefined
  }

  private async tick(): Promise<void> {
    if (this.paused) return
    while (this.active < MAX_CONCURRENCY) {
      const job = this.pickNextJob()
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
    if (this.cancelledKeys.has(job.episodeKey)) {
      console.warn(`[cache-queue] runOne 跳过已取消 job: ${job.episodeKey} (cancelledKeys 泄漏?clearCancellation 没调?)`)
      return
    }
    try {
      const bytes = await downloadOnce(job)
      job.status = 'done'
      job.onDone(bytes)
    }
    catch (err) {
      if (this.cancelledKeys.has(job.episodeKey)) return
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