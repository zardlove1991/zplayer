import { defineStore } from 'pinia'
import { ref } from 'vue'

export const usePlayerStore = defineStore('player', () => {
  const defaultPlaybackRate = ref(1.0)
  const autoPlayNext = ref(true)
  const autoSkipIntroOutro = ref(false)
  const skipHeadSeconds = ref(0)
  const skipEndSeconds = ref(0)
  const danmakuEnabled = ref(false)
  const danmakuApi = ref('')
  const danmakuUserId = ref('')

  return {
    defaultPlaybackRate,
    autoPlayNext,
    autoSkipIntroOutro,
    skipHeadSeconds,
    skipEndSeconds,
    danmakuEnabled,
    danmakuApi,
    danmakuUserId,
  }
}, {
  persist: true,
})
