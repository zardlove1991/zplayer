import { ref, watch, nextTick } from 'vue'
import { useMusicStore, useMusicFavoriteStore, useMusicHistoryStore, getMusicAdapter, fetchLyricsWithFallback, buildSearchKeyword, matchSong } from '@zplayer/shared/music'
import type { MusicSong, PlayMode } from '@zplayer/shared/music'
import { useAudioEngine } from '@zplayer/app-core/composables/useAudioEngine'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { scheduleDataSync } from '@/utils/webdav'
import { useMusicDownloadStore } from '@/stores/music-download'
import { getLocalPlayUrl } from '@/utils/music-download'
import { useDesktopLyric } from './useDesktopLyric'
import {
  activateMediaSession,
  deactivateMediaSession,
  pauseOthers,
  registerPlayer,
  requestFocus,
  yieldTo,
} from './media-session'

let instance: ReturnType<typeof createPlayer> | null = null

const FALLBACK_PRIORITY = ['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili']

async function tryCrossSource(song: MusicSong, quality: import('@zplayer/shared/music').MusicQuality): Promise<{ song: MusicSong, url: string } | null> {
  if (song.isCollection) return null
  if (!song.title) return null
  const keyword = buildSearchKeyword(song)

  const adapters = FALLBACK_PRIORITY
    .map(src => getMusicAdapter(src))
    .filter((ad): ad is NonNullable<typeof ad> => !!ad && ad.source !== song.source)

  if (!adapters.length) return null

  // 竞速模式：所有源同时发起搜索，任一源率先匹配成功 + 拿到播放地址即返回。
  // 不再用 Promise.all 等最慢的源（可能 timeout 12s），大幅减少用户感知的卡顿。
  return new Promise((resolve) => {
    let remaining = adapters.length
    let resolved = false
    const done = () => { if (!resolved && --remaining === 0) resolve(null) }

    for (const ad of adapters) {
      ad.search(keyword)
        .then(async (songs) => {
          if (resolved) return
          if (!songs.length) { done(); return }
          const match = matchSong(songs, song, ad.source !== 'bilibili')
          if (!match) { done(); return }
          try {
            const url = await ad.getStreamUrl(match.id, quality)
            if (url && !resolved) {
              resolved = true
              resolve({ song: { ...match }, url })
            }
          }
          catch {}
          done()
        })
        .catch(done)
    }
  })
}

/**
 * 局域网分享点播解析（useSharePoster 的 music resolver 消费）：与 playSong 取流链对齐，
 * 但跳过本地缓存——手机放不了桌面本地文件。原源 getStreamUrl 失败（VIP/版权受限歌曲
 * 常见）走跨源竞速兜底，保证「桌面能播的手机就能播」。歌词跟随实际出流的歌
 * （跨源换歌后原文歌词对不上），LRC 原文交由分享页解析渲染。
 */
export async function resolveMusicForShare(song: MusicSong, quality?: import('@zplayer/shared/music').MusicQuality): Promise<{ url: string, lyric: string }> {
  const q = quality || useMusicStore().preferredQuality
  let url = ''
  let lyricSong: MusicSong = song
  const adapter = getMusicAdapter(song.source)
  if (adapter) {
    try {
      url = await adapter.getStreamUrl(song.id, q) || ''
    }
    catch { /* 原源失败走跨源兜底 */ }
  }
  if (!url) {
    const fallback = await tryCrossSource(song, q)
    if (fallback?.url) {
      url = fallback.url
      lyricSong = fallback.song
    }
  }
  if (!url) throw new Error('播放地址解析失败：原源与跨源兜底均无可用地址（多为版权受限歌曲）')
  let lyric = ''
  try {
    const data = await fetchLyricsWithFallback(lyricSong)
    lyric = data?.rawLrc || ''
  }
  catch { /* 歌词拿不到不影响播放 */ }
  return { url, lyric }
}

