// 观影室点播同步 composable（桌面端 Vue 3 版）
// 移植自 moon-tv-plus 的 usePlaySync.ts：
// - 房主：视频 / 集数 / 源变化 → 500ms 防抖广播 play:change；加入房间 / 夺回房主 300ms 立即广播
// - 房主：video 的 play / pause / seeked → 广播 play:play / play:pause / play:seek（防回环）
// - 房主：每 5s 周期广播 play:update（内部 1s 防抖，仅播放中）
// - 房员：play:update（时间差 >2s 才 seek）/ play:play / play:pause / play:seek / play:change
// 入参全部为 ref：composable 只在 setup 执行一次，直接传值无法响应后续变化。
import { computed, onUnmounted, watch } from 'vue'
import type { Ref } from 'vue'
import type { PlayState } from '@zplayer/shared/watch-room'
import { useWatchRoomStore } from '@/stores/watch-room'

export interface UsePlaySyncOptions {
  /** <video> 元素 ref（composable 内只读 .value） */
  videoEl: { value: HTMLVideoElement | null }
  videoId: Ref<string>
  videoName: Ref<string>
  videoYear?: Ref<string>
  searchTitle?: Ref<string>
  currentEpisode: Ref<number>
  currentSource: Ref<string>
  /** 当前实际播放 URL（resolveAndPlay 算出的 finalUrl） */
  videoUrl: Ref<string>
  /** 播放器是否就绪 */
  playerReady: Ref<boolean>
  /** 房员端收到 play:change 时切换视频（直接 initPlayer(state.url, state.currentTime)） */
  onRemoteChange?: (state: PlayState) => void
}

