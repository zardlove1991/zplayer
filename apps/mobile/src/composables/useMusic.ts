import type { MusicSong } from '@zplayer/shared/music'
import { buildSearchKeyword, createVolumeController, crossSourceSearchPage, fetchLyricsWithFallback, getMusicAdapter, isSameSong, matchSong, PLAY_MODE_LABEL, tryCrossSource, useMusicHistoryStore , useMusicStore  } from '@zplayer/shared/music'
import type { VolumeController } from '@zplayer/shared/music'


import { ref } from 'vue'
import { useMusicDownloadStore } from '@/stores/music-download'
import { getLocalPlayUrl } from '@/utils/music-download'
import { scheduleDataSync } from '@/utils/webdav'
import { stopAudioPlayback } from './useAudioPlayer'

let innerAudio: UniApp.InnerAudioContext | null = null
/** 音量三因子合成器（user 恒 1——mobile 页内无音量条，走系统音量；服务均衡 + 淡入淡出） */
let volumeCtl: VolumeController | null = null
/** 音量写入是否可用：个别 APP webview 不支持 InnerAudioContext.volume，首次失败后跳过 */
let volumeWorks = true

function ensureVolumeCtl(): VolumeController {
  if (!volumeCtl) {
    volumeCtl = createVolumeController((v) => {
      if (!innerAudio || !volumeWorks) return
      try {
        innerAudio.volume = v
      }
      catch {
        volumeWorks = false // 不支持则静默放弃（淡入淡出退化为直切，不破坏播放）
      }
    })
  }
  return volumeCtl
}
// 播放请求序号：慢的旧 loadAndPlay（跨源兜底要等全源搜索，秒级）不得劫持后续
// 新歌——desktop/TV 版同款守卫（2026-10 C9 遗留项移植）。stopMusic/睡眠到点自增
// 使在途请求全部过期。
let playbackRequestSeq = 0
/** 模块级睡眠定时器状态（跨 useMusic 实例共享） */
const sleepAfterCurrent = ref(false)
let sleepTimerId: ReturnType<typeof setTimeout> | null = null
const sleepRemaining = ref(0)
/** 倍速状态（ref → 让模板 computed 可追踪） */
const currentRate = ref(1)
/** 播放倍速档位（播放页倍速选单与循环切换共用） */
export const MUSIC_RATES = [0.75, 1, 1.25, 1.5, 2]

/**
 * overlay（MV 页等）让位标记：MV 页打开时暂停音乐，关闭/卸载时据此恢复。
 * 放模块级——MV 页与播放页是不同组件实例，但共享同一个音频引擎状态。
 * loadAndPlay / stopMusic 作为全新播放意图会重置它。
 */
let overlayPaused = false

/**
 * overlay 打开时让位：暂停音乐。返回音乐此前是否在播（供 overlay 关闭时判断）。
 * 幂等：已在让位状态（如 MV 页间跳转）返回 true 但不重复暂停。
 */
function pauseForOverlay(): boolean {
  const store = useMusicStore()
  if (overlayPaused) return true
  if (!store.playing) return false
  const audio = innerAudio
  if (audio && audio.src) audio.pause()
  store.setPlaying(false)
  overlayPaused = true
  return true
}

/** overlay 关闭时恢复播放（幂等：没有让位中的音乐则不动） */
function resumeForOverlay(): void {
  if (!overlayPaused) return
  overlayPaused = false
  const store = useMusicStore()
  const audio = innerAudio
  if (audio && (audio.src || lastSrc)) {
    // fade 电平可能停在 0（暂停淡出完成/被让位打断）：恢复前先超越旧 fade
    // 再淡入，防「进度在走但没有声音」（审查 F2）
    ensureVolumeCtl().cancelFade()
    ensureVolumeCtl().fadeTo(1, 260)
    audio.play()
    store.setPlaying(true)
  }
}

function proxyAudioUrl(url: string): string {
  // #ifdef H5
  if (url.startsWith('http://') || url.startsWith('https://')) {
    // Audio stream also needs proxy to bypass CORS in H5.
    // 与 http.ts 的 proxyUrl 保持一致：encodeURIComponent 编码，
    // 否则 URL 里的 ?&# 等字符会被浏览器/proxy 当成 query 或截断。
    if (!url.includes('localhost') && !url.includes('127.0.0.1'))
      return `/__proxy/${encodeURIComponent(url)}`
  }
  // #endif
  // file://（离线下载）/ 其他协议 / 非 H5 平台：原样返回
  return url
}

