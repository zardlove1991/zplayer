import type { AudioEpisode, AudioShow } from '@zplayer/shared/audio'
import {
  getLrtsAdapter,
  useAudioHistoryStore,
  useAudioSettingStore,
} from '@zplayer/shared/audio'
import { useNovelTtsGlobal } from '@zplayer/shared/novel'
import { nextTick, ref, shallowRef } from 'vue'
import { useMusic } from './useMusic'

/**
 * 音频节目库（听书/播客）mobile 播放器。
 *
 * 与桌面端 useAudioPlayer（apps/desktop/src/audio/useAudioPlayer.ts）对齐的功能面：
 * - 模块级单例 + 单集/节目状态 + 播放列表（playlist/playlistIndex 上下集）
 * - 收听历史：onTimeUpdate 5s 节流写 audio-history store；seekTo/pause 立即写；播完 markCompleted
 * - 续播：history.position > 5s 且未听完 → 起播即 seek；否则应用 skipHeadSeconds
 * - 自动连播（settingStore.autoPlayNext）、倍速（defaultPlaybackRate + cycleRate）
 * - 睡眠定时（分钟倒计时，到期暂停）
 * - 三方互斥（同桌面规则）：audio 进入 → tts.pause() + music stopMusic()；
 *   music 进入 → stopAudioPlayback()（useMusic.loadAndPlay 入口调用）
 *
 * 引擎差异（沿用 useMusic.ts 的 uni InnerAudioContext 踩坑经验）：
 * - 切集 destroy + create 拿干净实例（APP 端 stop + 换 src 仍残留 startTime/currentTime）
 * - APP 端 seek 走官方路径：stop → startTime → play（currentTime 是只读反馈）
 * - APP 端 startTime 必须在 src 赋值之前设置（src 赋值时锁定初始偏移）
 * - onPlay 里重放 playbackRate（新实例默认 1x）
 * - isChangingEpisode 切换窗口：丢弃旧实例残留的 onTimeUpdate/onEnded/onError
 *
 * LRTS 单集 audioUrl 为空：playEpisode 内部调 fetchPlayUrl 拿签名直链（时效 ~10 天，
 * 不持久化）；VIP 集在此兜底拦截。RSS 单集 audioUrl 是 enclosure 直链，直接播。
 */

const HISTORY_WRITE_INTERVAL_MS = 5000
const RESUME_THRESHOLD_SEC = 5
const RATES = [0.75, 1, 1.25, 1.5, 2]

/** 模块级引擎句柄（跨组件实例共享，与 useMusic 同模式） */
let innerAudio: UniApp.InnerAudioContext | null = null
let player: ReturnType<typeof createPlayer> | null = null
let lastSrc = ''
/** 切集窗口：丢弃旧实例残留事件，避免 onEnded 在切集瞬间触发嵌套切集 */
let isChangingEpisode = false
let sleepTimerId: ReturnType<typeof setInterval> | null = null

/** 停止音频播放（music → audio 互斥方向，useMusic.loadAndPlay 入口调用）。幂等。 */
export function stopAudioPlayback(): void {
  if (player) player.stop()
}

function destroyAudio() {
  if (innerAudio) {
    // 先 stop 再 destroy：部分 APP 机型对「播放中」实例直接 destroy 不会立即
    // 停掉原生播放与 onTimeUpdate 定时器，残留回调会打向已置空的 innerAudio
    try {
      innerAudio.stop()
    }
    catch {}
    try {
      innerAudio.destroy()
    }
    catch {}
    innerAudio = null
  }
}

