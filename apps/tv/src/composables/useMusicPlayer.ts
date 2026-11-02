import { ref, watch, nextTick } from 'vue'
import { useMusicStore, useMusicFavoriteStore, useMusicHistoryStore, getMusicAdapter, fetchLyricsWithFallback, buildSearchKeyword, matchSong, tryCrossSource, isSameSong, createVolumeController } from '@zplayer/shared/music'
import type { MusicSong, VolumeController } from '@zplayer/shared/music'
import { useAudioEngine } from '@zplayer/app-core/composables/useAudioEngine'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

// 从 desktop useMusicPlayer.ts 裁剪的 TV 版：
// - 保留核心链路：playSong（原源取流 → 跨源兜底 → 播放 → 历史/歌词）、
//   togglePlay/seekTo/next/prev/cyclePlayMode/handleEnded
// - 砍：TTS 互斥、本地下载缓存、桌面歌词窗、MediaSession（WebView 支持有限）、
//   睡眠定时器、webdav 同步 —— 均为 Electron/桌面外围能力
// 跨源兜底已收编 shared tryCrossSource（2026-10 C9）：原竞速漂移版删除，
// 与 mobile 对齐为「并发搜索 + 按优先级顺序选中」；next/prev 走 store
// pickNext/prev（修复随机重摇当前曲、repeat-one 手动切歌原地踏步两 bug）。
let instance: ReturnType<typeof createPlayer> | null = null

let playbackRequestSeq = 0