/**
 * 统一的「加载并播放一首歌」入口。
 *
 * 手动点歌 / 手动上下曲 / 播放结束自动连播均经此路径，保证：
 * - streamUrl 拉取 + audio 控制只有一份逻辑
 * - store.pickNext 仅做指针/模式计算，不隐式触发 play 副作用
 *
 * 原源取不到播放地址（VIP / 版权 / 接口失效）时，自动跨源搜索同名歌曲兜底：
 * - 命中后用新源的播放地址继续播，currentSong 保持原歌不变（只换播放地址 + 歌词源），
 *   这样上一首/下一首与播放列表不会被换源打乱
 * - toast 提示「已切换到 XX 源」
 *
 * 返回是否成功开始播放——失败时不会写入「最近播放」，避免污染历史。
 */
async function loadAndPlay(song: MusicSong, list?: MusicSong[]): Promise<boolean> {
  // 合集项（B 站一个 BV 含多个分P）不可直接播放：
  // 1. id 是 bvid，没有 cid → playurl 取不到正确音频
  // 2. 标题/封面是合集级别，播放 UI 与实际播放内容不符
  // 调用方应先进入合集详情页把分P 拆出来再传 id="bvid:cid" 进来。
  if (song.isCollection) {
    uni.showToast({ title: '请进入合集详情页选择分P', icon: 'none' })
    return false
  }
  const requestId = ++playbackRequestSeq

  // 全新的播放意图：清除 overlay 让位状态（否则 MV 页返回时会误恢复这首新歌）
  overlayPaused = false
  // 新播放意图先清上一曲均衡（离线缓存/无 getStreamInfo 的源不经过取流点，终审 6）
  ensureVolumeCtl().setTrackGain(undefined, undefined)

  // 三方互斥（music → audio 方向）：音乐起播前停掉音频节目播放。
  // audio 侧起播时会调 stopMusic（audio → music 方向），两侧对称。
  stopAudioPlayback()

  const store = useMusicStore()
  store.play(song, list) // 切指针 + 重置进度/歌词
  isChangingSong = true // 切歌窗口开始：丢弃旧音频残留的 onTimeUpdate

  // 销毁旧 InnerAudioContext 强制完全重置：stop + 换 src 在某些 APP 平台上
  // 仍残留旧的 startTime / currentTime（特别是用户先拖动 seekTo 再切歌的场景），
  // 导致新歌从上一次拖动位置开始播。直接 destroy + create 拿到干净实例绕开。
  // H5 走 HTMLAudioElement 的 currentTime setter，不受此问题影响。
  destroyAudio()
  const audio = ensureAudio()

  // 0. 离线优先：已下载到本地的歌直接用本地 file:// URL，跳过网络 + 跨源。
  // 完整性校验（对齐 desktop）：meta 在、音频文件可能已被系统清理工具删掉——
  // 直接播损坏路径会 onError「播放失败」且跳过原源/跨源兜底；校验失败即删记录回落在线源。
  let streamUrl = ''
  let lyricSong: MusicSong = song
  const musicDownloadStore = useMusicDownloadStore()
  if (musicDownloadStore.isDownloaded(song)) {
    const { isLocalFileIntact, removeDownloadedSong } = await import('@/utils/music-download')
    if (requestId !== playbackRequestSeq) return false
    const intact = await isLocalFileIntact(song).catch(() => false)
    if (requestId !== playbackRequestSeq) return false
    if (intact) {
      streamUrl = getLocalPlayUrl(song) || ''
    }
    else {
      await removeDownloadedSong(song).catch(() => {})
    }
  }

  if (!streamUrl) {
    // 1. 原源取播放地址
    const adapter = getMusicAdapter(song.source)
    if (adapter) {
      try {
        if (adapter.getStreamInfo) {
          const info = await adapter.getStreamInfo(song.id, store.preferredQuality)
          if (requestId !== playbackRequestSeq) return false
          if (info?.url) {
            streamUrl = info.url
            ensureVolumeCtl().setTrackGain(info.gain, info.peak)
          }
        }
        else {
          const url = await adapter.getStreamUrl(song.id, store.preferredQuality)
          if (requestId !== playbackRequestSeq) return false
          if (url) streamUrl = url
        }
      }
      catch {
        if (requestId !== playbackRequestSeq) return false
      }
    }
    else {
      console.warn('[music] 原音乐源缺失，尝试跨源换源', { source: song.source, title: song.title })
    }

    // 2. 原源失败 → 跨源换源兜底
    if (!streamUrl) {
      const fallback = await tryCrossSource(song, store.preferredQuality)
      if (requestId !== playbackRequestSeq) return false
      if (fallback) {
        streamUrl = fallback.url
        lyricSong = fallback.song
        // 兜底源带均衡元数据时透传（netease 兜底）；不带时传 undefined 重置
        ensureVolumeCtl().setTrackGain(fallback.gainInfo?.gain, fallback.gainInfo?.peak)
        const name = getMusicAdapter(fallback.song.source)?.getDisplayName() || fallback.song.source
        uni.showToast({ title: `已切换到${name}`, icon: 'none' })
      }
    }
  }

  // 3. 仍无地址 → 放弃
  if (!streamUrl) {
    isChangingSong = false // 取不到地址也要解锁，否则后续 onTimeUpdate 全被吞
    store.setPlaying(false)
    uni.showToast({ title: '无法获取播放地址', icon: 'none' })
    return false
  }

  // 4. 播放（currentSong 保持原歌，只换播放地址）
  const proxied = proxyAudioUrl(streamUrl)
  store.setStreamUrl(proxied)
  // 控制器就位：同步均衡开关 + 新曲起播电平 0（play 后淡入）
  const ctl = ensureVolumeCtl()
  ctl.setNormalize(store.normalizeVolume)
  ctl.cancelFade()
  ctl.fadeTo(0, 0) // 新曲起播电平 0，play 后淡入
  // #ifndef H5
  // 必须在 audio.src 之前设 startTime：iOS AVAudioPlayer / Android MediaPlayer
  // 的 uni-app 桥在 src 赋值时就锁定 startTime，src 之后赋的 startTime 会被忽略，
  // 新歌会从上一次 seekTo 残留的偏移开始播（H5 走 currentTime setter 不受影响）。
  // 参考 seekTo 里 startTime 设在 src 之前且能正常拖动——那个顺序才生效。
  audio.startTime = 0
  // #endif
  audio.src = proxied
  lastSrc = proxied
  isChangingSong = false // 解锁切歌窗口，让新音频的 onTimeUpdate 正常写 currentTime
  audio.play()
  ctl.fadeTo(1, 260) // 新曲 260ms 淡入（gen 超越旧 fade，取消其 pause 回调）
  // 只有成功拿到播放地址才写入最近播放
  useMusicHistoryStore().add(song)
  scheduleDataSync()

  // 5. 歌词：实际播放源优先，取不到时自动跨源搜索同名歌的歌词
  fetchLyricsWithFallback(lyricSong)
    .then((lyric) => {
      // 迟到歌词不得覆盖新歌界面（desktop 版同点位守卫）
      if (requestId === playbackRequestSeq) store.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
    })
    .catch(() => {})

  return true
}

