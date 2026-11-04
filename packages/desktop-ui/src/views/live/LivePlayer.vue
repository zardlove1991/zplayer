<script setup lang="ts">
// Desktop LivePlayer 薄壳：
// - 嵌入式调 @zplayer/app-core/views/LivePlayer.vue（期 3 共用）
// - 观影室集成走 useLiveSync 桥接：
//   * 监听共享内核的 channelId/playUrl → 500ms 防抖广播 live:change（房主）
//   * 房员收到 live:change → emitLiveRemote → 共享内核 subscribeLiveRemote 触发 loadStream
//   * shouldDisableControls → emitLiveRemoteDisable → 共享内核 CustomEvent 响应
// - 共享内核已处理 HLS/URL 代理/速率同步,desktop 不重复实现
//
// 注:Vue 3 defineExpose 在 setup script 中 ref 自动 unwrap,父组件拿到的是值
// (非 ref)。useLiveSync 需要 Ref<string>,这里手动 watch core 的 channelId/playUrl
// 到本地 ref 再喂给 useLiveSync（useLiveSync 内部 watch 这些 ref,会建立依赖）。

import { onMounted, ref, watch } from 'vue'
import SharedLivePlayer from '@zplayer/app-core/views/LivePlayer.vue'
import { useLiveSync } from '@/composables/useLiveSync'
import { useWatchRoomStore } from '@/stores/watch-room'
import { emitLiveRemote, emitLiveRemoteDisable } from '@zplayer/app-core/platform/context'

defineOptions({ name: 'LivePlayer' })

const sharedRef = ref<InstanceType<typeof SharedLivePlayer> | null>(null)

// 本地 ref 镜像共享内核的 channelId/playUrl,useLiveSync 要的是 ref
const channelIdRef = ref('')
const channelNameRef = ref('')
const playUrlRef = ref('')

onMounted(() => {
  const core = sharedRef.value
  if (!core) return

  // 持续镜像共享内核的 channel 状态 → 供 useLiveSync 内部 watch
  // 用 immediate+flush:'post' 确保第一拍就拿到 query 解析后的值
  watch(
    () => [core.channelId, core.channelName, core.playUrl],
    ([id, name, url]) => {
      channelIdRef.value = id
      channelNameRef.value = name
      playUrlRef.value = url
    },
    { immediate: true, flush: 'post' },
  )

  // 桥接 useLiveSync:onChannelChange → emitLiveRemote → 共享内核订阅
  useLiveSync({
    channelId: channelIdRef,
    channelName: channelNameRef,
    channelUrl: playUrlRef,
    onChannelChange: state => emitLiveRemote(state),
  })

  // shouldDisableControls 是 watch-room store 派生 computed(isInRoom && !isOwner),
  // watch 变化推送 emitLiveRemoteDisable → 共享内核 CustomEvent 响应 syncDisableControls
  const watchRoomStore = useWatchRoomStore()
  watch(
    () => watchRoomStore.isInRoom && !watchRoomStore.isOwner,
    v => emitLiveRemoteDisable(v),
    { immediate: true },
  )
})
</script>

<template>
  <SharedLivePlayer ref="sharedRef" />
</template>