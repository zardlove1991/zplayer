<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'

const props = defineProps<{
  name: string
  bangId: number
  songs: MusicSong[]
}>()

const emit = defineEmits<{
  select: [bangId: number, name: string]
}>()
</script>

<template>
  <view class="chart-card" @tap="emit('select', bangId, name)">
    <view class="chart-cover" :style="songs[0]?.cover ? { backgroundImage: `url(${songs[0].cover})` } : {}" />
    <view class="chart-body">
      <text class="chart-name">
        {{ name }}
      </text>
      <view class="chart-songs">
        <view v-for="(s, i) in songs.slice(0, 3)" :key="s.id" class="chart-song-row">
          <text class="chart-song-rank">
            {{ i + 1 }}
          </text>
          <text class="chart-song-title">
            {{ s.title }}
          </text>
        </view>
        <view v-if="!songs.length" class="chart-empty">
          <text class="chart-empty-text">
            暂无数据
          </text>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.chart-card {
  display: flex;
  gap: 20rpx;
  padding: 20rpx;
  border-radius: 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);

  &:active { opacity: 0.8; }
}

.chart-cover {
  width: 140rpx;
  height: 140rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.chart-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
  justify-content: center;
}

.chart-name {
  font-size: 28rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.chart-songs {
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.chart-song-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.chart-song-rank {
  width: 24rpx;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.chart-song-title {
  flex: 1;
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chart-empty-text {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}
</style>