// 跨源换源 tryCrossSource 已收编 shared（@zplayer/shared/music，2026-10 C9）——
// 并发搜索 + 按 FALLBACK_PRIORITY 顺序选中（本端原实现即该语义，desktop/TV 的
// 竞速漂移版随之消除）。loadAndPlay / switchToSource 直接消费 shared 版。


/** 上次播放时记录的 src，供 APP 端 seekTo (stop+play) 时复用。
 *  不能直接用 audio.src：stop() 后某些版本 src 会被清空，stop+play 路径会丢地址 */
let lastSrc = ''

/** 切歌窗口标记。loadAndPlay 期间（store.play → 新 audio.play()）为 true，
 *  旧音频残留的 onTimeUpdate 会被丢弃，避免把 currentTime 拉回旧歌的拖动位置
 *  （再被 persist 写进 localStorage，造成"新歌在旧歌拖动位置"的假象）。
 *  必须在 audio.play() 之前清回 false，让新音频的 onTimeUpdate 正常写 currentTime。 */
let isChangingSong = false

function ensureAudio(): UniApp.InnerAudioContext {
  if (!innerAudio) {
    const ctx = uni.createInnerAudioContext()
    const store = useMusicStore()
    // 事件守卫：只处理「当前活跃实例」的事件。APP 端对播放中的实例 destroy 后，
    // 原生侧 onTimeUpdate 仍会按 ~200ms 节拍残留回调，此时模块级 innerAudio 已置
    // null（stopMusic）或指向新实例（切歌）——旧实例事件必须整体丢弃，
    // 否则读 innerAudio!.currentTime 抛 TypeError 且每次回调刷屏报错。
    const isLive = () => innerAudio === ctx
    ctx.onTimeUpdate(() => {
      // 切歌窗口内旧音频残留的 onTimeUpdate 直接丢弃（详见 isChangingSong 注释）
      if (isChangingSong || !isLive()) return
      store.updateTime(ctx.currentTime)
    })
    ctx.onEnded(() => {
      // 切歌窗口内 audio.stop() 在某些平台会误触发 onEnded，
      // 此时 currentSong 已经被 store.play 改成新歌，pickNext 会选到"新歌的下一首"，
      // 导致嵌套 loadAndPlay，用户点 B 实际听到 C。守门直接忽略。
      if (isChangingSong || !isLive()) return
      store.setPlaying(false)
      // 睡眠定时器「播完本曲」→ 停止播放，不连播下一首
      if (sleepAfterCurrent.value) {
        sleepAfterCurrent.value = false
        store.stop()
        return
      }
      // 分钟定时器到期 → 停止
      if (sleepRemaining.value <= 0 && sleepTimerId !== null) {
        clearTimeout(sleepTimerId)
        sleepTimerId = null
        store.stop()
        return
      }
      // 按当前播放模式选下一首（顺序 / 单曲循环 / 随机）；与手动下一首走同一 loadAndPlay
      const nextSong = store.pickNext({ auto: true })
      if (nextSong)
        loadAndPlay(nextSong)
    })
    ctx.onError((err: any) => {
      // 切歌窗口内 destroy 旧音频可能触发残留的 onError，吞掉避免误弹"播放失败"
      if (isChangingSong || !isLive()) return
      store.setPlaying(false)
      console.error('[music] audio error', err)
      uni.showToast({ title: '播放失败', icon: 'none' })
    })
    ctx.onPlay(() => {
      if (!isLive()) return
      store.setPlaying(true)
      // 播起来后清掉 startTime，避免影响下一次切歌（startTime 是 play() 时读取的一次性偏移）
      // #ifndef H5
      ctx.startTime = 0
      // #endif
      // 恢复倍速：destroyAudio 后新建的 context 默认 1x，需要重新应用用户设定的倍速
      ctx.playbackRate = currentRate.value
    })
    ctx.onPause(() => {
      if (isLive()) store.setPlaying(false)
    })
    ctx.onCanplay(() => {
      if (isLive()) store.updateDuration(ctx.duration)
    })
    innerAudio = ctx
  }
  return innerAudio
}

