import { ref, shallowRef, nextTick, watch } from 'vue'
import {
  useAudio,
  useAudioHistoryStore,
  useAudioSettingStore,
} from '@zplayer/shared/audio'
import type { AudioShow, AudioEpisode } from '@zplayer/shared/audio'
import { parseAudioId } from '@zplayer/shared/audio'
import { useAudioEngine, type AudioEngineCallbacks } from '@zplayer/app-core/composables/useAudioEngine'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import {
  activateMediaSession,
  deactivateMediaSession,
  pauseOthers,
  registerPlayer,
  yieldTo,
} from '@/composables/media-session'
import { getLocalPlayUrl } from './audio-download'

/**
 * 音频模块 P0 桌面端播放器。
 *
 * 模块级单例 + 复用 useAudioEngine（纯 <audio>）+ 播放仲裁 + Media Session。
 *
 * 三方互斥规则（规则表唯一事实源在 media-session.ts，此处只按 key 触发）：
 * - audio 进入 → tts pause、music stop（pauseOthers('audio')，守卫在各自 controller）；
 * - music 真播 → audio stop（useMusicPlayer 内 playing watch → pauseOthers('music')）；
 * - audio 恢复播放 → tts pause（yieldTo）。
 *
 * history 写入策略：
 * - onTimeUpdate 每 100ms 触发一次（useAudioEngine 内 setInterval），
 *   player 内 5s 节流写一次 history store。
 * - seekTo / pause 立即写一次。
 * - onEnded 时 markCompleted。
 *
 * 续播：history.position > 5 且未完成时 seek 到该位置；
 *      否则按 setting.skipHeadSeconds 应用（如有）。
 */

let instance: ReturnType<typeof createPlayer> | null = null

const HISTORY_WRITE_INTERVAL_MS = 5000
const RESUME_THRESHOLD_SEC = 5

