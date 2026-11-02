/**
 * 音量均衡增益计算。数据来源：网易 eapi song/enhance/player/url/v1 的
 * gain(dB)/peak(0~1)（ReplayGain 风格）；算法对齐 mygo-cloudmusic
 * player.go normGain / applyGain。
 */

/** 均衡 preamp（dB）：网易归一基准偏安静，整体抬升听感（mygo normPreamp=4） */
export const NORMALIZE_PREAMP_DB = 4

/** 感知音量曲线：用户音量按平方施加（等响度近似） */
export function perceivedVolume(v: number): number {
  const c = Math.min(1, Math.max(0, v))
  return c * c
}

/**
 * 合成最终音量（0~1）：userVolume² × 均衡增益。
 * gain/peak 缺省、或 gain=0 且 peak 无效（≤0/缺省）时视为无数据，回退感知音量。
 * 均衡增益 = min(10^((gain+preamp)/20), 1/peak)，peak>0 时启用防削波上限。
 */
export function normalizedVolume(userVolume: number, gain?: number, peak?: number): number {
  const base = perceivedVolume(userVolume)
  const known = typeof gain === 'number' && Number.isFinite(gain)
    && !(gain === 0 && !(typeof peak === 'number' && peak > 0))
  if (!known)
    return base
  let k = Math.pow(10, (gain + NORMALIZE_PREAMP_DB) / 20)
  if (typeof peak === 'number' && peak > 0)
    k = Math.min(k, 1 / peak)
  return Math.min(1, base * k)
}
