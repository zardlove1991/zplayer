<script setup lang="ts">
// TV LivePlayer 薄壳：
// - 嵌入式调 @zplayer/app-core/views/LivePlayer.vue（期 3 共用）
// - TV 专属：暂停/重载按钮 + 菜单键(ContextMenu/M) 切换节目单 ↔ 频道列表
// - URL 走 proxyUrl(dev /__proxy/)，由共享内核通过 AppPlatformConfig.livePlayer.proxyUrl 注入
// - videoEl / playing 状态走共享内核 getter，避免自己 querySelector 找 video 元素（防 race condition）

import { computed, onMounted, onUnmounted, ref } from 'vue'
import SharedLivePlayer from '@zplayer/app-core/views/LivePlayer.vue'

defineOptions({ name: 'LivePlayer' })

const sharedRef = ref<InstanceType<typeof SharedLivePlayer> | null>(null)

// 共享内核通过 getter 暴露 playing ref；defineExpose 自动 unwrap 后丢失响应式，
// 这里用 computed 包装保留响应式，避免 setTimeout 200ms 找 video 的 race condition
const isPlaying = computed(() => sharedRef.value?.isPlayingGetter() ?? false)

function togglePlayback() {
  sharedRef.value?.togglePlay()
}

function reloadCurrentRoute() {
  // 走共享内核的回看感知重载：回放中重载 = 当前线路重新渲染同一节目，
  // 不能直接 loadStream(直播 URL)——那会把回放态（徽标/回退按钮）留在界面上
  sharedRef.value?.reloadCurrent()
}

// TV: 菜单键 / M 切换 节目单 ↔ 频道列表；S4：CHANNEL_UP/DOWN 硬件键步进换台
// （MarcoMovie 借鉴：UP=下一台 / DOWN=上一台，对齐传统电视频道轮转方向）
function onTvKey(e: KeyboardEvent) {
  if (e.key === 'ContextMenu' || e.key === 'm' || e.key === 'M') {
    e.preventDefault()
    sharedRef.value?.toggleTab()
    return
  }
  if (e.key === 'ChannelUp') {
    e.preventDefault()
    sharedRef.value?.stepChannel(1)
    return
  }
  if (e.key === 'ChannelDown') {
    e.preventDefault()
    sharedRef.value?.stepChannel(-1)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onTvKey)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onTvKey)
})
</script>

<template>
  <SharedLivePlayer ref="sharedRef">
    <template #player-actions>
      <button class="live-control" data-tv-focus :title="isPlaying ? '暂停' : '播放'" @click="togglePlayback">
        {{ isPlaying ? '暂停' : '播放' }}
      </button>
      <button class="live-control" data-tv-focus title="重新加载" @click="reloadCurrentRoute">重载</button>
    </template>
    <template #topbar-hint>
      <span class="tv-key-hint">菜单键切换 节目单/频道列表</span>
    </template>
  </SharedLivePlayer>
</template>

<style scoped>
.live-control {
  height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
}
.live-control:hover, .live-control.tv-focused { border-color: var(--accent); color: var(--accent); }

.tv-key-hint {
  margin-left: auto;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.65);
}
</style>