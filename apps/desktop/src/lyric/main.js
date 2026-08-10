const metaEl = document.getElementById('lyricMeta')
const currentEl = document.getElementById('lyricCurrent')
const nextEl = document.getElementById('lyricNext')

const api = window.electronAPI

// 监听主进程转发的歌词更新
if (api?.on) {
  api.on('lyric:update', (data) => {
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
  if (api?.invoke) api.invoke('lyric-window:hide')
})
