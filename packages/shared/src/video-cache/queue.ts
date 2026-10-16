/**
 * 通用下载队列 —— 跨 m3u8 分片与 HTML 资源共用（C11 收编，desktop 版基座）。
 *
 * 与移动端同构：全局 concurrency=2、按 episodeKey 整体取消、单文件超时、
 * 失败指数退避重试 3 次（1s/2s/4s）、暂停/恢复。
 *
 * 平台差异：单文件下载走 fsIo.downloadBinary / 取消走 fsIo.cancelDownload
 * （desktop 主进程 IPC 流式写盘并支持按 token 取消；mobile adapter 吸收
 * uni.downloadFile + 祖父 getDirectory + moveTo 的 quirk-safe 模式）。
 *
 * 以 desktop 版为基座的行为修复随迁（mobile 原版没有，2026-09 审计有据）：
 * ① enqueue():boolean 拒收 —— 集在探测阶段已被取消时返回 false，
 *    调用方（enqueueEpisode）按取消失败收场，否则任务在用户取消后照常开跑；
 * ② cancel 的 pending-cancelled 就地剔除 —— pending job 永远不会进 runOne
 *    （其 finally 才会 cleanupFinished），不剔除则 jobs/pendingEpisodeKeys
 *    只增不减（2026-09 审计 3.4）；
 * ③ runOne catch 里 cancelledKeys 命中时必须落 status='cancelled' 让 finally
 *    清理 —— 否则 return 时 status 仍是 'running'，while 条件仍真 → 无延迟
 *    网络死循环 + 并发槽泄漏（2026-09 审查 P1-1）。
 *
 * clearCancellation 不在 enqueueEpisode 内部调用 —— 必须由 download() 入口负责：
 * cancel 可能在探测阶段（enqueue 之前）触发，enqueueEpisode 若再 clear
 * 会把刚记下的取消标记清掉，导致暂停无效。
 */

import { getVideoCachePlatform } from './platform'

export interface DownloadJob {
  episodeKey: string
  url: string
  destPath: string
  onDone: (bytes: number) => void
  onError: (err: Error) => void
  /** 单文件超时（毫秒）。不传时用队列默认 TIMEOUT_MS。 */
  timeoutMs?: number
  /** 自定义执行体（可选）。提供时优先于默认 downloadBinary。
   *  ctx.token 与队列取消 / 进度事件联动，自定义实现需用它。 */
  run?: (ctx: { token: string }) => Promise<number>
  /** 显式 token（可选）。不传时队列自动生成 dl-N。
   *  音乐等需要预知 token 关联主进程进度事件的场景可传入。 */
  token?: string
  /** 失败时保留断点文件供重试续传（desktop .part；mobile 忽略）。
   *  仅内容稳定的 VOD 资源开（视频段/静态页面资源）——重试同 URL 同内容，
   *  Range 拼接安全；签名轮换的转码流（音乐）勿开，不同解析批次字节可能不同。 */
  keepPart?: boolean
}

interface InternalJob extends DownloadJob {
  retries: number
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
  token: string
}

const MAX_CONCURRENCY = 2
const TIMEOUT_MS = 30000
const RETRY_DELAYS = [1000, 2000, 4000]

function sleep(ms: number) {
  return new Promise<void>(r => setTimeout(r, ms))
}

async function downloadOnce(job: InternalJob): Promise<number> {
  if (job.run) return job.run({ token: job.token })
  return getVideoCachePlatform().fsIo.downloadBinary(
    job.url,
    job.destPath,
    job.timeoutMs ?? TIMEOUT_MS,
    job.token,
    { keepPart: job.keepPart === true },
  )
}

class DownloadQueueImpl {
  private jobs: InternalJob[] = []
  private active = 0
  private paused = false
  private cancelledKeys = new Set<string>()
  private pendingEpisodeKeys: string[] = []
  private nextPickIndex = 0
  private tokenSeq = 0

