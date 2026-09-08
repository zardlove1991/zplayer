<script setup lang="ts">
import type { MusicPlaylist } from '@zplayer/shared/music'

const props = defineProps<{
  playlist: MusicPlaylist
}>()

const emit = defineEmits<{
  select: [playlist: MusicPlaylist]
}>()
</script>

<template>
  <view class="playlist-card" @tap="emit('select', playlist)">
    <view class="playlist-cover" :style="playlist.cover ? { backgroundImage: `url(${playlist.cover})` } : {}">
      <view class="playlist-count">
        <text class="playlist-count-text">
          ♪ {{ playlist.trackCount }}
        </text>
      </view>
    </view>
    <text class="playlist-name">
      {{ playlist.name }}
    </text>
  </view>
</template>

<style lang="scss" scoped>
.playlist-card {
  width: 200rpx;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
  flex-shrink: 0;
}

.playlist-cover {
  width: 200rpx;
  height: 200rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  position: relative;
  overflow: hidden;
}

.playlist-count {
  position: absolute;
  bottom: 0;
  right: 0;
  padding: 4rpx 12rpx;
  background: rgba(0, 0, 0, 0.5);
  border-top-left-radius: 12rpx;
}

.playlist-count-text {
  font-size: 20rpx;
  color: #fff;
  font-variant-numeric: tabular-nums;
}

.playlist-name {
  font-size: 24rpx;
  color: var(--zy-text);
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
