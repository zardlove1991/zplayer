import { ref, onUnmounted } from 'vue'

export interface AudioEngineCallbacks {
  onPlay?: () => void
  onPause?: () => void
  onEnded?: () => void
  onError?: (e: Event | string) => void
  onTimeUpdate?: (time: number) => void
}

export function useAudioEngine(callbacks: AudioEngineCallbacks = {}) {
  const audioElement = ref<HTMLAudioElement | null>(null)
  const audioContext = ref<AudioContext | null>(null)
  const sourceNode = ref<MediaElementAudioSourceNode | null>(null)
  const analyserNode = ref<AnalyserNode | null>(null)

  const isPlaying = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const volume = ref(1)
  const playbackRate = ref(1)
  const isLoading = ref(false)

  let progressInterval: ReturnType<typeof setInterval> | null = null

  const ensureContext = async () => {
    if (audioContext.value) {
      if (audioContext.value.state === 'suspended') await audioContext.value.resume()
      return
    }
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    if (ctx.state === 'suspended') await ctx.resume()
    audioContext.value = ctx
  }

  const loadAudio = async (src: string) => {
    await ensureContext()

    if (sourceNode.value) { try { sourceNode.value.disconnect() } catch { /* mute */ }; sourceNode.value = null }
    if (analyserNode.value) { try { analyserNode.value.disconnect() } catch { /* mute */ }; analyserNode.value = null }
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

    // 尝试接入 Web Audio API 做可视化分析。
    // Electron 中 CDN 不一定返回 CORS 头，createMediaElementSource 会抛异常；
    // 此时降级为直连 destination，不影响播放。
    try {
      const analyser = audioContext.value!.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.8
      analyser.connect(audioContext.value!.destination)
      sourceNode.value = audioContext.value!.createMediaElementSource(audio)
      sourceNode.value.connect(analyser)
      analyserNode.value = analyser
    }
    catch {
      sourceNode.value = null
      analyserNode.value = null
    }

    audio.addEventListener('loadedmetadata', () => {
      const dur = audio.duration
      if (dur && !isNaN(dur)) duration.value = dur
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
    if (!audioElement.value) return
    try {
      if (audioContext.value?.state === 'suspended') await audioContext.value.resume()
      await audioElement.value.play()
      isPlaying.value = true
      startProgress()
      callbacks.onPlay?.()
    }
    catch (e: any) {
      if (!e.message?.includes('interrupted')) console.warn('AudioEngine: play error', e)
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
    if (audioElement.value) { audioElement.value.pause(); audioElement.value.src = ''; audioElement.value = null }
    if (sourceNode.value) { try { sourceNode.value.disconnect() } catch { /* mute */ }; sourceNode.value = null }
    if (analyserNode.value) { try { analyserNode.value.disconnect() } catch { /* mute */ }; analyserNode.value = null }
    if (audioContext.value) { try { audioContext.value.close() } catch { /* mute */ }; audioContext.value = null }
  }

  onUnmounted(() => destroy())

  return {
    audioElement, analyserNode,
    isPlaying, currentTime, duration, volume, playbackRate, isLoading,
    loadAudio, play, pause, stop, seek,
    setVolume, setRate, cycleRate,
    destroy,
  }
}