  /**
   * 入队一个 job。
   * @returns 是否入队。集在探测阶段（元信息下载前）已被取消时返回 false ——
   * 调用方（enqueueEpisode）须按取消失败收场，否则任务会在用户取消后照常开跑。
   */
  enqueue(job: DownloadJob): boolean {
    if (this.cancelledKeys.has(job.episodeKey)) return false
    this.jobs.push({ ...job, retries: 0, status: 'pending', token: job.token || `dl-${++this.tokenSeq}` })
    if (!this.pendingEpisodeKeys.includes(job.episodeKey)) {
      this.pendingEpisodeKeys.push(job.episodeKey)
    }
    this.tick()
    return true
  }

  cancel(episodeKey: string): void {
    this.cancelledKeys.add(episodeKey)
    const pendingCancelled: InternalJob[] = []
    for (const j of this.jobs) {
      if (j.episodeKey !== episodeKey) continue
      if (j.status === 'running') {
        void getVideoCachePlatform().fsIo.cancelDownload(j.token).catch(() => {})
        j.status = 'cancelled'
      }
      else if (j.status === 'pending') {
        // pending-cancelled 永远不会进 runOne(其 finally 才会 cleanupFinished),
        // 就地剔除,否则 jobs/pendingEpisodeKeys 只增不减(2026-09 审计 3.4)
        pendingCancelled.push(j)
      }
      try { j.onError(new Error('cancelled')) }
      catch { /* onError 已被调过则忽略 */ }
    }
    if (pendingCancelled.length) {
      const drop = new Set(pendingCancelled)
      this.jobs = this.jobs.filter(j => !drop.has(j))
      this.pendingEpisodeKeys = this.pendingEpisodeKeys.filter(
        key => key === episodeKey ? this.jobs.some(j => j.episodeKey === key) : true,
      )
    }
    // running 的 job 由 runOne 自己的 finally 收敛;取消后腾出的并发槽立即补位
    this.tick()
  }

  clearCancellation(episodeKey: string): void {
    this.cancelledKeys.delete(episodeKey)
  }

  resume(): void {
    this.paused = false
    this.tick()
  }

  pause(): void {
    this.paused = true
  }

  private tick(): void {
    if (this.paused) return
    while (this.active < MAX_CONCURRENCY) {
      const job = this.pickNext()
      if (!job) break
      this.active++
      job.status = 'running'
      void this.runOne(job)
    }
  }

  private pickNext(): InternalJob | null {
    if (this.pendingEpisodeKeys.length === 0) return null
    for (let i = 0; i < this.pendingEpisodeKeys.length; i++) {
      const key = this.pendingEpisodeKeys[this.nextPickIndex % this.pendingEpisodeKeys.length]
      this.nextPickIndex++
      const job = this.jobs.find(j => j.status === 'pending' && j.episodeKey === key)
      if (job) return job
    }
    return null
  }

  private async runOne(job: InternalJob): Promise<void> {
    while (job.status === 'running') {
      try {
        const bytes = await downloadOnce(job)
        if (job.status !== 'running') return
        job.status = 'done'
        job.onDone(bytes)
        return
      }
      catch (e) {
        if (job.status !== 'running') return
        if (this.cancelledKeys.has(job.episodeKey)) {
          // 必须落到 cancelled 让 finally 清理 —— return 时 status 仍是 'running',
          // while 条件仍真 → 无延迟网络死循环 + 并发槽泄漏(2026-09 审查 P1-1)
          job.status = 'cancelled'
          return
        }
        if (job.retries < RETRY_DELAYS.length) {
          const delay = RETRY_DELAYS[job.retries]
          job.retries++
          await sleep(delay)
          continue
        }
        job.status = 'failed'
        job.onError(e instanceof Error ? e : new Error(String(e)))
        return
      }
      finally {
        if ((job.status as InternalJob['status']) === 'done'
          || (job.status as InternalJob['status']) === 'failed'
          || (job.status as InternalJob['status']) === 'cancelled') {
          this.active--
          this.cleanupFinished(job)
        }
      }
    }
  }

  private cleanupFinished(job: InternalJob): void {
    this.jobs = this.jobs.filter(j => j !== job)
    this.pendingEpisodeKeys = this.pendingEpisodeKeys.filter(key =>
      this.jobs.some(j => j.episodeKey === key),
    )
    this.tick()
  }
}

/** 全局单例队列（跨集共享并发槽位）。 */
export const downloadQueue = new DownloadQueueImpl()
