<script lang="ts" setup>
import AudioMiniPlayer from '@/components/audio/AudioMiniPlayer.vue'

const isMusicEnabled = !!(__MUSIC__)
const isAudioEnabled = !!(__AUDIO__)
</script>

<script lang="ts">
export default {
  options: {
    addGlobalClass: true,
    virtualHost: true,
    styleIsolation: 'shared',
  },
}
</script>

<template>
  <!-- 平板铺满形态：内容区全宽（网格 auto-fill 自适应列数，见 utils/tablet.ts）。
       悬浮球/小窗为 fixed 定位，边界计算走 utils/tablet.ts 的 rpx2px -->
  <view class="app-shell">
    <slot />
  </view>
  <MiniPlayer v-if="isMusicEnabled" />
  <AudioMiniPlayer v-if="isAudioEnabled" />
  <VideoMiniPlayerHost />
</template>

<style lang="scss" scoped>
.app-shell {
  width: 100%;
}
</style>
