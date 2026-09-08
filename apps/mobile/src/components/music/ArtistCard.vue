<script setup lang="ts">
import type { MusicArtist } from '@zplayer/shared/music'

defineProps<{
  artist: MusicArtist
}>()

const emit = defineEmits<{
  select: [artist: MusicArtist]
}>()
</script>

<template>
  <view class="artist-card" @tap="emit('select', artist)">
    <view class="artist-avatar" :style="artist.avatar ? { backgroundImage: `url(${artist.avatar})` } : {}">
      <text v-if="!artist.avatar" class="artist-avatar-fallback">
        {{ artist.name.slice(0, 1) }}
      </text>
    </view>
    <text class="artist-name">
      {{ artist.name }}
    </text>
    <text class="artist-meta">
      {{ artist.songCount }}首
    </text>
  </view>
</template>

<style lang="scss" scoped>
.artist-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 8rpx;

  &:active { opacity: 0.7; }
}

.artist-avatar {
  width: 140rpx;
  height: 140rpx;
  border-radius: 50%;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.artist-avatar-fallback {
  font-size: 56rpx;
  font-weight: 700;
  color: var(--zy-text-secondary);
}

.artist-name {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.artist-meta {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}
</style>
