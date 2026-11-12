// TV 遥控长按快进控制器（MarcoMovie 借鉴 Task A，SPEC 1.2.2 + 精度补丁）。
// rAF 驱动：按住期间每帧 onPreview（HUD，不 seek）；keyup 一次性 end(commit) 才 seek。
// 绝对时间积分对 repeat 率不敏感（Marco SeekGesture 核心洞察）。
// 方向切换（active 时反向 fresh keydown）：旧段位移落袋 accumulated，新方向重新计时
// （加速度归零）——对齐 Marco PlaybackController.java:1614,1834-1838。
import { integrateRemoteSeek, resolveRemoteSeekDelta } from '@zplayer/app-core/utils/remote-seek'

export interface RemoteSeekControllerOpts {
  /** 长按期间每帧回调（HUD）。totalDelta = 有符号总位移（方向翻转后可回落）。 */
  onPreview(direction: 1 | -1, speed: number, totalDelta: number): void
  /** end(commit=true) 时一次性回调。totalDelta = 有符号总位移。 */
  onCommit(totalDelta: number): void
  /** 是否允许启动（duration 有限等由调用方判） */
  canStart(): boolean
}

export function useRemoteSeekController(opts: RemoteSeekControllerOpts) {
  let active = false
  let startTime = 0
  let direction: 1 | -1 = 1
  /** 已入账的历史方向位移（方向切换时旧段位移落袋） */
  let accumulated = 0
  let rafId = 0

  function currentTotalDelta(elapsedMs: number): number {
    const r = integrateRemoteSeek(elapsedMs)
    return accumulated + direction * r.delta
  }

  function loop() {
    if (!active) return
    const elapsed = performance.now() - startTime
    const { delta, speed } = integrateRemoteSeek(elapsed)
    opts.onPreview(direction, speed, accumulated + direction * delta)
    rafId = requestAnimationFrame(loop)
  }

  function start(dir: 1 | -1) {
    if (active) {
      // 方向切换：旧段位移落袋 → 新方向从当前 preview 点重新计时（加速度归零）
      accumulated = currentTotalDelta(performance.now() - startTime)
      direction = dir
      startTime = performance.now()
      return
    }
    if (!opts.canStart()) return
    active = true
    accumulated = 0
    direction = dir
    startTime = performance.now()
    rafId = requestAnimationFrame(loop)
  }

  /** keyup / blur / visibilitychange 兜底；commit=false 丢弃（destroy 用）。幂等。 */
  function end(commit = true) {
    if (!active) return
    active = false
    cancelAnimationFrame(rafId)
    const r = resolveRemoteSeekDelta(performance.now() - startTime)
    const total = accumulated + direction * r.delta
    accumulated = 0
    if (commit && r.delta > 0) opts.onCommit(total)
  }

  /** 页面卸载：丢弃不 commit。 */
  function destroy() {
    end(false)
  }

  return { start, end, destroy }
}
