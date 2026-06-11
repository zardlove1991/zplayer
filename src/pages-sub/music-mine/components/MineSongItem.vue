<script setup lang="ts">
import type { MusicSong } from '@/adapters/music/types'
import { formatDateTime } from '@/utils/format-time'

interface Props {
  song: MusicSong
  showTime: boolean
  platformName: string
}
interface Emits {
  tap: [song: MusicSong]
  delete: [song: MusicSong]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

function onTap() {
  emit('tap', props.song)
}
function onDelete() {
  emit('delete', props.song)
}
</script>

<template>
  <view class="song-row">
    <view class="song-item" @tap="onTap">
      <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}" />
      <view class="song-info">
        <text class="song-title">{{ song.title }}</text>
        <text class="song-sub">{{ song.artist }}{{ song.album ? ` · ${song.album}` : '' }}</text>
        <view class="song-meta">
          <text class="source-tag">{{ platformName }}</text>
          <text v-if="showTime && (song as any).playedAt" class="time-tag">
            {{ formatDateTime((song as any).playedAt) }}
          </text>
        </view>
      </view>
    </view>
    <view class="delete-btn" @tap.stop="onDelete">
      <wd-icon name="delete" size="20px" color="#fff" />
      <text class="delete-text">删除</text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.song-row {
  position: relative;
  display: flex;
  border-bottom: 1rpx solid var(--zy-border);
  overflow: hidden;

  &:last-child {
    border-bottom: none;
  }
}

.song-item {
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
  display: flex;
  gap: 24rpx;
  padding: 20rpx 32rpx 20rpx 32rpx;
  background: var(--zy-bg);

  &:active {
    background: var(--zy-bg-card-hover);
  }
}

.song-cover {
  width: 100rpx;
  height: 100rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.song-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6rpx;
  overflow: hidden;
}

.song-title {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-sub {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-meta {
  display: flex;
  gap: 12rpx;
  align-items: center;
  margin-top: 4rpx;
}

.source-tag {
  display: inline-block;
  padding: 4rpx 14rpx;
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--zy-accent-rgb), 0.1);
  border-radius: 6rpx;
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.15);
}

.time-tag {
  font-size: 22rpx;
  color: var(--zy-text-dim);
}

.delete-btn {
  width: 140rpx;
  background: #e54545;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6rpx;
  flex-shrink: 0;

  &:active {
    background: #c73838;
  }
}

.delete-text {
  font-size: 22rpx;
  color: #fff;
}
</style>
