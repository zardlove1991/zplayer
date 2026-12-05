import { ref, watch, nextTick } from 'vue'
import { useMusicStore, useMusicFavoriteStore, useMusicHistoryStore, getMusicAdapter, fetchLyricsWithFallback, buildSearchKeyword, matchSong, tryCrossSource, isSameSong, createVolumeController } from '@zplayer/shared/music'
import type { MusicSong, VolumeController } from '@zplayer/shared/music'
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

// 播放请求序号：慢的旧 playSong/switchToSource（跨源兜底要等全源搜索，秒级）
// 不得劫持后续新请求——TV 版同款守卫（2026-10-07 二轮审核回移植）。stopMusic
// 自增使在途请求全部过期。
let playbackRequestSeq = 0

// 跨源兜底已收编 shared tryCrossSource（2026-10 C9）：原竞速漂移版删除，
// 与 mobile 对齐为「并发搜索 + 按优先级顺序选中」。

/**
 * 局域网分享点播解析（useSharePoster 的 music resolver 消费）：与 playSong 取流链对齐，
 * 但跳过本地缓存——手机放不了桌面本地文件。原源 getStreamUrl 失败（VIP/版权受限歌曲
 * 常见）走跨源兜底（shared tryCrossSource，优先级顺序选中），保证「桌面能播的手机就能播」。歌词跟随实际出流的歌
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
    // 整停语义与 stopMusic 一致：使在途的 playSong 全部过期（睡眠到点后，
    // 迟到的兜底结果不得再起播）
    playbackRequestSeq++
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
    nudgeVolume,
    setVolume,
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

  // 音量合成器：user² × 均衡 × fade，apply 写引擎。lastApplied 守卫防反向回写死循环：
  // engine.setVolume 会同步更新 engine.volume ref，反向 watch 必须区分「自己 apply 的
  // 合成值」与「外部改动」（键盘音量快捷键走 engine.setVolume），否则塌缩死循环
  let lastAppliedVolume = -1
  const volumeCtl: VolumeController = createVolumeController((v) => {
    lastAppliedVolume = v
    engine.setVolume(v)
  })
  volumeCtl.setUser(musicStore.volume)
  watch(() => musicStore.volume, v => volumeCtl.setUser(v))
  watch(() => engine.volume.value, (v) => {
    // 只回写「非自己 apply 的值」：键盘快捷键等外部音量改动 → 同步进 store；
    // 自己 apply 的合成值（== lastAppliedVolume）跳过
    if (Math.abs(v - lastAppliedVolume) > 0.005) {
      musicStore.volume = v
      volumeCtl.setUser(v)
    }
  })
  volumeCtl.setNormalize(musicStore.normalizeVolume)
  watch(() => musicStore.normalizeVolume, on => volumeCtl.setNormalize(on))

  /** 外部音量入口必须走 user 因子（musicStore.volume → 控制器合成下发），禁止
   *  engine.setVolume 直写——合成非线性（user²×均衡×fade），引擎空间的输出值
   *  被当作用户音量回写会单调塌缩到 0（审查 F1） */
  function nudgeVolume(delta: number) {
    musicStore.volume = Math.min(1, Math.max(0, musicStore.volume + delta))
  }
  function setVolume(v: number) {
    musicStore.volume = Math.min(1, Math.max(0, v))
  }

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
    const requestId = ++playbackRequestSeq
    if (song.isCollection) {
      showToast({ title: '请进入合集详情页选择分P', icon: 'warning' })
      return
    }

    // 全新的播放意图：清除 overlay 让位状态（否则 MV 弹窗关闭时会误恢复这首新歌）
    overlayPaused.value = false
    // 新播放意图先清上一曲均衡（离线缓存/无 getStreamInfo 的源不经过取流点，终审 6）
    volumeCtl.setTrackGain(undefined, undefined)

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

   // 0. 自带直链优先（本地文件 / WebDAV 等）：没有 adapter 可取流，也绝不能
   //    走跨源搜索——这类 source（如 webdav）本来就不在音乐源注册表里。
   const isDirectUrl = !!song.url
   let streamUrl = song.url || ''
   let lyricSong: MusicSong = song
    if (downloadStore.isDownloaded(song)) {
      // P1: 验证本地文件确实存在，缓存目录可能被手动清理
      const { isLocalFileIntact, removeDownloadedSong } = await import('@/utils/music-download')
      if (requestId !== playbackRequestSeq) return
      const intact = await isLocalFileIntact(song).catch(() => false)
      if (requestId !== playbackRequestSeq) return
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
    }

    // 2. 本地无缓存 + 原源失败 → 跨源换源兜底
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
      // 新曲起播电平 0，engine.play() 成功后 260ms 淡入（直切换歌有「啪」声）
      volumeCtl.cancelFade()
      volumeCtl.fadeTo(0, 0)
      await engine.loadAudio(streamUrl)
      if (requestId !== playbackRequestSeq) return
      const started = await engine.play()
      if (requestId !== playbackRequestSeq) return
      if (!started) {
        musicStore.setStreamUrl('')
        musicStore.setPlaying(false)
        updateMediaSession(song, false)
        showToast({ title: '播放失败，请稍后重试', icon: 'error' })
        return
      }
      volumeCtl.fadeTo(1, 260)
      // 冷启动恢复：等 metadata 加载完再 seek 到上次播放位置。
      // (先取局部变量:闭包里 options.resumePosition 的窄化会丢失)
      const resumePos = options.resumePosition
      if (resumePos && resumePos > 0)
        nextTick(() => engine.seek(resumePos))
      // 直链歌曲（本地/WebDAV）的 URL 带会话 token，写进历史只会留下失效地址
      if (!isDirectUrl) {
        historyStore.add(song)
        scheduleDataSync()
      }

      // 更新 Media Session 元数据
      updateMediaSession(song, true)
    }
    catch (e: any) {
      if (requestId !== playbackRequestSeq) return
      showToast({ title: `播放失败: ${e.message || '未知错误'}`, icon: 'error' })
      musicStore.setPlaying(false)
    }

    // 5. 歌词：实际播放源优先，取不到时自动跨源搜索同名歌的歌词。
    //    直链歌曲（本地/WebDAV）没有可检索的音乐源，不发起搜索；但刮削过的本地文件
    //    会把歌词随 MusicSong 带过来，起播时直接灌进 store（切歌也跟着走）。
    if (!isDirectUrl) {
      fetchLyricsWithFallback(lyricSong)
        .then((lyric) => {
          if (requestId === playbackRequestSeq) musicStore.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
        })
        .catch(() => {})
    }
    else if (song.lyricText || song.lyricYrc) {
      musicStore.setLyric(song.lyricText || '', song.lyricTranslation, song.lyricYrc)
    }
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
      // 暂停：先 180ms 淡出再 pause（直切在部分机型有「噗」声）；UI 立即反馈
      musicStore.setPlaying(false)
      volumeCtl.fadeTo(0, 180, () => engine.pause())
      updateMediaSession(musicStore.currentSong, false)
    }
    else {
      // 互斥：恢复播放前 TTS 让位（规则表 'music' 行的 tts 列；audio 交给 playing watch）
      yieldTo('music', 'tts')
      // 淡出未完时快速续播：新 fade 以 gen 超越旧 fade，取消其 pause 回调
      volumeCtl.cancelFade()
      const started = await engine.play()
      if (started) {
        volumeCtl.fadeTo(1, 260)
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
    playbackRequestSeq++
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
    if (started) {
      // fade 电平可能停在 0（overlay 打开撞上 180ms 淡出窗等时序）：
      // 恢复前先超越旧 fade 再淡入，防「进度在走但没有声音」（审查 F2）
      volumeCtl.cancelFade()
      volumeCtl.fadeTo(1, 260)
      musicStore.setPlaying(true)
    }
  }

  /**
   * 手动换源：在目标源搜同名歌并接管当前播放（保留播放进度）。
   * 队列一致性：用 match 同位替换 playlist 里的原歌——next/prev/removeFromQueue
   * 按 isSameSong（id+source 双字段）定位，同位替换后依然成立。currentSong 也换成 match，
   * 源标/下载/MV 入口等 UI 反映实际播放源。
   */
  async function switchToSource(targetSource: string): Promise<'ok' | 'nomatch' | 'same' | 'fail'> {
    const cur = musicStore.currentSong
    if (!cur || cur.isCollection) return 'fail'
    if (cur.source === targetSource) return 'same'
    const requestId = ++playbackRequestSeq
    // 换源 = 用户直接接管播放，清除 overlay 让位状态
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
        updateMediaSession(match, false)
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
      updateMediaSession(match, true)
      historyStore.add(match)
      scheduleDataSync()
      fetchLyricsWithFallback(match)
        .then((lyric) => {
          if (requestId === playbackRequestSeq) musicStore.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
        })
        .catch(() => {})
      return 'ok'
    }
    catch {
      return 'fail'
    }
  }

  /** 手动下一首/上一首：模式算术在 store（pickNext/prev，与 mobile 同源共享）——
   *  repeat-one 手动切歌进顺序下一首（修复原地踏步）、随机不重摇当前曲（修复
   *  均匀抽样可命中当前曲）、顺序到边界返回 null 不环绕（与 mobile 对齐）。 */
  function next() {
    const song = musicStore.pickNext({ auto: false })
    if (song) void playSong(song, musicStore.playlist)
  }

  function prev() {
    const song = musicStore.prev()
    if (song) void playSong(song, musicStore.playlist)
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
    const isCurrent = !!cur && isSameSong(cur, song)
    musicStore.removeAt(index)
    if (!isCurrent) return
    const nextSong = musicStore.playlist[Math.min(index, musicStore.playlist.length - 1)]
    if (nextSong) void playSong(nextSong, musicStore.playlist)
    else stopMusic()
  }

  function cyclePlayMode() {
    musicStore.cyclePlayMode()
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
      // 单曲循环自然播完：seek(0) 重播，不重新取流（pickNext({auto:true}) 语义
      // 与此等价，但那会走 playSong 全链重解析，这里刻意短路）
      engine.seek(0)
      engine.play().catch(() => {})
      return
    }
    // 连播按模式算术选下一首（随机排除当前曲，与 mobile 同源）；顺序到末尾
    // 返回 null → 干净停止（mobile 同款语义，原环绕回队首行为随收编移除）
    const nextSong = musicStore.pickNext({ auto: true })
    if (nextSong) {
      void playSong(nextSong, musicStore.playlist)
      return
    }
    musicStore.setPlaying(false)
    updateMediaSession(currentSong, false)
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
    playNextInQueue,
    removeFromQueue,
    switchToSource,
    next,
    prev,
    cyclePlayMode,
    loadLyrics,
    nudgeVolume,
    setVolume,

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
