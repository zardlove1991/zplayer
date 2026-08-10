import { onMounted, onUnmounted } from 'vue'
import type { useMusicPlayer } from './useMusicPlayer'

type PlayerInstance = ReturnType<typeof useMusicPlayer>

/**
 * 全局键盘快捷键。
 * - Space / p：播放/暂停
 * - Ctrl/Cmd + ←：上一首
 * - Ctrl/Cmd + →：下一首
 * - Ctrl/Cmd + ↑：音量 +5%
 * - Ctrl/Cmd + ↓：音量 -5%
 * - Ctrl/Cmd + L：展开/收起全屏播放器（由 App.vue 处理，这里 dispatch 自定义事件）
 *
 * 输入框聚焦时不触发（input / textarea / select / contenteditable）。
 */
export function useMusicShortcuts(getPlayer: () => PlayerInstance) {
  function onKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null
    const tag = target?.tagName?.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return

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

 // Ctrl/Cmd + ↑ → 音量 +5%
 if (mod && e.key === 'ArrowUp') {
 e.preventDefault()
 engine.setVolume(Math.min(1, engine.volume.value + 0.05))
 return
 }

 // Ctrl/Cmd + ↓ → 音量 -5%
 if (mod && e.key === 'ArrowDown') {
 e.preventDefault()
 engine.setVolume(Math.max(0, engine.volume.value - 0.05))
 return
 }

 // Ctrl/Cmd + L → 展开播放器（dispatch 全局事件）
 if (mod && (e.key === 'l' || e.key === 'L')) {
 e.preventDefault()
 window.dispatchEvent(new CustomEvent('zplayer:toggle-fullscreen-player'))
 return
 }

 // Ctrl/Cmd + M → 静音切换
 if (mod && (e.key === 'm' || e.key === 'M')) {
 e.preventDefault()
 const vol = engine.volume.value
 engine.setVolume(vol > 0 ? 0 : 1)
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