function createPlayer() {
  const musicStore = useMusicStore()
  const favoriteStore = useMusicFavoriteStore()
  const historyStore = useMusicHistoryStore()
  const downloadStore = useMusicDownloadStore()
 // P1-1: 桌面歌词 — watch 歌词行变化 → IPC 同步到桌面歌词窗口
 const desktopLyric = useDesktopLyric()

  // P0-5: 睡眠定时器 — 收编 FooterPlayer 自持 setInterval + 本文件的 sleepAfterCurrent
  // flag 两个实现：setSleepTimer(null|0) 关 / (-1) 播完本曲（handleEnded 拦截）/
  // (>0) N 分钟后整停。sleepRemaining 暴露给底栏做展示（-1 = 本曲后）。
  const sleepAfterCurrent = ref(false)
  const sleepRemaining = ref(0)
  let sleepTimer: ReturnType<typeof setInterval> | null = null

  function clearMusicSleepTimer() {
    if (sleepTimer) {
      clearInterval(sleepTimer)
      sleepTimer = null
    }
  }

  // ── 播放仲裁（playback arbiter）注册 + 互斥让位 ──
  // 规则表见 media-session.ts：music 进入 → tts pause / audio stop。
  // controller 的 pause/stop 自带幂等守卫（与原九处内联守卫同语义）。
  function pauseForTts() {
    if (!musicStore.playing) return
    engine.pause()
    musicStore.setPlaying(false)
    if (musicStore.currentSong) updateMediaSession(musicStore.currentSong, false)
  }

  /** 睡眠到点 / 播完本曲：整停引擎 + store + MediaSession 同步（门面统一出口）。 */
  function stopForSleep() {
    engine.stop()
    musicStore.setPlaying(false)
    updateMediaSession(musicStore.currentSong, false)
  }

  /**
   * 睡眠定时器门面（FooterPlayer 睡眠菜单唯一入口，组件不再自持 interval）：
   * null / 0 = 关闭；-1 = 播完本曲（handleEnded 拦截）；>0 = N 分钟后整停。
   */
  function setSleepTimer(ms: number | null) {
    clearMusicSleepTimer()
    sleepAfterCurrent.value = false
    if (ms === null || ms === 0) {
      sleepRemaining.value = 0
      return
    }
    if (ms === -1) {
      sleepRemaining.value = -1
      sleepAfterCurrent.value = true
      return
    }
    sleepRemaining.value = ms
    sleepTimer = setInterval(() => {
      sleepRemaining.value--
      if (sleepRemaining.value > 0) return
      clearMusicSleepTimer()
      sleepRemaining.value = 0
      stopForSleep()
    }, 60_000)
  }

  registerPlayer('music', {
    isActive: () => !!musicStore.currentSong,
    pause: () => pauseForTts(),
    stop: () => { if (musicStore.currentSong) stopMusic() },
    togglePlay: () => void togglePlay(),
    previousTrack: () => prev(),
    nextTrack: () => next(),
    seekTo: time => seekTo(time),
    nudgeVolume: (delta) => engine.setVolume(Math.min(1, Math.max(0, engine.volume.value + delta))),
  })

  // music 真播（playing 置 true）时其它播放器让位 —— 原 App.vue watch 的等价迁移：
  // 动作改走 arbiter 规则表（audio stop 的守卫 currentEpisode 在 controller 内），
  // 不再跨文件直调 audioPlayer.stop()。pauseOthers 幂等，与播放入口的 requestFocus 重复执行无害。
  watch(() => musicStore.playing, (playing) => {
    if (playing) pauseOthers('music')
  })

  function updateMediaSession(song: MusicSong | null, playing: boolean) {
    if (!('mediaSession' in navigator)) return
    if (!song) {
      navigator.mediaSession.metadata = null
      navigator.mediaSession.playbackState = 'none'
      return
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title || '未知歌曲',
      artist: song.artist || '未知歌手',
      album: song.album || '',
      artwork: song.cover ? [{ src: song.cover, sizes: '500x500' }] : [],
    })
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'
    if (musicStore.duration > 0 && isFinite(musicStore.duration)) {
      navigator.mediaSession.setPositionState({
        duration: musicStore.duration,
        position: Math.min(musicStore.currentTime, musicStore.duration),
        playbackRate: engine.playbackRate.value,
      })
    }
  }

  const engine = useAudioEngine({
    onEnded: () => handleEnded(),
    onTimeUpdate: (time) => musicStore.updateTime(time),
  })

  // 时长同步：audio loadedmetadata 后 engine.duration 更新，同步到 store 供进度条百分比计算
  watch(() => engine.duration.value, (d) => {
    if (d > 0) musicStore.updateDuration(d)
  })
  // P1: duration 变为有效后重新推送 Media Session 位置状态（初次调用时 duration 还是 0）
  watch(() => musicStore.duration, (d) => {
    if (d > 0 && isFinite(d) && musicStore.currentSong) {
      updateMediaSession(musicStore.currentSong, musicStore.playing)
    }
  })

  // 音量持久化：store ↔ engine 双向同步
  engine.setVolume(musicStore.volume)
  watch(() => musicStore.volume, (v) => engine.setVolume(v))
  watch(() => engine.volume.value, (v) => { if (Math.abs(v - musicStore.volume) > 0.01) musicStore.volume = v })

  // ── 冷启动恢复 ──
  // Electron 重启后 store 从 persist 恢复 currentSong / playlist / resumePosition / playMode，
  // 但 audio 元素是全新实例。currentTime 兼容旧持久化数据；清掉 streamUrl 后 togglePlay
  // 会重新取流并 seek 到恢复点。不自动播放（尊重自动播放策略 + 用户预期）。
  if (musicStore.currentSong && !engine.audioElement.value) {
    const restoredPosition = Math.max(musicStore.currentTime, musicStore.resumePosition)
    musicStore.setResumePosition(restoredPosition > 5 ? restoredPosition : 0)
    musicStore.updateTime(restoredPosition)
    musicStore.updateDuration(0)
    // 时长元数据兜底：冷启动恢复态在点播放前也要有总时长（否则进度条/拖动仍不可用）
    if (musicStore.currentSong.duration > 0 && Number.isFinite(musicStore.currentSong.duration))
      musicStore.updateDuration(musicStore.currentSong.duration)
    musicStore.setStreamUrl('')
    musicStore.setPlaying(false)
  }

  async function playSong(song: MusicSong, list?: MusicSong[], options: { resumePosition?: number } = {}) {
    if (song.isCollection) {
      showToast({ title: '请进入合集详情页选择分P', icon: 'warning' })
      return
    }

    // 全新的播放意图：清除 overlay 让位状态（否则 MV 弹窗关闭时会误恢复这首新歌）
    overlayPaused.value = false

    // 互斥 + Media Session 接管：规则表 'music' 行（tts pause / audio stop），
    // 时序与原「入口 tts.pause + store.play 触发 App watch 停 audio」一致（store.play
    // 同步置 playing=true，watch 实际也在入口触发）。
    requestFocus('music')
    musicStore.play(song, list)
    // duration 元数据兜底：部分源/试听流不回 Content-Length（loadedmetadata 拿到
    // NaN/Infinity），engine.duration 恒 0 → 进度条百分比恒 0、拖动 seek 永远算出
    // 0 秒。先用歌曲元数据时长垫底，流的真实时长到达后由 engine watch 覆盖。
    if (song.duration > 0 && Number.isFinite(song.duration))
      musicStore.updateDuration(song.duration)
    if (options.resumePosition && options.resumePosition > 0)
      musicStore.setResumePosition(options.resumePosition)

   // 0. 离线优先：检查本地缓存
   let streamUrl = ''
   let lyricSong: MusicSong = song
    if (downloadStore.isDownloaded(song)) {
      // P1: 验证本地文件确实存在，缓存目录可能被手动清理
      const { isLocalFileIntact, removeDownloadedSong } = await import('@/utils/music-download')
      const intact = await isLocalFileIntact(song).catch(() => false)
      if (intact) {
        streamUrl = getLocalPlayUrl(song) || ''
      } else {
        await removeDownloadedSong(song).catch(() => {})
      }
    }

    // 1. 原源取播放地址（按用户偏好音质）
    const quality = musicStore.preferredQuality
    if (!streamUrl) {
      const adapter = getMusicAdapter(song.source)
      if (adapter) {
        try {
          const url = await adapter.getStreamUrl(song.id, quality)
          if (url) streamUrl = url
        }
        catch {}
      }
    }

    // 2. 本地无缓存 + 原源失败 → 跨源换源兜底
    if (!streamUrl) {
      const fallback = await tryCrossSource(song, quality)
      if (fallback) {
        streamUrl = fallback.url
        lyricSong = fallback.song
        const name = getMusicAdapter(fallback.song.source)?.getDisplayName() || fallback.song.source
        showToast({ title: `已切换到${name}`, icon: 'info' })
      }
    }

    // 3. 仍无地址 → 放弃
    if (!streamUrl) {
      musicStore.setPlaying(false)
      showToast({ title: '无法获取播放地址', icon: 'error' })
      return
    }

    // 4. 播放
    try {
      musicStore.setStreamUrl(streamUrl)
      await engine.loadAudio(streamUrl)
      const started = await engine.play()
      if (!started) {
        musicStore.setStreamUrl('')
        musicStore.setPlaying(false)
        updateMediaSession(song, false)
        showToast({ title: '播放失败，请稍后重试', icon: 'error' })
        return
      }
      // 冷启动恢复：等 metadata 加载完再 seek 到上次播放位置。
      // (先取局部变量:闭包里 options.resumePosition 的窄化会丢失)
      const resumePos = options.resumePosition
      if (resumePos && resumePos > 0)
        nextTick(() => engine.seek(resumePos))
      historyStore.add(song)
      scheduleDataSync()

      // 更新 Media Session 元数据
      updateMediaSession(song, true)
    }
    catch (e: any) {
      showToast({ title: `播放失败: ${e.message || '未知错误'}`, icon: 'error' })
      musicStore.setPlaying(false)
    }

    // 5. 歌词：实际播放源优先，取不到时自动跨源搜索同名歌的歌词
    fetchLyricsWithFallback(lyricSong)
      .then(lyric => musicStore.setLyric(lyric.rawLrc, lyric.translation))
      .catch(() => {})
  }

  async function togglePlay() {
    if (!musicStore.currentSong) return
    activateMediaSession('music')
    // 冷启动恢复态：currentSong 从 persist 恢复，但 audio 无 src → 重新拉流播放
    if (!musicStore.streamUrl || !engine.audioElement.value) {
      musicStore.setStreamUrl('')
      playSong(
        musicStore.currentSong,
        musicStore.playlist.length ? musicStore.playlist : undefined,
        { resumePosition: musicStore.resumePosition },
      )
      return
    }
    if (engine.isPlaying.value) {
      engine.pause()
      musicStore.setPlaying(false)
      updateMediaSession(musicStore.currentSong, false)
    }
    else {
      // 互斥：恢复播放前 TTS 让位（规则表 'music' 行的 tts 列；audio 交给 playing watch）
      yieldTo('music', 'tts')
      const started = await engine.play()
      if (started) {
        musicStore.setPlaying(true)
        updateMediaSession(musicStore.currentSong, true)
      }
      else {
        musicStore.setPlaying(false)
        updateMediaSession(musicStore.currentSong, false)
      }
    }
  }

 function seekTo(time: number) {
   if (!Number.isFinite(time) || time < 0)
     return
   const target = engine.duration.value > 0 ? Math.min(time, engine.duration.value) : time
   engine.seek(target)
   // 手动 seek 立即落恢复点；常规 timeupdate 仍保持 5 秒节流。
   musicStore.setResumePosition(target)
   musicStore.updateTime(target)
    if ('mediaSession' in navigator && musicStore.duration > 0 && isFinite(musicStore.duration)) {
      navigator.mediaSession.setPositionState({
        duration: musicStore.duration,
        position: Math.min(time, musicStore.duration),
        playbackRate: engine.playbackRate.value,
      })
    }
  }

  function stopMusic() {
    deactivateMediaSession('music')
    engine.stop()
    musicStore.setPlaying(false)
    musicStore.currentSong = null
    overlayPaused.value = false
    updateMediaSession(null, false)
  }

  /**
   * 音频 overlay（MV 弹窗等）打开时让位：TTS 最低优先级先暂停，音乐暂停并同步
   * Media Session（与 togglePlay 的 pause 分支语义一致，否则系统媒体浮层状态失真，
   * 且 overlay 期间按媒体键 playPause 会让音乐叠在 overlay 之上）。
   * 返回音乐此前是否在播，供 overlay 关闭时决定是否恢复。
   * overlayPaused 标记让位状态跨 overlay 实例继承（换 MV 卡片是组件重挂载，
   * 前一个实例的让位状态不能丢，否则关闭新实例时音乐不会被恢复）。
   */
  const overlayPaused = ref(false)

  function pauseForOverlay(): boolean {
    yieldTo('music', 'tts')
    if (overlayPaused.value) return true
    if (!engine.isPlaying.value) return false
    overlayPaused.value = true
    engine.pause()
    musicStore.setPlaying(false)
    if (musicStore.currentSong) updateMediaSession(musicStore.currentSong, false)
    return true
  }

  /** 音频 overlay 关闭时恢复播放（TTS 互斥 + Media Session 同步，与 togglePlay 的 play 分支语义一致） */
  async function resumeForOverlay(): Promise<void> {
    if (!overlayPaused.value) return
    overlayPaused.value = false
    yieldTo('music', 'tts')
    const started = await engine.play()
    if (musicStore.currentSong) updateMediaSession(musicStore.currentSong, started)
    if (started) musicStore.setPlaying(true)
  }

  /**
   * 手动换源：在目标源搜同名歌并接管当前播放（保留播放进度）。
   * 队列一致性：用 match 同位替换 playlist 里的原歌——next/prev/removeFromQueue
   * 按 id+source 双字段定位，同位替换后依然成立。currentSong 也换成 match，
   * 源标/下载/MV 入口等 UI 反映实际播放源。
   */
  async function switchToSource(targetSource: string): Promise<'ok' | 'nomatch' | 'same' | 'fail'> {
    const cur = musicStore.currentSong
    if (!cur || cur.isCollection) return 'fail'
    if (cur.source === targetSource) return 'same'
    // 换源 = 用户直接接管播放，清除 overlay 让位状态
    overlayPaused.value = false
    const adapter = getMusicAdapter(targetSource)
    if (!adapter) return 'fail'
    try {
      const songs = await adapter.search(buildSearchKeyword(cur))
      const match = matchSong(songs, cur, targetSource !== 'bilibili')
      if (!match) return 'nomatch'
      const url = await adapter.getStreamUrl(match.id, musicStore.preferredQuality)
      if (!url) return 'fail'

      const pos = musicStore.currentTime
      const idx = musicStore.playlist.findIndex(s => s.id === cur.id && s.source === cur.source)
      if (idx >= 0) musicStore.playlist.splice(idx, 1, match)
      musicStore.play(match)
      musicStore.setStreamUrl(url)
      await engine.loadAudio(url)
      const started = await engine.play()
      if (!started) {
        musicStore.setPlaying(false)
        updateMediaSession(match, false)
        return 'fail'
      }
      musicStore.setPlaying(true)
      if (pos > 3) {
        musicStore.setResumePosition(pos)
        musicStore.updateTime(pos)
        nextTick(() => engine.seek(pos))
      }
      updateMediaSession(match, true)
      historyStore.add(match)
      scheduleDataSync()
      fetchLyricsWithFallback(match)
        .then(lyric => musicStore.setLyric(lyric.rawLrc, lyric.translation))
        .catch(() => {})
      return 'ok'
    }
    catch {
      return 'fail'
    }
  }

  function next() {
    const { currentSong, playlist, playMode } = musicStore
    if (!currentSong || !playlist.length) return
    const idx = playlist.findIndex(s => s.id === currentSong.id && s.source === currentSong.source)
    let nextIdx: number
    if (playMode === 'shuffle') {
      nextIdx = Math.floor(Math.random() * playlist.length)
    }
    else if (playMode === 'repeat-one') {
      nextIdx = idx
    }
    else {
      nextIdx = idx + 1
      if (nextIdx >= playlist.length) nextIdx = 0
    }
    playSong(playlist[nextIdx], playlist)
  }

  function prev() {
    const { currentSong, playlist } = musicStore
    if (!currentSong || !playlist.length) return
    let idx = playlist.findIndex(s => s.id === currentSong.id && s.source === currentSong.source)
    if (idx <= 0) idx = playlist.length - 1
    else idx = idx - 1
    playSong(playlist[idx], playlist)
  }

  /** 「下一首播放」：无当前歌直接播，否则插到当前歌之后 */
  async function playNextInQueue(song: MusicSong) {
    if (!musicStore.currentSong) {
      await playSong(song)
      return
    }
    musicStore.insertAfterCurrent(song)
    showToast({ title: '已在下一首播放', icon: 'success' })
  }

  /**
   * 队列删除：删除正在播的歌时自动接播原位置的新歌（队列为空则停止），
   * 避免删掉当前歌后自动连播意外跳回队首。
   */
  function removeFromQueue(index: number) {
    const song = musicStore.playlist[index]
    if (!song) return
    const cur = musicStore.currentSong
    const isCurrent = !!cur && cur.id === song.id && cur.source === song.source
    musicStore.removeAt(index)
    if (!isCurrent) return
    const nextSong = musicStore.playlist[Math.min(index, musicStore.playlist.length - 1)]
    if (nextSong) void playSong(nextSong, musicStore.playlist)
    else stopMusic()
  }

  function cyclePlayMode() {
    const modes: PlayMode[] = ['sequence', 'repeat-one', 'shuffle']
    const idx = modes.indexOf(musicStore.playMode)
    musicStore.playMode = modes[(idx + 1) % modes.length]
  }

  function handleEnded() {
    const { playMode, currentSong } = musicStore
    // P0-5: 睡眠定时器 "播完本曲" → 停止播放（走门面 stopForSleep 统一出口）
    if (sleepAfterCurrent.value) {
      sleepAfterCurrent.value = false
      stopForSleep()
      return
    }
    if (playMode === 'repeat-one' && currentSong) {
      engine.seek(0)
      engine.play().catch(() => {})
    }
    else {
      next()
    }
  }

  async function loadLyrics(song: MusicSong, force = true) {
    try {
      const lyric = await fetchLyricsWithFallback(song, force)
      musicStore.setLyric(lyric.rawLrc, lyric.translation)
    }
    catch {
      musicStore.setLyric('')
    }
  }

  return {
    engine,
    musicStore,
    favoriteStore,
    historyStore,
    playSong,
    togglePlay,
    seekTo,
    stopMusic,
    pauseForOverlay,
    resumeForOverlay,
    playNextInQueue,
    removeFromQueue,
    switchToSource,
    next,
    prev,
    cyclePlayMode,
    loadLyrics,

    setSleepTimer,
    sleepRemaining,
    pauseForTts,
    stopForSleep,
    desktopLyric,
  }
}

export function useMusicPlayer() {
  if (!instance) instance = createPlayer()
  return instance
}