function createPlayer() {
  const musicStore = useMusicStore()
  const favoriteStore = useMusicFavoriteStore()
  const historyStore = useMusicHistoryStore()

  const engine = useAudioEngine({
    onEnded: () => handleEnded(),
    onTimeUpdate: (time) => musicStore.updateTime(time),
  })

  // 时长同步：audio loadedmetadata 后 engine.duration 更新，同步到 store 供进度条计算
  watch(() => engine.duration.value, (d) => {
    if (d > 0) musicStore.updateDuration(d)
  })

  // 音量合成器：user² × 均衡 × fade，apply 写引擎。lastApplied 守卫防反向回写死循环：
  // engine.setVolume 会同步更新 engine.volume ref，反向 watch 必须区分「自己 apply 的
  // 合成值」与「外部改动」，否则塌缩死循环
  let lastAppliedVolume = -1
  const volumeCtl: VolumeController = createVolumeController((v) => {
    lastAppliedVolume = v
    engine.setVolume(v)
  })
  volumeCtl.setUser(musicStore.volume)
  watch(() => musicStore.volume, v => volumeCtl.setUser(v))
  watch(() => engine.volume.value, (v) => {
    if (Math.abs(v - lastAppliedVolume) > 0.005) {
      musicStore.volume = v
      volumeCtl.setUser(v)
    }
  })
  volumeCtl.setNormalize(musicStore.normalizeVolume)
  watch(() => musicStore.normalizeVolume, on => volumeCtl.setNormalize(on))

  // ── 冷启动恢复 ──
  // store 从 persist 恢复 currentSong/playlist/resumePosition/playMode，但 audio 是全新实例；
  // currentTime 兼容旧持久化数据，清掉 streamUrl 后 togglePlay 会重新取流并 seek 到恢复点。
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

  // MV 等视频弹窗打开时记录音乐是否让位，关闭后只恢复真正被暂停的音乐。
  const overlayPaused = ref(false)

  async function playSong(song: MusicSong, list?: MusicSong[], options: { resumePosition?: number } = {}) {
    const requestId = ++playbackRequestSeq
    if (song.isCollection) {
      showToast({ title: '请进入合集详情页选择分P', icon: 'warning' })
      return
    }
    overlayPaused.value = false
    // 新播放意图先清上一曲均衡（离线缓存/无 getStreamInfo 的源不经过取流点，终审 6）
    volumeCtl.setTrackGain(undefined, undefined)
    musicStore.play(song, list)
    // duration 元数据兜底：部分源/试听流不回 Content-Length（loadedmetadata 拿到
    // NaN/Infinity），engine.duration 恒 0 → 进度条百分比恒 0、拖动 seek 永远算出
    // 0 秒。先用歌曲元数据时长垫底，流的真实时长到达后由 engine watch 覆盖。
    if (song.duration > 0 && Number.isFinite(song.duration))
      musicStore.updateDuration(song.duration)
    if (options.resumePosition && options.resumePosition > 0)
      musicStore.setResumePosition(options.resumePosition)

    // 1. 原源取播放地址（按用户偏好音质）
    let streamUrl = ''
    let lyricSong: MusicSong = song
    const quality = musicStore.preferredQuality
    const adapter = getMusicAdapter(song.source)
    if (adapter) {
      try {
        if (adapter.getStreamInfo) {
          const info = await adapter.getStreamInfo(song.id, quality)
          if (requestId !== playbackRequestSeq) return
          if (info?.url) {
            streamUrl = info.url
            volumeCtl.setTrackGain(info.gain, info.peak)
          }
        }
        else {
          const url = await adapter.getStreamUrl(song.id, quality)
          if (requestId !== playbackRequestSeq) return
          if (url) streamUrl = url
        }
      }
      catch {
        if (requestId !== playbackRequestSeq) return
      }
    }

    // 2. 原源失败 → 跨源换源兜底
    if (!streamUrl) {
      const fallback = await tryCrossSource(song, quality)
      if (requestId !== playbackRequestSeq) return
      if (fallback) {
        streamUrl = fallback.url
        lyricSong = fallback.song
        // 兜底源带均衡元数据时透传（netease 兜底）；不带时传 undefined 重置
        volumeCtl.setTrackGain(fallback.gainInfo?.gain, fallback.gainInfo?.peak)
        const name = getMusicAdapter(fallback.song.source)?.getDisplayName() || fallback.song.source
        showToast({ title: `已切换到${name}`, icon: 'info' })
      }
    }

    // 3. 仍无地址 → 放弃
    if (!streamUrl) {
      if (requestId !== playbackRequestSeq) return
      musicStore.setPlaying(false)
      showToast({ title: '无法获取播放地址', icon: 'error' })
      return
    }

    // 4. 播放
    try {
      musicStore.setStreamUrl(streamUrl)
      // 新曲起播电平 0，engine.play() 成功后 260ms 淡入
      volumeCtl.cancelFade()
      volumeCtl.fadeTo(0, 0)
      await engine.loadAudio(streamUrl)
      if (requestId !== playbackRequestSeq) return
      const started = await engine.play()
      if (requestId !== playbackRequestSeq) return
      if (!started) {
        musicStore.setStreamUrl('')
        musicStore.setPlaying(false)
        showToast({ title: '播放失败，请稍后重试', icon: 'error' })
        return
      }
      volumeCtl.fadeTo(1, 260)
      // 冷启动恢复：seek 到上次播放位置
      // (先取局部变量:闭包里 options.resumePosition 的窄化会丢失)
      const resumePos = options.resumePosition
      if (resumePos && resumePos > 0)
        nextTick(() => engine.seek(resumePos))
      historyStore.add(song)
    }
    catch (e: any) {
      if (requestId !== playbackRequestSeq) return
      showToast({ title: `播放失败: ${e.message || '未知错误'}`, icon: 'error' })
      musicStore.setPlaying(false)
    }

    // 5. 歌词：实际播放源优先，取不到时自动跨源搜索同名歌的歌词
    fetchLyricsWithFallback(lyricSong)
      .then(lyric => {
        if (requestId === playbackRequestSeq) {
          musicStore.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
        }
      })
      .catch(() => {})
  }

  async function togglePlay() {
    if (!musicStore.currentSong) return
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
      // 暂停：先 180ms 淡出再 pause（直切在部分机型有「噗」声）；UI 立即反馈
      musicStore.setPlaying(false)
      volumeCtl.fadeTo(0, 180, () => engine.pause())
    }
    else {
      // 淡出未完时快速续播：新 fade 以 gen 超越旧 fade，取消其 pause 回调
      volumeCtl.cancelFade()
      const started = await engine.play()
      if (started)
        volumeCtl.fadeTo(1, 260)
      musicStore.setPlaying(started)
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
  }

  function stopMusic() {
    playbackRequestSeq++
    engine.stop()
    musicStore.setPlaying(false)
    musicStore.currentSong = null
    overlayPaused.value = false
  }

  function pauseForOverlay(): boolean {
    if (overlayPaused.value) return true
    if (!engine.isPlaying.value) return false
    overlayPaused.value = true
    engine.pause()
    musicStore.setPlaying(false)
    return true
  }

  async function resumeForOverlay(): Promise<void> {
    if (!overlayPaused.value) return
    overlayPaused.value = false
    const started = await engine.play()
    musicStore.setPlaying(started)
  }

  async function switchToSource(targetSource: string): Promise<'ok' | 'nomatch' | 'same' | 'fail'> {
    const cur = musicStore.currentSong
    if (!cur || cur.isCollection) return 'fail'
    if (cur.source === targetSource) return 'same'
    const requestId = ++playbackRequestSeq
    overlayPaused.value = false

    const adapter = getMusicAdapter(targetSource)
    if (!adapter) return 'fail'
    try {
      const songs = await adapter.search(buildSearchKeyword(cur))
      if (requestId !== playbackRequestSeq) return 'fail'
      const match = matchSong(songs, cur, targetSource !== 'bilibili')
      if (!match) return 'nomatch'
      // gain 写入必须在 requestId 守卫之后：过期请求的解析不得覆盖新曲元数据（终审 5）
      let url = ''
      if (adapter.getStreamInfo) {
        const info = await adapter.getStreamInfo(match.id, musicStore.preferredQuality)
        if (requestId !== playbackRequestSeq) return 'fail'
        url = info?.url || ''
        volumeCtl.setTrackGain(info?.gain, info?.peak)
      }
      else {
        url = await adapter.getStreamUrl(match.id, musicStore.preferredQuality)
        if (requestId !== playbackRequestSeq) return 'fail'
        volumeCtl.setTrackGain(undefined, undefined) // 无 getStreamInfo 的源：清上一曲残留（终审 6）
      }
      if (!url) return 'fail'
      // 暂停态换源时 fade 电平可能停在 0；在途 pause 淡出回调也不得打向新流（终审 7）
      volumeCtl.cancelFade()

      const pos = musicStore.currentTime
      const idx = musicStore.playlist.findIndex(s => isSameSong(s, cur))
      if (idx >= 0) musicStore.playlist.splice(idx, 1, match)
      musicStore.play(match)
      musicStore.setStreamUrl(url)
      await engine.loadAudio(url)
      if (requestId !== playbackRequestSeq) return 'fail'
      const started = await engine.play()
      if (requestId !== playbackRequestSeq) return 'fail'
      if (!started) {
        musicStore.setPlaying(false)
        return 'fail'
      }
      // 暂停态换源时 fade 电平可能停在 0：恢复电平再淡入，防静音播放（审查 F2）
      volumeCtl.cancelFade()
      volumeCtl.fadeTo(1, 260)
      musicStore.setPlaying(true)
      if (pos > 3) {
        musicStore.setResumePosition(pos)
        musicStore.updateTime(pos)
        nextTick(() => engine.seek(pos))
      }
      historyStore.add(match)
      fetchLyricsWithFallback(match)
        .then(lyric => {
          if (requestId === playbackRequestSeq) {
            musicStore.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
          }
        })
        .catch(() => {})
      return 'ok'
    }
    catch {
      return 'fail'
    }
  }

  /** 手动下一首/上一首：模式算术在 store（pickNext/prev，与 desktop/mobile 同源）——
   *  repeat-one 手动切歌进顺序下一首、随机不重摇当前曲、顺序到边界不环绕。 */
  function next() {
    const song = musicStore.pickNext({ auto: false })
    if (song) void playSong(song, musicStore.playlist)
  }

  function prev() {
    const song = musicStore.prev()
    if (song) void playSong(song, musicStore.playlist)
  }

  function cyclePlayMode() {
    musicStore.cyclePlayMode()
  }

  async function playNextInQueue(song: MusicSong) {
    if (!musicStore.currentSong) {
      await playSong(song)
      return
    }
    musicStore.insertAfterCurrent(song)
    showToast({ title: '已在下一首播放', icon: 'success' })
  }

  function removeFromQueue(index: number) {
    const song = musicStore.playlist[index]
    if (!song) return
    const cur = musicStore.currentSong
    const isCurrent = !!cur && isSameSong(cur, song)
    musicStore.removeAt(index)
    if (!isCurrent) return

    const nextSong = musicStore.playlist[Math.min(index, musicStore.playlist.length - 1)]
    if (nextSong) void playSong(nextSong, musicStore.playlist)
    else stopMusic()
  }

  function handleEnded() {
    const { playMode, currentSong } = musicStore
    if (playMode === 'repeat-one' && currentSong) {
      // 单曲循环自然播完：seek(0) 重播，不重新取流
      engine.seek(0)
      engine.play().catch(() => {})
      return
    }
    // 连播按模式算术选下一首；顺序到末尾返回 null → 干净停止（mobile 同款语义）
    const nextSong = musicStore.pickNext({ auto: true })
    if (nextSong) {
      void playSong(nextSong, musicStore.playlist)
      return
    }
    musicStore.setPlaying(false)
  }

  async function loadLyrics(song: MusicSong, force = true) {
    try {
      const lyric = await fetchLyricsWithFallback(song, force)
      musicStore.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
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
    switchToSource,
    playNextInQueue,
    removeFromQueue,
    next,
    prev,
    cyclePlayMode,
    loadLyrics,
  }
}

export function useMusicPlayer() {
  if (!instance) instance = createPlayer()
  return instance
}
