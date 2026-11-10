// 歌词悬浮窗入口（lyric.html 的入口脚本）。
// 显式平台入口（P1 Task 7）：由薄壳 apps/desktop/src/lyric/main.js 构造 Electron
// 平台并注入后调用；本文件不再保留「加载即执行」的默认副作用。
import { setDesktopPlatform, getDesktopPlatform } from '@/platform/current'

export function startLyricApp(platform) {
  setDesktopPlatform(platform)

  const metaEl = document.getElementById('lyricMeta')
  const currentEl = document.getElementById('lyricCurrent')
  const nextEl = document.getElementById('lyricNext')

  // 监听主进程转发的歌词更新（P5.1：Tauri 经 multiWindow capability 走同一链路）
  if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow) {
    getDesktopPlatform().legacy.on('lyric:update', (data) => {
      if (!data) return
      const { song, currentLine, nextLine } = data
      if (song) {
        metaEl.textContent = `${song.title || ''} - ${song.artist || ''}`
      }
      if (currentLine != null) {
        currentEl.textContent = currentLine || ''
        currentEl.classList.remove('lyric-empty')
      }
      nextEl.textContent = nextLine || ''
    })
  }

  // 双击关闭
  document.getElementById('lyricBar').addEventListener('dblclick', () => {
    if (getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow) {
      getDesktopPlatform().legacy.invoke('lyric-window:hide')
    }
  })
}
