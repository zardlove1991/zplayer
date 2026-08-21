export interface PlaybackSkipOptions {
  enabled: boolean
  resumeAt: number
  skipHeadSeconds: number
  skipEndSeconds: number
  duration: number
}

export interface PlaybackSkipPlan {
  startAt: number
  outroStartTime: number | null
}

function safeSeconds(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

function clampStart(value: number, duration: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (Number.isFinite(duration) && duration > 0) {
    return Math.min(value, Math.max(0, duration - 1))
  }
  return value
}

export function getPlaybackSkipPlan(options: PlaybackSkipOptions): PlaybackSkipPlan {
  const duration = Number.isFinite(options.duration) && options.duration > 0
    ? options.duration
    : Number.POSITIVE_INFINITY
  const resumeAt = clampStart(options.resumeAt, duration)
  const skipHead = safeSeconds(options.skipHeadSeconds)
  const skipEnd = safeSeconds(options.skipEndSeconds)

  if (!options.enabled) {
    return { startAt: resumeAt, outroStartTime: null }
  }

  let outroStartTime: number | null = null
  let startAt = resumeAt
  if (skipEnd > 0 && Number.isFinite(duration)) {
    const threshold = duration - skipEnd
    if (threshold > 0) {
      outroStartTime = threshold
      // 片头点已落在片尾区内时不应用片头，避免起播即进入片尾。
      if (skipHead > 0 && skipHead < threshold) startAt = Math.max(resumeAt, skipHead)
    }
  } else if (skipHead > 0 && skipHead < duration - 1) {
    startAt = Math.max(resumeAt, skipHead)
  }

  return { startAt, outroStartTime }
}
