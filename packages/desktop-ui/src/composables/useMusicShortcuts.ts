import { onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import type { useMusicPlayer } from './useMusicPlayer'
import { useVideoMiniPlayerStore } from '@/stores/video-mini-player'

type PlayerInstance = ReturnType<typeof useMusicPlayer>

/**
 * 全局键盘快捷键。
 * - Space / p：播放/暂停
 * - Ctrl/Cmd + ←：上一首
 * - Ctrl/Cmd + →：下一首
 * - Ctrl/Cmd + ↑：音量 +5%
 * - Ctrl/Cmd + ↓：音量 -5%
 * - Ctrl/Cmd + L：展开/收起全屏播放器（由 App.vue 处理，这里 dispatch 自定义事件）
 * - Ctrl/Cmd + M：静音切换
 *
 * 让出控制权（不触发音乐快捷键）的场景：
 * 1. 输入框 / 富文本聚焦（input / textarea / select / contenteditable）
 * 2. 视频播放路由（Player / LivePlayer）：所有快捷键一律让出
 * 3. 视频小窗激活（videoMiniPlayerStore.active = true）：
 *    小窗挂在 App.vue 根级，任何路由都可能出现，要视为"观看场景"
 * 4. 焦点在原生媒体元素 / 视频播放器容器内（兜底：页面内嵌媒体等）
 *
 * 设计哲学：视频 / 直播 / 小窗 = "观看"场景，音乐 = "后台陪伴"。
 * 在观看场景里键盘就是为视频服务的 —— 路由 / 小窗激活状态都优先于焦点判断。
 */
const VIDEO_PRIORITY_ROUTES = new Set(['Player', 'LivePlayer'])

export function useMusicShortcuts(getPlayer: () => PlayerInstance) {
  const route = useRoute()
  const videoMiniStore = useVideoMiniPlayerStore()

  function onKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null
    const tag = target?.tagName?.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return

    // 视频播放路由：所有音乐快捷键一律让出给视频
    if (VIDEO_PRIORITY_ROUTES.has(route.name as string)) return

    // 视频小窗激活：所有音乐快捷键一律让出（小窗可能挂在任何路由上）
    if (videoMiniStore.active) return

    // 兜底：焦点在原生媒体元素 / 视频播放器容器内
    // （页面内嵌媒体等"非视频路由也有视频"的场景）
    if (target?.closest('video, audio, iframe, .dplayer, .dplayer-host, .yb-player')) return

    const player = getPlayer()
    const musicStore = player.musicStore
    const engine = player.engine
    const mod = e.ctrlKey || e.metaKey

 // Space / p → 播放暂停
 if (e.code === 'Space' || e.key === 'p' || e.key === 'P') {
 e.preventDefault()
 player.togglePlay()
 return
 }

 // Ctrl/Cmd + ← → 上一首
 if (mod && e.key === 'ArrowLeft') {
 e.preventDefault()
 player.prev()
 return
 }

 // Ctrl/Cmd + → → 下一首
 if (mod && e.key === 'ArrowRight') {
 e.preventDefault()
 player.next()
 return
 }

 // Ctrl/Cmd + ↑ → 音量 +5%（user 因子：写 store，控制器合成下发）
 if (mod && e.key === 'ArrowUp') {
 e.preventDefault()
 player.nudgeVolume(0.05)
 return
 }

 // Ctrl/Cmd + ↓ → 音量 -5%
 if (mod && e.key === 'ArrowDown') {
 e.preventDefault()
 player.nudgeVolume(-0.05)
 return
 }

 // Ctrl/Cmd + L → 展开播放器（dispatch 全局事件）
 if (mod && (e.key === 'l' || e.key === 'L')) {
 e.preventDefault()
 window.dispatchEvent(new CustomEvent('zplayer:toggle-fullscreen-player'))
 return
 }

 // Ctrl/Cmd + M → 静音切换（user 因子读写：引擎输出=store² 且暂停时为 0，按引擎判会
 // 把「暂停」当「静音」、恢复时把暂停期读到的 0/旧输出写回 store 造成塌缩——终审 4）
 if (mod && (e.key === 'm' || e.key === 'M')) {
 e.preventDefault()
 player.setVolume(musicStore.volume > 0 ? 0 : 1)
 return
 }

 // 左右箭头（无 Ctrl）→ 快退/快进 5 秒
 if (!mod && e.key === 'ArrowLeft') {
 e.preventDefault()
 const t = Math.max(0, musicStore.currentTime - 5)
 player.seekTo(t)
 return
 }
 if (!mod && e.key === 'ArrowRight') {
 e.preventDefault()
 const t = Math.min(musicStore.duration, musicStore.currentTime + 5)
 player.seekTo(t)
 return
 }
  }

  onMounted(() => window.addEventListener('keydown', onKeyDown))
  onUnmounted(() => window.removeEventListener('keydown', onKeyDown))
}