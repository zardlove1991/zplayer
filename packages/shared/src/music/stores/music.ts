import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'

export interface MusicPlayState {
  currentSong: MusicSong | null
  playlist: MusicSong[]
  playing: boolean
  currentTime: number
  duration: number
}

/** 播放模式：顺序 / 单曲循环 / 随机 */
export type PlayMode = 'sequence' | 'repeat-one' | 'shuffle'

/** 模式循环顺序（cyclePlayMode 按此轮换） */
export const PLAY_MODE_ORDER: PlayMode[] = ['sequence', 'repeat-one', 'shuffle']

/** 模式中文标签（供 UI toast / a11y 使用） */
export const PLAY_MODE_LABEL: Record<PlayMode, string> = {
  'sequence': '顺序播放',
  'repeat-one': '单曲循环',
  'shuffle': '随机播放',
}

export const useMusicStore = defineStore('music', () => {
  const currentSong = shallowRef<MusicSong | null>(null)
  const playlist = ref<MusicSong[]>([])
  const playing = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const streamUrl = ref('')
  const lyricText = ref('')
  const playMode = ref<PlayMode>('sequence')
  /** 默认音量（0~1），由 useAudioEngine 双向同步。persist 跨会话保留。 */
  const volume = ref(1)

  /**
   * 切换当前歌曲并重置播放状态（指针 + 进度/歌词清零）。
   * 流地址加载与音频控制由 composable 层 loadAndPlay 统一处理；
   * store 不触碰 streamUrl / audio，避免播放逻辑分散导致状态不同步。
   */
  function play(song: MusicSong, list?: MusicSong[]) {
    currentSong.value = song
    playing.value = true
    currentTime.value = 0
    duration.value = 0
    lyricText.value = ''
    if (list)
      playlist.value = list
  }

  function togglePlay() {
    playing.value = !playing.value
  }

  function setPlaying(val: boolean) {
    playing.value = val
  }

  function updateTime(time: number) {
    currentTime.value = time
  }

  function updateDuration(dur: number) {
    duration.value = dur
  }

  function setStreamUrl(url: string) {
    streamUrl.value = url
  }

  function setLyric(text: string) {
    lyricText.value = text
  }

  function setPlayMode(mode: PlayMode) {
    playMode.value = mode
  }

  /** 循环切换到下一个播放模式，返回新模式 */
  function cyclePlayMode(): PlayMode {
    const idx = PLAY_MODE_ORDER.indexOf(playMode.value)
    const nextMode = PLAY_MODE_ORDER[(idx + 1) % PLAY_MODE_ORDER.length]
    playMode.value = nextMode
    return nextMode
  }

  /** 停止播放并清空当前歌曲/队列/进度，MiniPlayer 关闭按钮使用 */
  function stop() {
    currentSong.value = null
    playlist.value = []
    playing.value = false
    currentTime.value = 0
    duration.value = 0
    streamUrl.value = ''
    lyricText.value = ''
  }

  /** 顺序下一首（仅指针，不触发播放副作用） */
  function next(): MusicSong | null {
    if (!currentSong.value || !playlist.value.length) return null
    const idx = playlist.value.findIndex((s: MusicSong) => s.id === currentSong.value!.id && s.source === currentSong.value!.source)
    if (idx < 0 || idx >= playlist.value.length - 1) return null
    return playlist.value[idx + 1]
  }

  /** 顺序上一首（仅指针，不触发播放副作用） */
  function prev(): MusicSong | null {
    if (!currentSong.value || !playlist.value.length) return null
    const idx = playlist.value.findIndex((s: MusicSong) => s.id === currentSong.value!.id && s.source === currentSong.value!.source)
    if (idx <= 0) return null
    return playlist.value[idx - 1]
  }

  /**
   * 根据 playMode 计算下一首要播放的歌（纯计算，不产生播放副作用）。
   *
   * @param auto true=播放结束自动连播；false=用户手动点「下一首」
   *
   * 行为：
   * - 单曲循环 + auto：重复当前
   * - 单曲循环 + 手动：进入顺序下一首（用户主动要换歌，不卡在原曲）
   * - 随机：随机抽一首（列表仅 1 首时回退为当前，避免静音）
   * - 顺序：顺序下一首，到末尾返回 null（停止）
   */
  function pickNext(opts: { auto: boolean }): MusicSong | null {
    if (!currentSong.value || !playlist.value.length) return null
    if (playMode.value === 'repeat-one' && opts.auto)
      return currentSong.value
    if (playMode.value === 'shuffle') {
      if (playlist.value.length === 1)
        return currentSong.value
      let cand = currentSong.value
      while (cand.id === currentSong.value.id && cand.source === currentSong.value.source)
        cand = playlist.value[Math.floor(Math.random() * playlist.value.length)]
      return cand
    }
    return next()
  }

  return {
    currentSong,
    playlist,
    playing,
    currentTime,
    duration,
    streamUrl,
    lyricText,
   playMode,
   volume,
   play,
    togglePlay,
    setPlaying,
    updateTime,
    updateDuration,
    setStreamUrl,
    setLyric,
    setPlayMode,
    cyclePlayMode,
    next,
    prev,
    pickNext,
    stop,
  }
}, {
  persist: true,
})
