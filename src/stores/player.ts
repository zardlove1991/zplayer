import { defineStore } from 'pinia'
import { ref } from 'vue'

export const usePlayerStore = defineStore('player', () => {
  const defaultPlaybackRate = ref(1.0)
  const autoPlayNext = ref(true)
  const skipHeadSeconds = ref(0)
  const skipEndSeconds = ref(0)

  return {
    defaultPlaybackRate,
    autoPlayNext,
    skipHeadSeconds,
    skipEndSeconds,
  }
}, {
  persist: true,
})
