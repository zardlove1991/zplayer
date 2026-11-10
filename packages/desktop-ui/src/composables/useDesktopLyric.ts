import { watch, ref } from 'vue'
import { useMusicStore, parseLyrics, findActiveLyricIndex } from '@zplayer/shared/music'
import { getDesktopPlatform } from '@/platform/current'

/**
 * 桌面歌词同步：监听 musicStore 的歌词 + 当前时间，
 * 解析出当前行和下一行，通过 IPC 发送到独立桌面歌词窗口。
 *
 * 窗口的创建/销毁由 FooterPlayer 的按钮控制（toggle IPC）。
 * 这个 composable 只负责往已存在的窗口推送数据。
 */
export function useDesktopLyric() {
  const musicStore = useMusicStore()

  // P2: 窗口关闭时不推 IPC，减少无意义通信
  const windowVisible = ref(false)
  // P5.1：多窗口 capability（legacyServices || multiWindow，与 App.vue 订阅门控同款）
  const lyricCapable = () => getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow
  // FooterPlayer toggle 时调用 invoke，我们缓存一份状态避免每 400ms 无脑推送
  async function syncVisibility() {
    if (!lyricCapable()) return
    try {
      windowVisible.value = await getDesktopPlatform().legacy.invoke<boolean>('lyric-window:is-visible')
    } catch {
      windowVisible.value = false
    }
  }
  // 启动时同步一次，之后靠 FooterPlayer toggle 后主动调 syncVisibility
  syncVisibility()

  function pushLyric() {
    if (!lyricCapable() || !windowVisible.value) return

    const text = musicStore.lyricText
    const song = musicStore.currentSong
    const time = musicStore.currentTime

    if (!text || !song) {
      getDesktopPlatform().legacy.invoke('lyric-window:send-lyric', {
        song: null,
        currentLine: '',
        nextLine: '',
      })
      return
    }

    const lines = parseLyrics(text)
    const activeIdx = findActiveLyricIndex(lines, time + musicStore.lyricOffset)

    const currentLine = (activeIdx >= 0 && lines[activeIdx]) ? lines[activeIdx].text : ''
    const nextLine = (activeIdx >= 0 && lines[activeIdx + 1]) ? lines[activeIdx + 1].text : ''

    getDesktopPlatform().legacy.invoke('lyric-window:send-lyric', {
      song: { title: song.title, artist: song.artist },
      currentLine,
      nextLine,
    })
  }

  // 歌词文本变化时推一次
  watch(() => musicStore.lyricText, pushLyric)
  // 当前歌曲变化时推一次（含 meta）
  watch(() => musicStore.currentSong, pushLyric)
  // 播放进度更新时推一次（节流：每 500ms 足够）
  let lastPushTime = 0
  watch(() => musicStore.currentTime, (t) => {
    const now = Date.now()
    if (windowVisible.value && now - lastPushTime > 400) {
      lastPushTime = now
      pushLyric()
    }
  })

  return { pushLyric, syncVisibility }
}
