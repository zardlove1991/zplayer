import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'
import { isSameSong } from '../match'
import type { MusicQuality } from '../adapters/types'
export type { MusicQuality }
export { QUALITY_LABEL } from '../adapters/types'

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

/** 播放进度落盘间隔：进度条仍实时更新，恢复点只低频写入持久化 state。 */
const RESUME_POSITION_SAVE_INTERVAL = 5

let legacyCurrentTime: number | null = null

export const useMusicStore = defineStore('music', () => {
  const currentSong = shallowRef<MusicSong | null>(null)
  const playlist = ref<MusicSong[]>([])
  const playing = ref(false)
  const playbackTime = shallowRef(0)
  const duration = ref(0)
  const streamUrl = ref('')
  const lyricText = ref('')
  /** 歌词翻译（网易云 tlyric / QQ 音乐 trans），无翻译时为空字符串 */
  const lyricTranslation = ref('')
  /** 逐字歌词原文（YRC，仅 netease）。瞬态不持久化，与 lyricText 同生命周期 */
  const wordLyricYrc = ref('')
  /** 用户偏好音质，驱动 adapter.getStreamUrl 选档 */
  const preferredQuality = ref<MusicQuality>('standard')
  /** 音量均衡（netease gain/peak 响度归一）。默认关——不改变现有用户响度习惯 */
  const normalizeVolume = ref(false)
  /** 重启后恢复播放进度（秒），播放成功后 seek 到此位置 */
  const resumePosition = ref(0)
  const playMode = ref<PlayMode>('sequence')
  /** 默认音量（0~1），由 useAudioEngine 双向同步。persist 跨会话保留。 */
  const volume = ref(1)
  /** 全屏播放器歌词字号（px），用户可调。默认 16。 */
  const lyricFontSize = ref(16)
  /** 歌词时间偏移（秒），正=延后显示，负=提前显示。默认 0。 */
  const lyricOffset = ref(0)
  /** 全屏播放器歌词 3D 倾斜展示（剪映「3D倾斜歌词」风格）。默认关。 */
  const lyric3dTilt = ref(false)
  let lastResumePositionSave = 0

  // Pinia setup store 会把普通 ref 归入 $state；即使 persist paths 排除了
  // currentTime，进度更新仍会触发 persist 序列化。用 writable computed 保持
  // store.currentTime API 与旧持久化数据兼容，同时不进入 $state。
  const currentTime = computed({
    get: () => playbackTime.value,
    set: (time: number) => {
      playbackTime.value = Number.isFinite(time) ? Math.max(0, time) : 0
    },
  })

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
    lyricTranslation.value = ''
    wordLyricYrc.value = ''
    resumePosition.value = 0
    lastResumePositionSave = 0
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
    playbackTime.value = Number.isFinite(time) ? Math.max(0, time) : 0
    if (!currentSong.value || playbackTime.value < RESUME_POSITION_SAVE_INTERVAL)
      return
    if (playbackTime.value - lastResumePositionSave < RESUME_POSITION_SAVE_INTERVAL)
      return
    lastResumePositionSave = playbackTime.value
    resumePosition.value = playbackTime.value
  }

  function updateDuration(dur: number) {
    duration.value = dur
  }

  function setStreamUrl(url: string) {
    streamUrl.value = url
  }

  function setLyric(text: string, translation?: string, yrc?: string) {
    lyricText.value = text
    lyricTranslation.value = translation || ''
    wordLyricYrc.value = yrc || ''
  }

  function setPlayMode(mode: PlayMode) {
    playMode.value = mode
  }

  function setPreferredQuality(q: MusicQuality) {
    preferredQuality.value = q
  }

  function setNormalizeVolume(on: boolean) {
    normalizeVolume.value = on
  }

  function setLyricFontSize(size: number) {
    lyricFontSize.value = Math.max(12, Math.min(32, size))
  }

  function setLyricOffset(offset: number) {
    lyricOffset.value = Math.max(-10, Math.min(10, Math.round(offset * 10) / 10))
  }

  function setLyric3dTilt(v: boolean) {
    lyric3dTilt.value = v
  }

  /** 保存重启后需要恢复的进度位置 */
  function setResumePosition(pos: number) {
    resumePosition.value = Number.isFinite(pos) ? Math.max(0, pos) : 0
    lastResumePositionSave = resumePosition.value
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
    lyricTranslation.value = ''
    wordLyricYrc.value = ''
    resumePosition.value = 0
    lastResumePositionSave = 0
  }

  /** 顺序下一首（仅指针，不触发播放副作用） */
  function next(): MusicSong | null {
    if (!currentSong.value || !playlist.value.length) return null
    const idx = playlist.value.findIndex((s: MusicSong) => isSameSong(s, currentSong.value!))
    if (idx < 0 || idx >= playlist.value.length - 1) return null
    return playlist.value[idx + 1]
  }

  /** 顺序上一首（仅指针，不触发播放副作用） */
  function prev(): MusicSong | null {
    if (!currentSong.value || !playlist.value.length) return null
    const idx = playlist.value.findIndex((s: MusicSong) => isSameSong(s, currentSong.value!))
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
      // 过滤掉当前曲后均匀抽样：分布与「重摇排除」等价，但队列全是同一首的
      // 重复项时 while 重摇永不退出（UI 冻结），过滤式必然终止
      const pool = playlist.value.filter((s: MusicSong) => !isSameSong(s, currentSong.value!))
      if (!pool.length)
        return currentSong.value
      return pool[Math.floor(Math.random() * pool.length)]
    }
    return next()
  }

  /** 队列编辑：删除指定位置的歌。不打断当前播放——删除当前歌时的接播/停止行为由调用方（composable）决定 */
  function removeAt(index: number) {
    if (index < 0 || index >= playlist.value.length) return
    playlist.value.splice(index, 1)
  }

  /** 队列编辑：清空队列。不打断当前播放——currentSong 保留，播完自然停（next() 对空队列返回 null） */
  function clearQueue() {
    playlist.value = []
  }

  /** 队列编辑：插到当前歌之后（「下一首播放」）。当前歌不在队列或无当前歌时插到队首 */
  function insertAfterCurrent(song: MusicSong) {
    if (!currentSong.value) {
      playlist.value.unshift(song)
      return
    }
    const cur = currentSong.value
    const idx = playlist.value.findIndex((s: MusicSong) => isSameSong(s, cur))
    playlist.value.splice(idx + 1, 0, song)
  }

  return {
    currentSong,
    playlist,
    playing,
    currentTime,
    duration,
    streamUrl,
    lyricText,
    lyricTranslation,
    wordLyricYrc,
   preferredQuality,
   normalizeVolume,
   resumePosition,
   playMode,
   volume,
   lyricFontSize,
    lyricOffset,
    lyric3dTilt,
   play,
    togglePlay,
    setPlaying,
    updateTime,
    updateDuration,
    setStreamUrl,
    setLyric,
   setPlayMode,
   setPreferredQuality,
   setNormalizeVolume,
   setLyricFontSize,
    setLyricOffset,
    setLyric3dTilt,
   setResumePosition,
    cyclePlayMode,
    next,
    prev,
    pickNext,
    removeAt,
    clearQueue,
    insertAfterCurrent,
    stop,
  }
}, {
  persist: {
    // Pinia hydrate 的 $patch 会丢弃不在 $state 中的 currentTime。反序列化时先截留
    // 旧字段，afterRestore 再写入 writable computed，保证升级前保存的进度不丢。
    serializer: {
      serialize: state => JSON.stringify(state),
      deserialize: (raw) => {
        const { currentTime, ...state } = JSON.parse(raw) as { currentTime?: unknown }
        legacyCurrentTime = typeof currentTime === 'number' && Number.isFinite(currentTime)
          ? currentTime
          : null
        return state
      },
    },
    afterRestore: ({ store }) => {
      if (legacyCurrentTime !== null)
        store.currentTime = legacyCurrentTime
      legacyCurrentTime = null
    },
    // 只挑低频状态持久化：currentTime/duration/streamUrl/lyric* 属瞬态。
    // currentTime 是非 $state computed，updateTime 不会触发 persist；
    // 恢复进度由 updateTime 每 5 秒低频写入 resumePosition。
    // streamUrl 是带签名的临时地址，跨会话无意义；进度恢复走 resumePosition。
    paths: [
      'currentSong',
      'playlist',
      'playing',
      'preferredQuality',
      'normalizeVolume',
      'resumePosition',
      'playMode',
      'volume',
      'lyricFontSize',
      'lyricOffset',
      'lyric3dTilt',
    ],
  },
})