function ensureAudio(): UniApp.InnerAudioContext {
  if (!innerAudio) {
    const ctx = uni.createInnerAudioContext()
    // 事件守卫：只处理「当前活跃实例」的事件。destroy 后原生侧残留的回调
    // （模块级 innerAudio 已置 null 或指向新实例）直接丢弃，否则读
    // innerAudio!.currentTime 抛 TypeError 且每次回调刷屏报错。
    const isLive = () => innerAudio === ctx
    ctx.onTimeUpdate(() => {
      if (isChangingEpisode || !isLive() || !player) return
      player.onEngineTimeUpdate(ctx.currentTime, ctx.duration)
    })
    ctx.onCanplay(() => {
      if (isChangingEpisode || !isLive() || !player) return
      player.onEngineCanplay()
      player.onEngineDuration(ctx.duration)
    })
    ctx.onPlay(() => {
      if (isChangingEpisode || !isLive() || !player) return
      player.onEnginePlaying()
    })
    ctx.onPause(() => {
      if (isChangingEpisode || !isLive() || !player) return
      player.onEnginePaused()
    })
    ctx.onEnded(() => {
      if (isChangingEpisode || !isLive() || !player) return
      player.onEngineEnded()
    })
    ctx.onError((err: any) => {
      if (isChangingEpisode || !isLive() || !player) return
      player.onEngineError(err)
    })
    innerAudio = ctx
  }
  return innerAudio
}

function clearSleepTimer() {
  if (sleepTimerId) {
    clearInterval(sleepTimerId)
    sleepTimerId = null
  }
}

