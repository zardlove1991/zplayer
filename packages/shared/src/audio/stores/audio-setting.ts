/**
 * 音频设置 store —— 倍速、自动连播、跳过片头/片尾秒数。
 *
 * 字段语义与 music player 保持一致，方便用户从音乐跨到播客/有声书不用重新设。
 * persist: true。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useAudioSettingStore = defineStore('audio-setting', () => {
  const defaultPlaybackRate = ref(1)
  const skipHeadSeconds = ref(0)
  const skipEndSeconds = ref(0)
  const autoPlayNext = ref(true)

  function setDefaultPlaybackRate(v: number) {
    defaultPlaybackRate.value = Math.min(3, Math.max(0.5, Number(v.toFixed(2))))
  }

  function setSkipHead(v: number) {
    skipHeadSeconds.value = Math.max(0, Math.min(120, Math.round(v)))
  }

  function setSkipEnd(v: number) {
    skipEndSeconds.value = Math.max(0, Math.min(600, Math.round(v)))
  }

  function setAutoPlayNext(v: boolean) {
    autoPlayNext.value = v
  }

  return {
    defaultPlaybackRate,
    skipHeadSeconds,
    skipEndSeconds,
    autoPlayNext,
    setDefaultPlaybackRate,
    setSkipHead,
    setSkipEnd,
    setAutoPlayNext,
  }
}, {
  persist: true,
})
