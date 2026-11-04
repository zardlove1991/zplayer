import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface VideoMiniSession {
  filmId: string
  filmName: string
  filmPic: string
  playFlag: string
  siteId: string
  episodeIndex: number
  episodeName: string
  playUrls: string[]
  /** 已解析的播放地址（已过 proxyResourceUrl 处理） */
  src: string
  videoType: 'hls' | 'video'
  currentTime: number
  duration: number
}

/**
 * 视频小窗播放会话（瞬态，不持久化）。
 *
 * 大播放器页（/player）卸载时把当前播放状态交接给这个 store，
 * 全局 MiniVideoPlayer（挂在 App.vue，独立于路由）读取后继续播放，实现切页不中断；
 * 点小窗回大播放器时再交还（重新解析 + seek 续播）。
 *
 * music 的 FooterPlayer 靠全局 audio engine 天然跨页；视频的 DPlayer/Hls 是
 * 页面内 DOM 元素，路由切换即销毁，必须通过这个会话桥接。
 */
export const useVideoMiniPlayerStore = defineStore('video-mini-player', () => {
  const active = ref(false)
  const session = ref<VideoMiniSession | null>(null)

  function start(s: VideoMiniSession) {
    session.value = { ...s }
    active.value = true
  }

  function updateProgress(time: number, duration: number) {
    if (!session.value) return
    session.value.currentTime = time
    session.value.duration = duration
  }

  function stop() {
    active.value = false
    session.value = null
  }

  return {
    active,
    session,
    start,
    updateProgress,
    stop,
  }
})
