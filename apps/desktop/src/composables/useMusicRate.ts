import { computed } from 'vue'
import { useMusicPlayer } from './useMusicPlayer'

/** 播放倍速公共逻辑：FooterPlayer + MusicPlayer 共用 */
export const MUSIC_RATES = [1.0, 1.25, 1.5, 2.0, 0.75] as const

export function useMusicRate() {
  const player = useMusicPlayer()
  const rateLabel = computed(() =>
    String(player.engine.playbackRate.value).replace(/\.?0+$/, '') + 'x',
  )
  function cycleMusicRate() {
    let idx = MUSIC_RATES.indexOf(player.engine.playbackRate.value as typeof MUSIC_RATES[number])
    if (idx < 0) idx = 0
    player.engine.setRate(MUSIC_RATES[(idx + 1) % MUSIC_RATES.length])
  }
  return { MUSIC_RATES, rateLabel, cycleMusicRate }
}