function createPlayer() {
  const historyStore = useAudioHistoryStore()
  const settingStore = useAudioSettingStore()

  // 单集 / 节目状态（shallowRef 避免深响应，对象替换即可）
  const currentShow = shallowRef<AudioShow | null>(null)
  const currentEpisode = shallowRef<AudioEpisode | null>(null)
  const playlist = shallowRef<AudioEpisode[]>([])
  const playlistIndex = ref(-1)
  const isPlaying = ref(false)
  const isLoading = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const currentRate = ref(1)
  const sleepMinutes = ref(0)
  const sleepRemaining = ref(0)
  let lastHistoryWriteAt = 0

  function writeHistory(position: number) {
    const show = currentShow.value
    const episode = currentEpisode.value
    if (!show || !episode) return
    historyStore.upsertProgress(show.id, episode.id, position, duration.value || 0)
  }

  // ─── 引擎事件（ensureAudio 注册的 handler 转发到这里） ───────────

  function onEngineTimeUpdate(time: number, dur: number) {
    currentTime.value = time
    if (dur && Number.isFinite(dur) && dur > 0) duration.value = dur
    const now = Date.now()
    if (now - lastHistoryWriteAt > HISTORY_WRITE_INTERVAL_MS) {
      lastHistoryWriteAt = now
      writeHistory(time)
    }
  }

  function onEngineDuration(dur: number) {
    if (dur && Number.isFinite(dur) && dur > 0) duration.value = dur
  }

  function onEngineCanplay() {
    // 数据就绪可播：loading 结束（playEpisode 置 true 后由这里/ playing / error 关闭）
    isLoading.value = false
  }

  function onEnginePlaying() {
    isPlaying.value = true
    // 兜底关 loading：个别平台 canplay 时序早于/晚于 play 不一致
    isLoading.value = false
    // 播起来后清掉 startTime（play() 时读取的一次性偏移）+ 重放倍速（新实例默认 1x）
    // #ifndef H5
    if (innerAudio) innerAudio.startTime = 0
    // #endif
    if (innerAudio) innerAudio.playbackRate = currentRate.value
  }

  function onEnginePaused() {
    isPlaying.value = false
    // 暂停时立即落一次进度（长时间暂停后 APP 被杀不丢进度）
    if (currentEpisode.value) writeHistory(currentTime.value)
  }

  function onEngineEnded() {
    const show = currentShow.value
    const episode = currentEpisode.value
    if (!show || !episode) return
    historyStore.markCompleted(show.id, episode.id)
    if (settingStore.autoPlayNext) {
      next()
    }
    else {
      stop()
    }
  }

  function onEngineError(err: any) {
    isPlaying.value = false
    isLoading.value = false
    console.error('[audio] engine error', err)
    uni.showToast({ title: '播放失败', icon: 'none' })
  }

  // ─── 核心操作 ────────────────────────────────────────────────

  /**
   * LRTS 单集播放 URL 解析（VIP 拦截兜底 + getListenPath 签名直链）。
   * 成功返回可播 episode；失败 toast 并返回 null。
   */
  async function resolvePlayable(episode: AudioEpisode, show: AudioShow): Promise<AudioEpisode | null> {
    if (episode.isVip) {
      console.warn('[audio] VIP 集拦截:', episode.title)
      uni.showToast({ title: '需开通 VIP 后播放', icon: 'none' })
      return null
    }
    if (episode.audioUrl || show.sourceKind !== 'lrts') return episode
    const lrts = getLrtsAdapter()
    if (!lrts) {
      console.warn('[audio] LRTS adapter 未启用，无法解析播放 URL')
      uni.showToast({ title: 'LRTS 源未启用', icon: 'none' })
      return null
    }
    try {
      const url = await lrts.fetchPlayUrl(episode)
      return { ...episode, audioUrl: url }
    }
    catch (e: any) {
      // 失败原因已在 lrts adapter 内带响应片段；这里补上下文（哪一集、哪个节目）
      console.warn('[audio] 播放 URL 获取失败:', show.title, '→', episode.title, e?.message)
      uni.showToast({ title: e?.message || '播放 URL 获取失败', icon: 'none' })
      return null
    }
  }

  /** 返回是否成功起播，调用方（节目页）据此决定是否跳播放页。 */
  async function playEpisode(
    episode: AudioEpisode,
    show: AudioShow,
    list?: AudioEpisode[],
  ): Promise<boolean> {
    // 1. 设置播放列表 / 指针 / 状态
    if (list && list.length > 0) {
      playlist.value = list
      const idx = list.findIndex(e => e.id === episode.id)
      playlistIndex.value = idx >= 0 ? idx : 0
    }
    else {
      playlist.value = [episode]
      playlistIndex.value = 0
    }
    currentShow.value = show
    currentEpisode.value = episode

    // 2. 三方互斥：先停 TTS，再停音乐（stopMusic 不回调音频，无递归）
    const tts = useNovelTtsGlobal()
    if (tts.isActive.value) tts.pause()
    try { useMusic().stopMusic() } catch { /* noop */ }

    // 3. LRTS 播放 URL 解析（VIP 拦截在这里兜底）
    const playable = await resolvePlayable(episode, show)
    if (!playable) return false

    // 4. 续播 / skipHead 位置
    const history = historyStore.get(show.id, playable.id)
    const canResume = !!history
      && typeof history.position === 'number'
      && history.position > RESUME_THRESHOLD_SEC
      && !history.completedAt
    const seekAfter = canResume && history
      ? history.position
      : (settingStore.skipHeadSeconds || 0)

    // 5. 销毁旧实例 + 加载播放（APP 端 startTime 必须先于 src 赋值）
    isChangingEpisode = true
    lastHistoryWriteAt = 0
    isLoading.value = true
    currentTime.value = 0
    duration.value = playable.durationSec || 0
    destroyAudio()
    const audio = ensureAudio()
    const url = playable.audioUrl
    // #ifndef H5
    audio.startTime = seekAfter
    // #endif
    audio.src = url
    lastSrc = url
    if (settingStore.defaultPlaybackRate && settingStore.defaultPlaybackRate !== 1) {
      currentRate.value = settingStore.defaultPlaybackRate
    }
    audio.playbackRate = currentRate.value
    audio.play()
    isChangingEpisode = false
    // 诊断：起播链路终点。真机若无声，对照这行与 engine error 日志区分
    // 「URL 没拿到 / 直链过期 / 引擎报错」三类故障
    console.log(
      `[audio] play #${playlistIndex.value + 1}/${playlist.value.length}`,
      `"${playable.title}" @ ${show.title}`,
      `src=${url.slice(0, 80)}...`,
      `resume=${seekAfter}s`,
    )

    // 6. H5 端 seek：currentTime 是真 setter（元数据未就绪时浏览器记为默认起播位置）
    // #ifdef H5
    if (seekAfter > 0) {
      nextTick(() => {
        try { audio.currentTime = seekAfter } catch { /* 忽略 */ }
      })
    }
    // #endif
    return true
  }

  function togglePlay(): void {
    const episode = currentEpisode.value
    const show = currentShow.value
    if (!episode || !show) return
    const audio = ensureAudio()
    // 冷启动恢复：状态还在但引擎已销毁（stop 后重进）→ 重新拉流
    if (!audio.src && !lastSrc) {
      void playEpisode(episode, show, playlist.value)
      return
    }
    if (isPlaying.value) {
      audio.pause()
    }
    else {
      const tts = useNovelTtsGlobal()
      if (tts.isActive.value) tts.pause()
      audio.play()
    }
  }

  function seekTo(time: number): void {
    if (!Number.isFinite(time) || time < 0) return
    const audio = innerAudio
    if (!audio || (!audio.src && !lastSrc)) return
    const validTime = duration.value > 0 ? Math.min(time, duration.value) : time
    // #ifdef H5
    try { audio.currentTime = validTime } catch { /* 元数据未就绪时忽略 */ }
    // #endif
    // #ifndef H5
    // InnerAudioContext 的 currentTime 是只读反馈，官方 seek 路径：stop → startTime → play。
    // 暂停中只设 startTime，下次 play() 从该偏移起播。
    audio.startTime = validTime
    if (isPlaying.value) {
      audio.stop()
      audio.src = lastSrc
      audio.startTime = validTime
      audio.play()
    }
    // #endif
    currentTime.value = validTime
    writeHistory(validTime)
  }

  function setRate(rate: number): void {
    const safe = Math.min(4, Math.max(0.5, rate))
    currentRate.value = safe
    if (innerAudio) innerAudio.playbackRate = safe
  }

  function cycleRate(): number {
    const idx = RATES.indexOf(currentRate.value)
    const rate = RATES[(idx + 1) % RATES.length]
    setRate(rate)
    uni.showToast({ title: `${rate}x`, icon: 'none' })
    return rate
  }

  function next(): void {
    if (playlistIndex.value < 0) return
    const show = currentShow.value
    if (!show) return
    const nextIdx = playlistIndex.value + 1
    if (nextIdx < playlist.value.length) {
      playlistIndex.value = nextIdx
      void playEpisode(playlist.value[nextIdx], show, playlist.value)
    }
    else {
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
    clearSleepTimer()
    sleepMinutes.value = 0
    sleepRemaining.value = 0
    isChangingEpisode = true
    destroyAudio()
    lastSrc = ''
    isChangingEpisode = false
    isPlaying.value = false
    isLoading.value = false
    currentShow.value = null
    currentEpisode.value = null
    playlist.value = []
    playlistIndex.value = -1
    currentTime.value = 0
    duration.value = 0
  }

  function setSleepTimer(minutes: number) {
    clearSleepTimer()
    sleepMinutes.value = 0
    sleepRemaining.value = 0
    if (minutes <= 0) {
      uni.showToast({ title: '已取消睡眠定时', icon: 'none' })
      return
    }
    sleepMinutes.value = minutes
    sleepRemaining.value = minutes
    sleepTimerId = setInterval(() => {
      sleepRemaining.value--
      if (sleepRemaining.value > 0) return
      clearSleepTimer()
      sleepMinutes.value = 0
      sleepRemaining.value = 0
      if (isPlaying.value && innerAudio) innerAudio.pause()
      uni.showToast({ title: '睡眠定时到，已暂停播放', icon: 'none' })
    }, 60_000)
    uni.showToast({ title: `${minutes}分钟后停止`, icon: 'none' })
  }

  function getSleepState(): { active: boolean, remaining: number } {
    return { active: sleepTimerId !== null, remaining: sleepRemaining.value }
  }

  /** 节目页 UI 用：上次播放位置（秒），无/已听完/<5s 返回 0。 */
  function getResumePosition(episode: AudioEpisode, show: AudioShow): number {
    const h = historyStore.get(show.id, episode.id)
    if (!h) return 0
    if (h.completedAt) return 0
    if (!h.position || h.position < RESUME_THRESHOLD_SEC) return 0
    return h.position
  }

  return {
    // 状态
    currentShow,
    currentEpisode,
    playlist,
    playlistIndex,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    currentRate,
    sleepMinutes,
    sleepRemaining,
    // 引擎事件（ensureAudio 内部转发）
    onEngineTimeUpdate,
    onEngineCanplay,
    onEngineDuration,
    onEnginePlaying,
    onEnginePaused,
    onEngineEnded,
    onEngineError,
    // 操作
    playEpisode,
    togglePlay,
    seekTo,
    setRate,
    cycleRate,
    next,
    prev,
    stop,
    setSleepTimer,
    getSleepState,
    getResumePosition,
    historyStore,
    settingStore,
  }
}

export function useAudioPlayer() {
  if (!player) player = createPlayer()
  return player
}
