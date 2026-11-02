import { normalizedVolume } from './gain'

/**
 * 三因子音量合成器：最终音量 = user² ×（可选均衡增益）× fade 电平。
 * 各端引擎接线（T5/T6）只提供 apply 回调（写 audio.volume / engine.setVolume），
 * 因子变化/渐变由本控制器统一驱动——对齐 mygo fader 的「音量与增益相乘 +
 * 渐变电平」结构，但 tick 用 setInterval(16ms)（uni APP 逻辑层无 rAF）。
 */
export interface VolumeController {
  /** 用户音量 0~1（感知平方在内部施加） */
  setUser(v: number): void
  /** 当前曲目均衡数据（netease gain/peak）；切歌/换源时重设 */
  setTrackGain(gain?: number, peak?: number): void
  /** 音量均衡开关（默认关，保守起见不改变现有响度习惯） */
  setNormalize(on: boolean): void
  /** fade 电平渐变（0=静音 1=全开）；durationMs=0 立即生效 */
  fadeTo(level: number, durationMs: number, done?: () => void): void
  /** 中止渐变，停在当前电平 */
  cancelFade(): void
  /** 当前合成值（0~1，测试/诊断用） */
  currentVolume(): number
  /** 重放当前合成值（引擎重建后恢复音量） */
  applyNow(): void
  dispose(): void
}

export function createVolumeController(apply: (v: number) => void): VolumeController {
  let user = 1
  let gain: number | undefined
  let peak: number | undefined
  let normalize = false
  let fadeLevel = 1
  let timer: ReturnType<typeof setInterval> | null = null
  let timeout: ReturnType<typeof setTimeout> | null = null
  let gen = 0

  function combined(): number {
    const base = normalize
      ? normalizedVolume(user, gain, peak)
      : user * user
    return Math.min(1, base * fadeLevel)
  }
  function emit() {
    apply(combined())
  }

  return {
    setUser(v) {
      user = Math.min(1, Math.max(0, v))
      emit()
    },
    setTrackGain(g, p) {
      gain = g
      peak = p
      emit()
    },
    setNormalize(on) {
      normalize = on
      emit()
    },
    fadeTo(level, durationMs, done) {
      gen++
      const myGen = gen
      const target = Math.min(1, Math.max(0, level))
      const from = fadeLevel
      if (durationMs <= 0 || Math.abs(target - from) < 0.001) {
        fadeLevel = target
        emit()
        done?.()
        return
      }
      if (timer)
        clearInterval(timer)
      const start = Date.now()
      timer = setInterval(() => {
        if (myGen !== gen) {
          if (timer) {
            clearInterval(timer)
            timer = null
          }
          return
        }
        const t = Math.min(1, (Date.now() - start) / durationMs)
        // cos ease-in-out（对齐 mygo fader.level）
        fadeLevel = from + (target - from) * (0.5 - 0.5 * Math.cos(Math.PI * t))
        emit()
      }, 16)
      // 完成钩子走独立 setTimeout：interval 16ms 粒度落不准 durationMs 边界
      //（180ms fade 最后一个 tick 在 176ms、t<1，内联完成判定永不触发）
      timeout = setTimeout(() => {
        if (myGen !== gen)
          return
        if (timer) {
          clearInterval(timer)
          timer = null
        }
        fadeLevel = target
        emit()
        done?.()
      }, durationMs)
    },
    cancelFade() {
      gen++
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
    },
    currentVolume() {
      return combined()
    },
    applyNow() {
      emit()
    },
    dispose() {
      gen++
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
    },
  }
}
