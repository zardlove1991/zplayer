// TV 遥控长按快进积分器（MarcoMovie 借鉴 Task A，转译自 Marco SeekGesture.java）。
// 核心洞察（Marco 注释原文）：「Absolute elapsed time avoids dependence on remote
// repeat rate or callback jitter」——不同遥控器 repeat 率差异被绝对时间积分彻底消除。
// 纯函数、无 DOM/时间依赖（performance.now 由控制器传入 elapsedMs），便于单测。

/** 按住超过该时长才进入加速快进 */
export const HOLD_DELAY_MS = 500
/** 短按（< HOLD_DELAY_MS 释放）固定步进（秒） */
export const TAP_STEP_SECONDS = 15
/** 转速曲线：起步速度（秒/秒） */
export const BASE_SPEED = 30
/** 转速曲线：加速度（秒/秒²） */
export const ACCEL = 30
/** 转速曲线：封顶速度（秒/秒） */
export const MAX_SPEED = 240
/** 达到封顶所需加速时长 = (240-30)/30 = 7s */
export const RAMP_SECONDS = (MAX_SPEED - BASE_SPEED) / ACCEL

export interface RemoteSeekState {
  /** 累计位移（秒，非负——方向由调用方乘 ±1） */
  delta: number
  /** 瞬时速度（秒/秒） */
  speed: 0 | 30 | 120 | 210 | 240 | number
}

/**
 * 给定按住总时长（自 keydown 起的绝对毫秒），返回累计位移与瞬时速度：
 *
 *   t = (elapsedMs - HOLD_DELAY_MS) / 1000（有效加速时长，秒）
 *   t < 0     → delta = 0,             speed = 0
 *   0 ≤ t < 7 → delta = 30t + 15t²,     speed = 30 + 30t
 *   t ≥ 7     → delta = 945 + 240(t-7), speed = 240
 *
 * （945 = 30·7 + 15·7²，即加速段结束时的累计位移）
 */
export function integrateRemoteSeek(elapsedMs: number): RemoteSeekState {
  const t = (elapsedMs - HOLD_DELAY_MS) / 1000
  if (t < 0) return { delta: 0, speed: 0 }
  if (t < RAMP_SECONDS) {
    return { delta: BASE_SPEED * t + (ACCEL / 2) * t * t, speed: BASE_SPEED + ACCEL * t }
  }
  const rampDistance = BASE_SPEED * RAMP_SECONDS + (ACCEL / 2) * RAMP_SECONDS * RAMP_SECONDS
  return { delta: rampDistance + MAX_SPEED * (t - RAMP_SECONDS), speed: MAX_SPEED }
}

export interface RemoteSeekResolve {
  /** 释放时的位移（秒，非负；短按 = TAP_STEP_SECONDS，长按 = 积分位移） */
  delta: number
  wasHold: boolean
}

/** 释放时的一次性换算：短按步进 or 积分位移（方向由调用方乘 ±1）。 */
export function resolveRemoteSeekDelta(elapsedMs: number): RemoteSeekResolve {
  if (elapsedMs < HOLD_DELAY_MS) return { delta: TAP_STEP_SECONDS, wasHold: false }
  return { delta: integrateRemoteSeek(elapsedMs).delta, wasHold: true }
}