/** 销毁当前 InnerAudioContext 实例。用于切歌时强制重置所有内部状态
 *  （startTime / currentTime / 内部缓冲），绕开某些 APP 平台 stop + 换 src
 *  仍残留旧值的问题。H5 走 HTMLAudioElement，currentTime 是真 setter，不受影响。 */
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
  if (volumeCtl) {
    volumeCtl.dispose()
    volumeCtl = null
  }
}

export function useMusic() {
  const musicStore = useMusicStore()

  /**
   * 对外播放入口，委托模块级 loadAndPlay。
   * 保留可选 list 参数，兼容搜索页/我的页「带队列播放」调用。
   * 返回是否成功开始播放，调用方可据此决定是否跳转播放器。
   */
  async function playSong(song: MusicSong, list?: MusicSong[]): Promise<boolean> {
    return loadAndPlay(song, list)
  }

  /**
   * 手动换源：在目标源搜同名歌并接管当前播放（镜像桌面端 useMusicPlayer.switchToSource）。
   * 队列一致性：用 match 同位替换 playlist 里的原歌——pickNext/prev 按 id+source
   * 双字段定位，同位替换后依然成立；currentSong 换成 match，UI 反映实际播放源。
   * 返回结果供 UI 提示：ok / nomatch / same / fail。
   */
  async function switchToSource(targetSource: string): Promise<'ok' | 'nomatch' | 'same' | 'fail'> {
    const cur = musicStore.currentSong
    if (!cur || cur.isCollection) return 'fail'
    if (cur.source === targetSource) return 'same'
    // 换源搜索是秒级慢操作：等待中点了别的歌时，本请求过期返回 fail 不打扰
    // （desktop/TV 同款守卫；内部 loadAndPlay(match) 会二次自增 seq，迟到即被拒）
    const requestId = ++playbackRequestSeq
    // 换源 = 用户直接接管播放，清除 overlay 让位状态
    overlayPaused = false
    const adapter = getMusicAdapter(targetSource)
    if (!adapter) return 'fail'
    try {
      const songs = await adapter.search(buildSearchKeyword(cur))
      if (requestId !== playbackRequestSeq) return 'fail'
      const match = matchSong(songs, cur, targetSource !== 'bilibili')
      if (!match) return 'nomatch'
      const pos = musicStore.currentTime
      const idx = musicStore.playlist.findIndex(s => isSameSong(s, cur))
      if (idx >= 0) musicStore.playlist.splice(idx, 1, match)
      const ok = await loadAndPlay(match)
      if (!ok) return 'fail'
      // 尽量恢复进度：loadAndPlay 完成时音频已起播，H5 走 currentTime、APP 走 stop+startTime+play
      if (pos > 3) {
        setTimeout(() => {
          try { seekTo(pos) } catch {}
        }, 600)
      }
      return 'ok'
    }
    catch {
      return 'fail'
    }
  }

  /** 循环切换播放模式并 toast 提示当前模式 */
  function cyclePlayMode() {
    const mode = musicStore.cyclePlayMode()
    uni.showToast({ title: PLAY_MODE_LABEL[mode], icon: 'none' })
  }

  /** 停止播放 + 销毁音频实例 + 清空 store（MiniPlayer 关闭按钮） */
  function stopMusic() {
    playbackRequestSeq++ // 整停语义：使在途 loadAndPlay 的 requestId 全部过期
    volumeCtl?.cancelFade() // 淡出回调里的 pause/淡入不再打向已销毁的音频
    destroyAudio()
    innerAudio = null
    lastSrc = ''
    overlayPaused = false
    musicStore.stop()
  }

 /** 播放倍速：选单直接跳档，cycleMusicRate 按档位循环 */
 function cycleMusicRate() {
   const audio = ensureAudio()
    let idx = MUSIC_RATES.indexOf(currentRate.value)
    if (idx < 0) idx = 1
    const rate = MUSIC_RATES[(idx + 1) % MUSIC_RATES.length]
    audio.playbackRate = rate
    currentRate.value = rate
    uni.showToast({ title: `${rate  }x`, icon: 'none' })
 }

 /** 直接设置倍速（不弹 toast，由调用方决定反馈方式） */
 function setMusicRate(rate: number) {
   if (!MUSIC_RATES.includes(rate)) return
   ensureAudio().playbackRate = rate
   currentRate.value = rate
 }

 /** 当前倍速标签 */
 function getMusicRate(): number {
    return currentRate.value
 }

  /**
   * 睡眠定时器
   * minutes = 0 → 取消
   * minutes = -1 → 播完本曲后停
   * minutes > 0 → N 分钟后停
   */
 function setSleepTimer(minutes: number) {
   // 清旧
   if (sleepTimerId) { clearTimeout(sleepTimerId); sleepTimerId = null }
    sleepAfterCurrent.value = false
    sleepRemaining.value = 0

   if (minutes === -1) {
      sleepAfterCurrent.value = true
      uni.showToast({ title: '播完本曲后停止', icon: 'none' })
    }
    else if (minutes > 0) {
      sleepRemaining.value = minutes
      sleepTimerId = setTimeout(() => {
        const audio = innerAudio
        if (audio) { audio.stop(); musicStore.setPlaying(false) }
        playbackRequestSeq++ // 睡眠到点整停：迟到的兜底结果不得再起播
        sleepTimerId = null
        sleepRemaining.value = 0
      }, minutes * 60 * 1000)
      uni.showToast({ title: `${minutes}分钟后停止`, icon: 'none' })
    }
  }

 /** 当前睡眠定时器状态（供 UI 显示） */
 function getSleepState(): { active: boolean, mode: 'after-song' | 'timer' | 'off', remaining: number } {
    if (sleepAfterCurrent.value) return { active: true, mode: 'after-song', remaining: 0 }
    if (sleepTimerId) return { active: true, mode: 'timer', remaining: sleepRemaining.value }
   return { active: false, mode: 'off', remaining: 0 }
 }

  function togglePlay() {
    const audio = ensureAudio()
    // 冷启动/刷新恢复态：currentSong 已从 Pinia persist 恢复，但模块级 innerAudio
    // 是新建实例（src 空），直接走 playSong 重新拉流并启动播放。
    // 否则旧逻辑只会翻 store.playing，按钮变图标但没声音。
    if (!audio.src && !lastSrc && musicStore.currentSong) {
      playSong(musicStore.currentSong)
      return
    }
    if (audio.src) {
      if (musicStore.playing) {
        // 暂停：先 180ms 淡出再 pause（直切在部分机型有「噗」声）
        const ctl = ensureVolumeCtl()
        musicStore.setPlaying(false) // UI 立即反馈，不等淡出
        if (volumeWorks) {
          ctl.fadeTo(0, 180, () => {
            audio.pause()
          })
        }
        else {
          audio.pause()
        }
      }
      else {
        // 显式置位：淡出未完的 180ms 窗口内快速点播放时，audio.play() 对
        // 「还在播的实例」是 no-op、onPlay 不触发——靠回调置位会把 store
        // 卡在 playing=false 而声音在播。这里直接置真，onPlay 再置一次无害。
        musicStore.setPlaying(true)
        audio.play()
        ensureVolumeCtl().fadeTo(1, 260) // 新 fade 以 gen 超越旧 fade，取消其 pause 回调
      }
    }
  }

  function seekTo(seconds: number) {
    const audio = ensureAudio()
    if (!audio.src && !lastSrc) return
    // #ifdef H5
    // H5 走 HTMLAudioElement，currentTime 是真正的 setter，实时生效
    audio.currentTime = seconds
    // #endif
    // #ifndef H5
    // APP 端 InnerAudioContext 的 currentTime 是只读反馈（底层 AVAudioPlayer/MediaPlayer
    // 没有"修改当前位置"属性，uni-app 没把 setter 桥到 seekTo），直接赋值是空操作。
    // 官方推荐 seek 路径：stop → 设 startTime → play()。startTime 是 play() 时的初始偏移。
    // - 播放中：stop + startTime + play，会从目标位置继续播
    // - 暂停中：仅设 startTime，下一次 togglePlay → audio.play() 从该偏移起播
    audio.startTime = seconds
    if (musicStore.playing) {
      audio.stop()
      audio.src = lastSrc
      audio.startTime = seconds
      // stop 是瞬时硬切，淡出无意义；从 0 归零再淡入——若从当前 fadeLevel（通常 1）
      // 直接 fadeTo(1,100)，span<0.001 走「立即生效」分支，听不到任何渐变
      ensureVolumeCtl().fadeTo(0, 0)
      audio.play()
      ensureVolumeCtl().fadeTo(1, 100) // 短淡入遮重建起播的爆音
    }
    // #endif
  }

  async function search(source: string, keyword: string): Promise<MusicSong[]> {
    const adapter = getMusicAdapter(source)
    if (!adapter) return []
    return adapter.search(keyword)
  }

  /**
   * 跨源搜索分页：「加载更多」用。委托 shared 层 crossSourceSearchPage。
   *（原 crossSourceSearch 非分页版 2026-10 第三轮清理删除：零消费，语义是
   * crossSourceSearchPage(kw, 1) 的旧版；音乐搜索页实际走 shared 分页版。）
   */
  async function loadMore(keyword: string, page: number) {
    return crossSourceSearchPage(keyword, page)
  }

  /**
   * 重新拉取当前歌曲歌词（多源兜底）。
   * force=true 跳过缓存（手动「点击重新获取」用）；
   * 默认 false 走 10 分钟缓存（全屏打开自动获取用，避免重复打搜索接口）。
   */
  async function refreshLyrics(force = false): Promise<void> {
    const song = musicStore.currentSong
    if (!song) return
    try {
      const lyric = await fetchLyricsWithFallback(song, force)
      musicStore.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
    }
    catch {}
  }

  /** 音量均衡开关：store persist + 控制器即时生效 */
  function setNormalizeVolume(on: boolean) {
    musicStore.setNormalizeVolume(on)
    ensureVolumeCtl().setNormalize(on)
  }

  return {
    musicStore,
    playSong,
    stopMusic,
    togglePlay,
    pauseForOverlay,
    resumeForOverlay,
    switchToSource,
    seekTo,
    search,
    loadMore,
    cyclePlayMode,
    refreshLyrics,
    cycleMusicRate,
    setMusicRate,
    getMusicRate,
    setSleepTimer,
    getSleepState,
    setNormalizeVolume,
  }
}