export function usePlaySync(options: UsePlaySyncOptions) {
  const store = useWatchRoomStore()
  const isInRoom = computed(() => store.isInRoom)
  const isOwner = computed(() => store.isOwner)
  const shouldDisableControls = computed(() => store.isInRoom && !store.isOwner)

  // 远程命令处理中标记：本地 video 事件（play/pause/seeked）由远程命令触发时不回播
  const isHandlingRemoteCommand = { current: false }
  // 房主最后一次广播的（videoId/source/episode），用于检测真正变化
  let lastBroadcast: { videoId: string; source: string; episode: number } | null = null
  let changeTimer: ReturnType<typeof setTimeout> | null = null
  let joinTimer: ReturnType<typeof setTimeout> | null = null
  let syncInterval: ReturnType<typeof setInterval> | null = null
  let lastSyncTime = 0
  // 回调可能由调用方重建，存到可变对象里保证监听器拿到最新闭包
  const onRemoteChangeRef = { current: options.onRemoteChange }

  function buildState(): PlayState {
    const video = options.videoEl.value
    return {
      type: 'play',
      url: options.videoUrl.value,
      currentTime: video?.currentTime || 0,
      isPlaying: video ? !video.paused : false,
      videoId: options.videoId.value,
      videoName: options.videoName.value,
      videoYear: options.videoYear?.value,
      searchTitle: options.searchTitle?.value,
      episode: options.currentEpisode.value,
      source: options.currentSource.value,
    }
  }

  // 防抖广播完整状态（1s 内最多一次）
  function broadcastPlayState() {
    const sock = store.socket
    if (!sock?.connected || !store.isInRoom) return
    const now = Date.now()
    if (now - lastSyncTime < 1000) return
    lastSyncTime = now
    store.updatePlayState(buildState())
  }

  // === 房主：视频 / 集数 / 源变化 → play:change ===
  watch(
    [options.videoId, options.currentEpisode, options.currentSource, options.videoUrl],
    () => {
      if (changeTimer) {
        clearTimeout(changeTimer)
        changeTimer = null
      }
      if (!store.isInRoom || !store.isOwner || !store.socket?.connected) {
        lastBroadcast = null
        return
      }
      if (!options.videoId.value || !options.videoUrl.value) return
      const cur = {
        videoId: options.videoId.value,
        source: options.currentSource.value,
        episode: options.currentEpisode.value || 1,
      }
      const shouldBroadcast = !lastBroadcast
        || lastBroadcast.videoId !== cur.videoId
        || lastBroadcast.source !== cur.source
        || lastBroadcast.episode !== cur.episode
      if (!shouldBroadcast) return

      changeTimer = setTimeout(() => {
        store.changeVideo(buildState())
        lastBroadcast = cur
        changeTimer = null
      }, 500)
    },
  )

  // === 房主：加入房间 / 夺回房主 → 300ms 立即广播当前状态 ===
  watch(
    [() => store.isOwner, () => store.currentRoom?.id ?? null],
    ([ownerNow, roomIdNow], [ownerPrev, roomIdPrev]) => {
      const justJoined = !roomIdPrev && !!roomIdNow
      const justBecameOwner = !ownerPrev && ownerNow
      if (!justJoined && !justBecameOwner) return
      if (!store.isOwner || !store.isInRoom || !store.socket?.connected) return
      if (!options.videoId.value || !options.videoUrl.value) return
      if (joinTimer) {
        clearTimeout(joinTimer)
        joinTimer = null
      }
      joinTimer = setTimeout(() => {
        store.changeVideo(buildState())
        lastBroadcast = {
          videoId: options.videoId.value,
          source: options.currentSource.value,
          episode: options.currentEpisode.value || 1,
        }
        joinTimer = null
      }, 300)
    },
  )

  // === 监听远程命令（房员 + 房主都需要同步进度/播放状态；play:change 仅房员处理） ===
  let cleanupRemote: (() => void) | null = null
  watch(
    [() => store.socket, () => store.isInRoom, () => store.isOwner],
    () => {
      if (cleanupRemote) {
        cleanupRemote()
        cleanupRemote = null
      }
      const sock = store.socket
      if (!sock || !store.isInRoom) return
      const owner = store.isOwner

      const handlePlayUpdate = (state: PlayState) => {
        const video = options.videoEl.value
        if (!video) return
        // play:update 只同步进度，不改变播放/暂停状态（由 play:play / play:pause 控制）
        isHandlingRemoteCommand.current = true
        const timeDiff = Math.abs(video.currentTime - state.currentTime)
        if (timeDiff > 2) {
          video.currentTime = state.currentTime
          setTimeout(() => { isHandlingRemoteCommand.current = false }, 500)
        }
        else {
          isHandlingRemoteCommand.current = false
        }
      }
      const handlePlayCommand = () => {
        const video = options.videoEl.value
        if (!video) return
        isHandlingRemoteCommand.current = true
        if (video.paused) {
          video.play().catch(() => {})
          setTimeout(() => { isHandlingRemoteCommand.current = false }, 500)
        }
        else {
          isHandlingRemoteCommand.current = false
        }
      }
      const handlePauseCommand = () => {
        const video = options.videoEl.value
        if (!video) return
        isHandlingRemoteCommand.current = true
        if (!video.paused) video.pause()
        setTimeout(() => { isHandlingRemoteCommand.current = false }, 500)
      }
      const handleSeekCommand = (currentTime: number) => {
        const video = options.videoEl.value
        if (!video) return
        isHandlingRemoteCommand.current = true
        video.currentTime = currentTime
        setTimeout(() => { isHandlingRemoteCommand.current = false }, 500)
      }
      const handleChangeCommand = (state: PlayState) => {
        if (owner) return
        onRemoteChangeRef.current?.(state)
      }

      sock.on('play:update', handlePlayUpdate)
      sock.on('play:play', handlePlayCommand)
      sock.on('play:pause', handlePauseCommand)
      sock.on('play:seek', handleSeekCommand)
      sock.on('play:change', handleChangeCommand)
      cleanupRemote = () => {
        sock.off('play:update', handlePlayUpdate)
        sock.off('play:play', handlePlayCommand)
        sock.off('play:pause', handlePauseCommand)
        sock.off('play:seek', handleSeekCommand)
        sock.off('play:change', handleChangeCommand)
      }
    },
    { immediate: true },
  )

  // === 本地 video 事件 → 广播（所有成员都可触发） ===
  let cleanupPlayer: (() => void) | null = null
  watch(
    [() => store.socket, () => store.isInRoom, () => options.playerReady.value, () => options.videoEl.value],
    () => {
      if (cleanupPlayer) {
        cleanupPlayer()
        cleanupPlayer = null
      }
      if (syncInterval) {
        clearInterval(syncInterval)
        syncInterval = null
      }
      const sock = store.socket
      const video = options.videoEl.value
      if (!sock?.connected || !store.isInRoom || !options.playerReady.value || !video) return

      const handlePlay = () => {
        if (isHandlingRemoteCommand.current) return
        if (!video.paused) store.play()
      }
      const handlePause = () => {
        if (isHandlingRemoteCommand.current) return
        if (video.paused) store.pause()
      }
      const handleSeeked = () => {
        if (isHandlingRemoteCommand.current) return
        store.seekPlayback(video.currentTime || 0)
      }

      video.addEventListener('play', handlePlay)
      video.addEventListener('pause', handlePause)
      video.addEventListener('seeked', handleSeeked)

      // 每 5s 周期同步进度（仅播放中）
      syncInterval = setInterval(() => {
        const v = options.videoEl.value
        if (!v || v.paused) return
        broadcastPlayState()
      }, 5000)

      cleanupPlayer = () => {
        video.removeEventListener('play', handlePlay)
        video.removeEventListener('pause', handlePause)
        video.removeEventListener('seeked', handleSeeked)
      }
    },
    { immediate: true },
  )

  onUnmounted(() => {
    cleanupRemote?.()
    cleanupRemote = null
    cleanupPlayer?.()
    cleanupPlayer = null
    if (syncInterval) {
      clearInterval(syncInterval)
      syncInterval = null
    }
    if (changeTimer) {
      clearTimeout(changeTimer)
      changeTimer = null
    }
    if (joinTimer) {
      clearTimeout(joinTimer)
      joinTimer = null
    }
  })

  return {
    isInRoom,
    isOwner,
    shouldDisableControls,
  }
}