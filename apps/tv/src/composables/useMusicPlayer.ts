import { ref, watch, nextTick } from 'vue'
import { useMusicStore, useMusicFavoriteStore, useMusicHistoryStore, getMusicAdapter, fetchLyricsWithFallback, buildSearchKeyword, matchSong } from '@zplayer/shared/music'
import type { MusicSong, PlayMode } from '@zplayer/shared/music'
import { useAudioEngine } from '@zplayer/app-core/composables/useAudioEngine'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

// 从 desktop useMusicPlayer.ts 裁剪的 TV 版：
// - 保留核心链路：playSong（原源取流 → 跨源竞速兜底 → 播放 → 历史/歌词）、
//   togglePlay/seekTo/next/prev/cyclePlayMode/handleEnded
// - 砍：TTS 互斥、本地下载缓存、桌面歌词窗、MediaSession（WebView 支持有限）、
//   睡眠定时器、webdav 同步 —— 均为 Electron/桌面外围能力
let instance: ReturnType<typeof createPlayer> | null = null

const FALLBACK_PRIORITY = ['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili']
let playbackRequestSeq = 0

async function tryCrossSource(song: MusicSong, quality: import('@zplayer/shared/music').MusicQuality): Promise<{ song: MusicSong, url: string } | null> {
  if (song.isCollection) return null
  if (!song.title) return null
  const keyword = buildSearchKeyword(song)

  const adapters = FALLBACK_PRIORITY
    .map(src => getMusicAdapter(src))
    .filter((ad): ad is NonNullable<typeof ad> => !!ad && ad.source !== song.source)

  if (!adapters.length) return null

  // 竞速模式：所有源同时发起搜索，任一源率先匹配成功 + 拿到播放地址即返回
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

  // 音量持久化：store ↔ engine 双向同步
  engine.setVolume(musicStore.volume)
  watch(() => musicStore.volume, (v) => engine.setVolume(v))
  watch(() => engine.volume.value, (v) => { if (Math.abs(v - musicStore.volume) > 0.01) musicStore.volume = v })

  // ── 冷启动恢复 ──
  // store 从 persist 恢复 currentSong/playlist/resumePosition/playMode，但 audio 是全新实例；
  // currentTime 兼容旧持久化数据，清掉 streamUrl 后 togglePlay 会重新取流并 seek 到恢复点。
  if (musicStore.currentSong && !engine.audioElement.value) {
    const restoredPosition = Math.max(musicStore.currentTime, musicStore.resumePosition)
    musicStore.setResumePosition(restoredPosition > 5 ? restoredPosition : 0)
    musicStore.updateTime(restoredPosition)
    musicStore.updateDuration(0)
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
    musicStore.play(song, list)
    if (options.resumePosition && options.resumePosition > 0)
      musicStore.setResumePosition(options.resumePosition)

    // 1. 原源取播放地址（按用户偏好音质）
    let streamUrl = ''
    let lyricSong: MusicSong = song
    const quality = musicStore.preferredQuality
    const adapter = getMusicAdapter(song.source)
    if (adapter) {
      try {
        const url = await adapter.getStreamUrl(song.id, quality)
        if (requestId !== playbackRequestSeq) return
        if (url) streamUrl = url
      }
      catch {
        if (requestId !== playbackRequestSeq) return
      }
    }

    // 2. 原源失败 → 跨源换源兜底（竞速）
    if (!streamUrl) {
      const fallback = await tryCrossSource(song, quality)
      if (requestId !== playbackRequestSeq) return
      if (fallback) {
        streamUrl = fallback.url
        lyricSong = fallback.song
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
          musicStore.setLyric(lyric.rawLrc, lyric.translation)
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
      engine.pause()
      musicStore.setPlaying(false)
    }
    else {
      const started = await engine.play()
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
      const url = await adapter.getStreamUrl(match.id, musicStore.preferredQuality)
      if (requestId !== playbackRequestSeq) return 'fail'
      if (!url) return 'fail'

      const pos = musicStore.currentTime
      const idx = musicStore.playlist.findIndex(s => s.id === cur.id && s.source === cur.source)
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
            musicStore.setLyric(lyric.rawLrc, lyric.translation)
          }
        })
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

  function cyclePlayMode() {
    const modes: PlayMode[] = ['sequence', 'repeat-one', 'shuffle']
    const idx = modes.indexOf(musicStore.playMode)
    musicStore.playMode = modes[(idx + 1) % modes.length]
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
    const isCurrent = !!cur && cur.id === song.id && cur.source === song.source
    musicStore.removeAt(index)
    if (!isCurrent) return

    const nextSong = musicStore.playlist[Math.min(index, musicStore.playlist.length - 1)]
    if (nextSong) void playSong(nextSong, musicStore.playlist)
    else stopMusic()
  }

  function handleEnded() {
    const { playMode, currentSong } = musicStore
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
