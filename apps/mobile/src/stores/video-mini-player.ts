import { defineStore } from 'pinia'
import { ref } from 'vue'

export type VideoMiniSource = 'cache' | 'online'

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
  videoType: 'hls' | 'flv' | 'video' | 'auto'
  source: VideoMiniSource
  currentTime: number
  duration: number
}

/**
 * 视频小窗播放会话（瞬态，不持久化）。
 *
 * 大播放器页（pages-sub/player）在卸载时把当前播放状态交接给这个 store，
 * 全局 VideoMiniPlayerHost（独立于页面路由挂载）读取后继续播放，实现跨页面不中断；
 * 点小窗回大播放器时再交还（重新解析 + seek 续播）。
 *
 * music 的 MiniPlayer 靠全局 InnerAudioContext 天然跨页；视频的 yb-video 是
 * DOM 绑定的 iframe/renderjs，必须通过这个会话桥接。
 */
export const useVideoMiniPlayerStore = defineStore('video-mini-player', () => {
  const active = ref(false)
  const session = ref<VideoMiniSession | null>(null)
  /** 当前路由，由各 layout 内的宿主实例 onShow 上报，用于小窗在播放器页隐藏 */
  const currentRoute = ref('')

  function setRoute(route: string) {
    currentRoute.value = route
  }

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
    currentRoute,
    setRoute,
    start,
    updateProgress,
    stop,
  }
})