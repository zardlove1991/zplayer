import { ref, onUnmounted } from 'vue'

export interface AudioEngineCallbacks {
  onPlay?: () => void
  onPause?: () => void
  onEnded?: () => void
  onError?: (e: Event | string) => void
  onTimeUpdate?: (time: number) => void
}

/**
 * 桌面端音频引擎：纯 <audio> 元素直驱，不接入 Web Audio API。
 *
 * 跨域 CDN（netease m801.music.126.net 等）不给 CORS 头，
 * createMediaElementSource 劫持输出后 AudioContext 拿不到数据 → 输出全零 → 没声音。
 * 参考 singer-memorial 项目：纯 <audio> + play/pause/seek，不用 Web Audio API，无 CORS 问题。
 */
export function useAudioEngine(callbacks: AudioEngineCallbacks = {}) {
  const audioElement = ref<HTMLAudioElement | null>(null)

  const isPlaying = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const volume = ref(1)
  const playbackRate = ref(1)
  const isLoading = ref(false)

  let progressInterval: ReturnType<typeof setInterval> | null = null

  const loadAudio = async (src: string) => {
    if (audioElement.value) {
      audioElement.value.pause()
      audioElement.value.removeAttribute('src')
      audioElement.value.load()
    }

    const audio = new Audio()
    audio.preload = 'metadata'
    audio.volume = volume.value
    audio.playbackRate = playbackRate.value
    audioElement.value = audio

    audio.addEventListener('loadedmetadata', () => {
      const dur = audio.duration
      // Infinity（未知长度的流式响应）不算数：保持 0，让上层用歌曲元数据时长兜底
      if (dur && !isNaN(dur) && isFinite(dur)) duration.value = dur
      isLoading.value = false
    })
    audio.addEventListener('durationchange', () => {
      const dur = audio.duration
      if (dur && !isNaN(dur) && dur !== Infinity) duration.value = dur
    })
    audio.addEventListener('ended', () => {
      isPlaying.value = false
      stopProgress()
      callbacks.onEnded?.()
    })
    audio.addEventListener('error', (e) => {
      console.error('AudioEngine: load error', e)
      isLoading.value = false
      callbacks.onError?.(e)
    })

    isLoading.value = true
    duration.value = 0
    currentTime.value = 0
    audio.src = src
  }

  const play = async () => {
    if (!audioElement.value) return false
    try {
      await audioElement.value.play()
      isPlaying.value = true
      startProgress()
      callbacks.onPlay?.()
      return true
    }
    catch (e: any) {
      if (!e.message?.includes('interrupted')) console.warn('AudioEngine: play error', e)
      return false
    }
  }

  const pause = () => {
    if (!audioElement.value) return
    audioElement.value.pause()
    isPlaying.value = false
    stopProgress()
    callbacks.onPause?.()
  }

  const stop = () => {
    if (!audioElement.value) return
    audioElement.value.pause()
    audioElement.value.currentTime = 0
    isPlaying.value = false
    stopProgress()
    currentTime.value = 0
  }

  const seek = (time: number) => {
    if (!audioElement.value || typeof time !== 'number' || isNaN(time) || time < 0) return
    const validTime = Math.min(time, duration.value || Infinity)
    audioElement.value.currentTime = validTime
    currentTime.value = validTime
  }

  const setVolume = (v: number) => {
    volume.value = Math.max(0, Math.min(1, v))
    if (audioElement.value) audioElement.value.volume = volume.value
  }

  const setRate = (r: number) => {
    const rate = Math.max(0.5, Math.min(4, r))
    playbackRate.value = rate
    if (audioElement.value) audioElement.value.playbackRate = rate
  }

  const cycleRate = () => {
    const rates = [0.5, 1.0, 1.25, 1.5, 2.0]
    const idx = rates.indexOf(playbackRate.value)
    setRate(rates[(idx + 1) % rates.length])
  }

  const startProgress = () => {
    stopProgress()
    progressInterval = setInterval(() => {
      if (audioElement.value && !audioElement.value.paused) {
        const time = audioElement.value.currentTime
        currentTime.value = time
        callbacks.onTimeUpdate?.(time)
      }
    }, 100)
  }

  const stopProgress = () => {
    if (progressInterval) { clearInterval(progressInterval); progressInterval = null }
  }

  const destroy = () => {
    stopProgress()
    if (audioElement.value) {
      try { audioElement.value.pause() } catch { /* mute */ }
      try { audioElement.value.src = '' } catch { /* mute */ }
      audioElement.value = null
    }
  }

  onUnmounted(() => destroy())

  return {
    audioElement,
    isPlaying, currentTime, duration, volume, playbackRate, isLoading,
    loadAudio, play, pause, stop, seek,
    setVolume, setRate, cycleRate,
    destroy,
  }
}