function createPlayer() {
  const historyStore = useAudioHistoryStore()
  const settingStore = useAudioSettingStore()
  const audio = useAudio()

  // 单集 / 节目状态（shallowRef 避免深响应，对象替换即可）
  const currentShow = shallowRef<AudioShow | null>(null)
  const currentEpisode = shallowRef<AudioEpisode | null>(null)
  const playlist = shallowRef<AudioEpisode[]>([])
  const playlistIndex = ref(-1)
  const isPlaying = ref(false)
  const isLoading = ref(false)
  const sleepMinutes = ref(0)
  const sleepRemaining = ref(0)

  let lastHistoryWriteAt = 0
  let sleepTimer: ReturnType<typeof setInterval> | null = null

  function updateMediaSession(
    show: AudioShow | null,
    episode: AudioEpisode | null,
    playing: boolean,
  ) {
    if (!('mediaSession' in navigator)) return
    if (!show || !episode) {
      navigator.mediaSession.metadata = null
      navigator.mediaSession.playbackState = 'none'
      return
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: episode.title || '未知单集',
      artist: show.title || '',
      album: show.author || '',
      artwork: show.cover ? [{ src: show.cover, sizes: '600x600' }] : [],
    })
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'
  }

  // 播放仲裁注册（媒体键路由 + 互斥让位共用）：规则表见 media-session.ts。
  // pause/stop 自带幂等守卫 —— stop 只在已加载单集时整停（原 App.vue watch 的
  // currentEpisode 守卫随迁），pause 只在真播时暂停并立即落进度。
  registerPlayer('audio', {
    isActive: () => !!currentEpisode.value,
    pause: () => {
      if (!engine.isPlaying.value) return
      engine.pause()
      if (currentShow.value && currentEpisode.value) {
        historyStore.upsertProgress(
          currentShow.value.id,
          currentEpisode.value.id,
          engine.currentTime.value,
          engine.duration.value || 0,
        )
      }
    },
    stop: () => { if (currentEpisode.value) stop() },
    togglePlay: () => togglePlay(),
    previousTrack: () => prev(),
    nextTrack: () => next(),
    seekTo: time => seekTo(time),
    nudgeVolume: (delta) => engine.setVolume(Math.min(1, Math.max(0, engine.volume.value + delta))),
  })

  const engineCallbacks: AudioEngineCallbacks = {
    onEnded: () => handleEnded(),
    onTimeUpdate: (time) => {
      const now = Date.now()
      if (
        now - lastHistoryWriteAt > HISTORY_WRITE_INTERVAL_MS
        && currentEpisode.value
        && currentShow.value
      ) {
        lastHistoryWriteAt = now
        historyStore.upsertProgress(
          currentShow.value.id,
          currentEpisode.value.id,
          time,
          engine.duration.value || 0,
        )
      }
    },
  }
  const engine = useAudioEngine(engineCallbacks)

  // 同步 engine 状态给 UI（响应式）
  watch(() => engine.isPlaying.value, (v) => {
    isPlaying.value = v
    updateMediaSession(currentShow.value, currentEpisode.value, v)
  })
  watch(() => engine.isLoading.value, (v) => { isLoading.value = v })

  // duration 从 0 变成有效值时，重推 Media Session 位置状态（首次进入可能 duration 还没就绪）
  watch(() => engine.duration.value, (d) => {
    if (d > 0 && d !== Infinity && currentEpisode.value && currentShow.value) {
      updateMediaSession(currentShow.value, currentEpisode.value, engine.isPlaying.value)
    }
  })

  // ─────────────── 核心接口 ───────────────

  function clearSleepTimer() {
    if (sleepTimer) {
      clearInterval(sleepTimer)
      sleepTimer = null
    }
    sleepMinutes.value = 0
    sleepRemaining.value = 0
  }

  function setSleepTimer(minutes: number) {
    clearSleepTimer()
    if (minutes <= 0) return

    sleepMinutes.value = minutes
    sleepRemaining.value = minutes
    sleepTimer = setInterval(() => {
      sleepRemaining.value--
      if (sleepRemaining.value > 0) return

      clearSleepTimer()
      if (engine.isPlaying.value) togglePlay()
    }, 60_000)
  }

  async function playEpisode(
    episode: AudioEpisode,
    show: AudioShow,
    list?: AudioEpisode[],
  ): Promise<void> {
    // loading 从入口置位：直链现取（lrts/netease 二次获取，超时上限 20s）期间禁用播放交互
    isLoading.value = true
    // 1. 设置节目 / 单集状态
    if (list && list.length > 0) {
      playlist.value = list
      const idx = list.findIndex(e => e.id === episode.id)
      playlistIndex.value = idx >= 0 ? idx : 0
    } else {
      playlist.value = [episode]
      playlistIndex.value = 0
    }
    currentShow.value = show
    currentEpisode.value = episode

    // 2. 三方互斥：规则表 'audio' 行（tts pause / music stop），守卫在各自 controller 注册处
    pauseOthers('audio')

    // 3. 解析播放地址：离线优先 → 远程直链 → lrts/netease 时效直链现取
    const local = getLocalPlayUrl(episode)
    let url = local || episode.audioUrl
    // lrts / netease 单集的 audioUrl 为空（时效签名直链播放时才取）：
    // 手动播放路径 AudioShow 已预解析传入；自动连播（next/prev）直接用 playlist
    // 原始条目会拿到空 URL，这里按 showId 的 kind 路由兜底现取一次。
    if (!url) {
      const kind = parseAudioId(episode.showId)?.kind
      if (kind === 'lrts' || kind === 'netease') {
        try {
          url = await audio.loadPlayUrl(episode)
        }
        catch (e: any) {
          showToast({ title: e?.message || '播放 URL 获取失败', icon: 'error' })
          // 失败不残留：清掉刚写入的单集状态，避免 mini bar 展示不可播条目
          currentShow.value = null
          currentEpisode.value = null
          isLoading.value = false
          updateMediaSession(show, episode, false)
          return
        }
      }
    }

    // 4. 计算续播 / skipHead 位置
    const showId = show.id
    const history = historyStore.get(showId, episode.id)
    const canResume = !!history
      && typeof history.position === 'number'
      && history.position > RESUME_THRESHOLD_SEC
      && !history.completedAt
    const seekAfter = canResume && history
      ? history.position
      : (settingStore.skipHeadSeconds || 0)

    // 5. 加载 + 播放
    isLoading.value = true
    lastHistoryWriteAt = 0
    try {
      await engine.loadAudio(url)
      const started = await engine.play()
      if (!started) {
        showToast({ title: '播放失败，请稍后重试', icon: 'error' })
        updateMediaSession(show, episode, false)
        return
      }
      activateMediaSession('audio')
      // 应用默认倍速
      if (settingStore.defaultPlaybackRate && settingStore.defaultPlaybackRate !== 1) {
        engine.setRate(settingStore.defaultPlaybackRate)
      }
      // 应用续播 / skipHead：等 loadedmetadata 让 duration 就绪再 seek
      if (seekAfter > 0) {
        nextTick(() => engine.seek(seekAfter))
      }
      updateMediaSession(show, episode, true)
    }
    catch (e: any) {
      showToast({ title: `加载失败：${e?.message || '未知错误'}`, icon: 'error' })
      updateMediaSession(show, episode, false)
    }
    finally {
      isLoading.value = false
    }
  }

  function togglePlay(): void {
    const episode = currentEpisode.value
    if (!episode) return
    // 冷启动恢复：engine 已 destroy 但 episode 还记录着 —— 重新拉流
    if (!engine.audioElement.value) {
      const show = currentShow.value
      if (!show) return
      activateMediaSession('audio')
      void playEpisode(episode, show, playlist.value)
      return
    }
    if (engine.isPlaying.value) {
      engine.pause()
      // 暂停时立即落一次进度（避免长时间暂停后退出被杀丢进度）
      if (currentShow.value) {
        historyStore.upsertProgress(
          currentShow.value.id,
          episode.id,
          engine.currentTime.value,
          engine.duration.value || 0,
        )
      }
    } else {
      activateMediaSession('audio')
      // 互斥：TTS 让位（规则表 'audio' 行的 tts 列；music 已在 playEpisode 入口整停）
      yieldTo('audio', 'tts')
      void engine.play()
    }
  }

  function seekTo(time: number): void {
    engine.seek(time)
    const episode = currentEpisode.value
    const show = currentShow.value
    if (episode && show) {
      historyStore.upsertProgress(
        show.id,
        episode.id,
        time,
        engine.duration.value || 0,
      )
    }
  }

  function setRate(rate: number): void {
    engine.setRate(rate)
  }

  function cycleRate(): void {
    engine.cycleRate()
  }

  function setVolume(v: number): void {
    engine.setVolume(v)
  }

  function next(): void {
    if (playlistIndex.value < 0) return
    const show = currentShow.value
    if (!show) return
    const nextIdx = playlistIndex.value + 1
    if (nextIdx < playlist.value.length) {
      playlistIndex.value = nextIdx
      void playEpisode(playlist.value[nextIdx], show, playlist.value)
    } else {
      // 已到末尾：标记完成 + 停止（autoPlayNext 由 handleEnded 控制）
      stop()
    }
  }

  function prev(): void {
    if (playlistIndex.value <= 0) return
    const show = currentShow.value
    if (!show) return
    const prevIdx = playlistIndex.value - 1
    playlistIndex.value = prevIdx
    void playEpisode(playlist.value[prevIdx], show, playlist.value)
  }

  function stop(): void {
    deactivateMediaSession('audio')
    clearSleepTimer()
    engine.stop()
    isPlaying.value = false
    currentShow.value = null
    currentEpisode.value = null
    playlist.value = []
    playlistIndex.value = -1
    updateMediaSession(null, null, false)
  }

  function handleEnded(): void {
    const episode = currentEpisode.value
    const show = currentShow.value
    if (!episode || !show) return
    historyStore.markCompleted(show.id, episode.id)
    if (settingStore.autoPlayNext) {
      next()
    } else {
      stop()
    }
  }

  /** 给节目页 UI 用：上次播放位置（秒），无则 0；用于「继续播放」按钮 / 进度条高亮。 */
  function getResumePosition(episode: AudioEpisode, show: AudioShow): number {
    const h = historyStore.get(show.id, episode.id)
    if (!h) return 0
    if (h.completedAt) return 0
    if (!h.position || h.position < RESUME_THRESHOLD_SEC) return 0
    return h.position
  }

  /** 节目是否已订阅。 */
  function isSubscribed(_id: string): boolean {
    // 通过 useAudio 暴露的 subscribeShow 写 store，这里只在 store 层读
    // 保持 player 不依赖 useAudio 避免循环
    // —— 调用方直接用 useAudioSubscriptionStore.isSubscribed 更直接
    return false
  }

  return {
    engine,
    isPlaying,
    isLoading,
    currentShow,
    currentEpisode,
    playlist,
    playlistIndex,
    playEpisode,
    togglePlay,
    seekTo,
    setRate,
    cycleRate,
    setVolume,
    next,
    prev,
    stop,
    getResumePosition,
    historyStore,
    settingStore,
    sleepMinutes,
    sleepRemaining,
    setSleepTimer,
  }
}

export function useAudioPlayer() {
  if (!instance) instance = createPlayer()
  return instance
}

/** 测试 / hot-reload 时重置单例。 */
export function resetAudioPlayer(): void {
  if (instance) {
    instance.stop()
    instance.engine.destroy()
  }
  instance = null
}
