// usePlaybackRecovery —— 播放错误自动恢复链的页面编排（批次 D，desktop/TV 共用）。
//
// 决策在 shared/video/playback-recovery.ts（PlaybackRecovery 决策器，纯逻辑），
// 本 composable 负责「执行」：
// - retry        → actions.startLoad(0)（延时由决策器 schedule 统一管理，dispose 一并取消）；
// - recover-media→ actions.recoverMedia(swapAudio)；
// - switch-source→ 播放已开始才**自动换源一次**（deps.autoSwitchSource，走页面完整切换链）；
//                  起播阶段失败走终态遮罩；自动换源只用一次（防风暴），再失败回终态遮罩；
//                  在途期间旧 loader 的追加错误一律忽略（第一次切换可能马上成功）。
//
// 提示两级（LibreTV 同款）：过程性 hint（退避第 N 次/正在换源，2.5s 自消形态由注入方定）
// vs 终态 setTerminalError（现有错误遮罩语义）。恢复期间不设遮罩——视频区保持可见。
//
// 「黑屏有声」守卫：mediaHealthy 只认 FRAG_BUFFERED（分片真正进 MSE buffer，视频轨可
// 渲染）；playing 事件不代表恢复（音频轨活着视频轨可能挂了）。isMediaHealthy() 暴露给
// 端上做「清错误态」类操作的守卫信号。
//
// 生命周期：zplayer 换集/换源重建 loader（destroyPlayer → initPlayer），bindSession()
// 每次 initPlayer 成功后调用（旧 recovery dispose、计数归零）；页面卸载 dispose()。
import { PlaybackRecovery as RecoveryEngine } from '@zplayer/shared/video'
import type { HlsErrorDetail, HlsRecoveryActions } from '../utils/createDPlayerLoader'

export interface PlaybackRecoveryDeps {
  /** 过程性提示（退避中/换源中…），注入方决定形态（desktop 用 DPlayer notice） */
  hint: (msg: string) => void
  /** 终态错误（现有 error 遮罩语义，需用户手动处理） */
  setTerminalError: (msg: string) => void
  /**
   * 自动换源（**只自动一次**）：页面提供完整切换链（含集数对齐/进度保留）。
   * 返回是否成功切换（TV 的「换源」形态是切线路，直接复用页面的失败切线链即可）。
   */
  autoSwitchSource: (reason: string) => Promise<boolean>
  /** 自动换源阻断态（观影室跟随房主 / DLNA 投屏中——投屏换的是本地播放器，电视不跟随） */
  isAutoSwitchBlocked: () => boolean
  /** 阻断原因文案（「观影室跟随房主中」「投屏播放中」） */
  blockReason: () => string
}

export function usePlaybackRecovery(deps: PlaybackRecoveryDeps) {
  let recovery: RecoveryEngine | null = null
  let mediaHealthy = true
  let playbackStarted = false
  let autoSwitchUsed = false
  /** 自动换源在途：结算前旧 loader 的追加错误结果未知（第一次切换可能马上成功），一律忽略。 */
  let autoSwitchPending = false

  /** 每次 initPlayer 成功后调用：旧会话的退避定时器作废、计数归零。 */
  function bindSession(): void {
    recovery?.dispose()
    recovery = new RecoveryEngine()
    mediaHealthy = true
    playbackStarted = false
    autoSwitchUsed = false
    autoSwitchPending = false
  }

  /** 页面卸载 / destroyPlayer：取消在途退避定时器。 */
  function dispose(): void {
    recovery?.dispose()
    recovery = null
  }

  /** loader opts.onHlsError 注入。 */
  function onHlsError(detail: HlsErrorDetail, actions: HlsRecoveryActions): void {
    if (!recovery) return
    const decision = recovery.onFatal(detail.type, detail.details)
    switch (decision.action) {
      case 'ignore':
        break
      case 'retry':
        deps.hint(`${detail.message}，${decision.reason}（第 ${decision.attempt} 次）…`)
        recovery.schedule(decision.delayMs, () => actions.startLoad(0))
        break
      case 'recover-media':
        // 视频轨嫌疑中（「黑屏有声」基准）：恢复动作完成、分片真正进 MSE buffer 前报不健康
        mediaHealthy = false
        deps.hint(`${detail.message}，${decision.reason}（第 ${decision.attempt} 次）…`)
        actions.recoverMedia(decision.swapAudio)
        break
      case 'switch-source': {
        const message = `${detail.message}：${decision.reason}`
        // 起播阶段失败：没有可保留的画面，直接终态遮罩
        if (!playbackStarted) {
          deps.setTerminalError(`视频加载失败，${message}，请尝试其他视频源`)
          return
        }
        // 阻断态（观影室跟随 / DLNA 投屏）：提示原因后回终态，让用户手动处理
        if (deps.isAutoSwitchBlocked()) {
          const reason = deps.blockReason()
          deps.hint(`${reason}，已暂停自动换源`)
          deps.setTerminalError(`${message}（${reason}，请手动处理）`)
          return
        }
        // 换源在途：追加错误结果未知（第一次切换可能马上成功），忽略而非误判终态
        if (autoSwitchPending) return
        // 自动换源只一次：换过仍失败说明候选源同病，回终态遮罩防风暴
        if (autoSwitchUsed) {
          deps.setTerminalError(`自动换源后仍失败，${message}，请手动换源`)
          return
        }
        autoSwitchPending = true
        deps.hint(`${message}，正在自动换源…`)
        void (async () => {
          try {
            const ok = await deps.autoSwitchSource(decision.reason)
            autoSwitchPending = false
            // 切走才算「用过」；在途期间旧 loader 的错误已被上面的 pending 忽略
            if (ok) {
              autoSwitchUsed = true
              return
            }
            deps.setTerminalError(`自动换源失败，${message}，请手动换源`)
          }
          catch {
            // 注入实现抛异常不能静默：复位在途态并回终态，用户得知道要手动处理
            autoSwitchPending = false
            deps.setTerminalError(`自动换源失败，${message}，请手动换源`)
          }
        })()
        break
      }
    }
  }

  /** loader opts.onHealthy 注入：frag-loaded 清计数；frag-buffered 置 mediaHealthy。 */
  function onHealthy(kind: 'frag-loaded' | 'frag-buffered'): void {
    recovery?.markHealthy()
    if (kind === 'frag-buffered') {
      mediaHealthy = true
      playbackStarted = true
    }
  }

  /** loader opts.onPlay 注入（video.onplay）：播放已开始的判定信号（切遮罩/自动换源分界）。 */
  function onPlay(): void {
    playbackStarted = true
  }

  /** 「黑屏有声」守卫信号：仅 FRAG_BUFFERED 置位；playing 不算数。 */
  function isMediaHealthy(): boolean {
    return mediaHealthy
  }

  return { bindSession, dispose, onHlsError, onHealthy, onPlay, isMediaHealthy }
}

export type PlaybackRecovery = ReturnType<typeof usePlaybackRecovery>
