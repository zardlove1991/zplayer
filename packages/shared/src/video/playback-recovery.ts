// HLS 播放错误恢复策略（批次 D，对标 LibreTV src/lib/playback-recovery.ts）。
//
// 解决的问题：遇致命错误就无条件 `hls.startLoad()` 会形成无限重试风暴（源站挂掉时
// 永不换源）；播放开始之后的致命错误则完全没有处理。本模块**只做决策，不碰 hls
// 实例**——调用方（desktop usePlaybackRecovery / TV Player）拿到 RecoveryDecision
// 后自行执行（含延时），策略可独立单测，UI 提示也归调用方。
//
// 动作三态（hls.js 官方推荐链 + LibreTV 实测教训）：
// - 网络错误：指数退避（800ms 起 ×2，上限 8s，最多 3 次）后 startLoad；
// - mediaError：第 1 次 recoverMediaError，第 2 次追加 swapAudioCodec，最多 2 次；
// - 硬失败（manifest 解析/编码不兼容/level 空）重试无意义，直接 switch-source；
//   manifestLoadError/TimeOut **不在硬失败表**——网络抖动值得退避。
//
// 计数语义：「连续失败次数」——收到 FRAG_LOADED（网络或本地缓存命中都会发）即视为
// 播放链路恢复，计数归零。动作后设 3s 静默窗，窗内的成功不清零（防重试成功瞬间的
// 噪声）——偶发抖动不会被误判为「源已死」，源站彻底挂掉时计数持续累积触发换源。
//
// zplayer 生命周期差异：换集/换源走「destroyPlayer → initPlayer 重建 loader」
// （与 LibreTV 保实例换源不同），recovery 实例跟 loader 同生命周期，每次 initPlayer
// 新建即可，无跨重建共享计数的需要。

/** hls.js 的 ErrorTypes 常量值，用字面量避免静态引入 hls.js。 */
export const HLS_ERROR_NETWORK = 'networkError'
export const HLS_ERROR_MEDIA = 'mediaError'

/**
 * 这些致命错误重试没有意义（格式/编码层面的硬失败），直接换源。
 * manifestLoadError / manifestLoadTimeOut **不在其中**——网络抖动值得退避重试。
 */
const HARD_FAIL_DETAILS = new Set([
  'manifestParsingError',
  'manifestIncompatibleCodecsError',
  'levelEmptyError',
])

export interface RecoveryPolicy {
  /** 连续网络错误的最大退避重试次数，超出后换源 */
  maxNetworkRetries: number
  /** mediaError 的最大恢复次数，超出后换源 */
  maxMediaRecoveries: number
  /** 退避基值（毫秒），按 2^(n-1) 指数递增 */
  baseDelayMs: number
  /** 退避上限（毫秒） */
  maxDelayMs: number
}

export const DEFAULT_RECOVERY_POLICY: RecoveryPolicy = {
  maxNetworkRetries: 3,
  maxMediaRecoveries: 2,
  baseDelayMs: 800,
  maxDelayMs: 8000,
}

export type RecoveryDecision
  = | { action: 'retry', delayMs: number, attempt: number, reason: string }
    | { action: 'recover-media', swapAudio: boolean, attempt: number, reason: string }
    | { action: 'switch-source', reason: string }
    | { action: 'ignore', reason: string }

/** 动作后 3s 内的 FRAG_LOADED 视为重试噪声，不用于清零计数。 */
const HEALTHY_QUIET_MS = 3000

export class PlaybackRecovery {
  private policy: RecoveryPolicy
  private networkRetries = 0
  private mediaRecoveries = 0
  private lastActionAt = 0
  private disposed = false
  private timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(policy: Partial<RecoveryPolicy> = {}) {
    this.policy = { ...DEFAULT_RECOVERY_POLICY, ...policy }
  }

  /** 播放链路恢复（FRAG_LOADED）：静默窗外的成功清零计数。 */
  markHealthy(): void {
    if (this.disposed) return
    if (this.lastActionAt && Date.now() - this.lastActionAt < HEALTHY_QUIET_MS) return
    this.networkRetries = 0
    this.mediaRecoveries = 0
  }

  /** 致命错误 → 恢复决策。 */
  onFatal(type: string, details: string): RecoveryDecision {
    if (this.disposed) return { action: 'ignore', reason: '已销毁' }
    this.lastActionAt = Date.now()

    if (HARD_FAIL_DETAILS.has(details)) {
      return { action: 'switch-source', reason: '播放列表格式无法解析，重试无意义' }
    }

    if (type === HLS_ERROR_MEDIA) {
      this.mediaRecoveries += 1
      if (this.mediaRecoveries > this.policy.maxMediaRecoveries) {
        return { action: 'switch-source', reason: '媒体解码错误多次恢复无效' }
      }
      return {
        action: 'recover-media',
        // 第 1 次仅 recoverMediaError；第 2 次追加 swapAudioCodec（hls.js 官方推荐链）
        swapAudio: this.mediaRecoveries >= 2,
        attempt: this.mediaRecoveries,
        reason: '媒体解码错误，尝试恢复',
      }
    }

    if (type === HLS_ERROR_NETWORK) {
      this.networkRetries += 1
      if (this.networkRetries > this.policy.maxNetworkRetries) {
        return { action: 'switch-source', reason: `网络错误已重试 ${this.policy.maxNetworkRetries} 次仍未恢复` }
      }
      return {
        action: 'retry',
        attempt: this.networkRetries,
        delayMs: Math.min(this.policy.baseDelayMs * 2 ** (this.networkRetries - 1), this.policy.maxDelayMs),
        reason: '网络错误，退避重试',
      }
    }

    return { action: 'switch-source', reason: `未知的致命错误类型：${type}` }
  }

  /** 决策为 retry 时由调用方调用：统一管理定时器，dispose 时全部取消。 */
  schedule(delayMs: number, task: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (!this.disposed) task()
    }, delayMs)
    this.timers.add(timer)
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
  }
}

/** HTTP 状态 → 人话（MarcoMovie 借鉴 S5，对齐其 PlaybackFailure.message 语义：
 * 401/403 = 防盗链/需授权，404/410 = 链接已死）。仅 networkError 类错误携带 response。 */
const HTTP_STATUS_MESSAGES: Record<number, string> = {
  401: '访问被拒，链接可能已失效或需要授权',
  403: '访问被拒，链接可能已失效或需要授权',
  404: '播放链接已失效',
  410: '播放链接已失效',
}

/** hls 错误 → 中文提示（用于 hint / toast）。httpStatus 来自 hls.js data.response.code
 * （仅 networkError 类携带，MarcoMovie 借鉴 S5），命中 401/403/404/410 给专用文案。 */
export function describeHlsError(type: string, details: string, httpStatus?: number): string {
  if (httpStatus && HTTP_STATUS_MESSAGES[httpStatus]) return HTTP_STATUS_MESSAGES[httpStatus]
  if (HARD_FAIL_DETAILS.has(details)) return '播放列表格式无法解析'
  switch (details) {
    case 'manifestLoadError':
    case 'manifestLoadTimeOut':
      return '播放列表加载失败'
    case 'manifestParsingError':
      return '播放列表解析失败'
    case 'fragLoadError':
    case 'fragLoadTimeOut':
      return '视频分片加载失败'
    case 'keyLoadError':
      return '解密密钥加载失败'
    case 'bufferStalledError':
      return '缓冲不足'
    default:
      return type === HLS_ERROR_MEDIA ? '媒体解码错误' : `播放错误（${details || type}）`
  }
}
