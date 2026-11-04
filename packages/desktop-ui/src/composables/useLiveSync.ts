// 观影室直播同步 composable（桌面端 Vue 3 版）
// 移植自 moon-tv-plus 的 useLiveSync.ts：
// - 房主：频道 / 线路变化 → 500ms 防抖广播 live:change
// - 房员：监听 live:change → onChannelChange(state)（syncingRef 1s 防回环）
import { computed, onUnmounted, watch } from 'vue'
import type { Ref } from 'vue'
import type { LiveState } from '@zplayer/shared/watch-room'
import { useWatchRoomStore } from '@/stores/watch-room'

export interface UseLiveSyncOptions {
  channelId: Ref<string>
  channelName: Ref<string>
  /** 当前实际播放的频道 URL（loadStream 的 playUrl） */
  channelUrl: Ref<string>
  /** 房员端收到 live:change 时切台（loadStream(state.channelUrl)） */
  onChannelChange?: (state: LiveState) => void
}

export function useLiveSync(options: UseLiveSyncOptions) {
  const store = useWatchRoomStore()
  const isInRoom = computed(() => store.isInRoom)
  const isOwner = computed(() => store.isOwner)
  const shouldDisableControls = computed(() => store.isInRoom && !store.isOwner)

  const syncing = { current: false }
  let changeTimer: ReturnType<typeof setTimeout> | null = null
  let unlockTimer: ReturnType<typeof setTimeout> | null = null
  const onChannelChangeRef = { current: options.onChannelChange }

  // === 房主：频道变化 → live:change（500ms 防抖） ===
  watch(
    [() => options.channelId.value, () => options.channelUrl.value],
    () => {
      if (changeTimer) {
        clearTimeout(changeTimer)
        changeTimer = null
      }
      if (!store.isInRoom || !store.isOwner || !store.socket?.connected) return
      if (syncing.current) return
      if (!options.channelId.value || !options.channelUrl.value) return
      changeTimer = setTimeout(() => {
        const state: LiveState = {
          type: 'live',
          channelId: options.channelId.value,
          channelName: options.channelName.value,
          channelUrl: options.channelUrl.value,
        }
        store.changeLiveChannel(state)
        changeTimer = null
      }, 500)
    },
  )

  // === 房员：接收 live:change → onChannelChange ===
  let cleanup: (() => void) | null = null
  watch(
    [() => store.socket, () => store.isInRoom, () => store.isOwner],
    () => {
      if (cleanup) {
        cleanup()
        cleanup = null
      }
      const sock = store.socket
      if (!sock || !store.isInRoom || store.isOwner) return

      const handleLiveChange = (state: LiveState) => {
        if (syncing.current) return
        syncing.current = true
        try {
          onChannelChangeRef.current?.(state)
        }
        finally {
          if (unlockTimer) clearTimeout(unlockTimer)
          unlockTimer = setTimeout(() => { syncing.current = false }, 1000)
        }
      }

      sock.on('live:change', handleLiveChange)
      cleanup = () => {
        sock.off('live:change', handleLiveChange)
      }
    },
    { immediate: true },
  )

  onUnmounted(() => {
    cleanup?.()
    cleanup = null
    if (changeTimer) {
      clearTimeout(changeTimer)
      changeTimer = null
    }
    if (unlockTimer) {
      clearTimeout(unlockTimer)
      unlockTimer = null
    }
  })

  return {
    isInRoom,
    isOwner,
    shouldDisableControls,
  }
}