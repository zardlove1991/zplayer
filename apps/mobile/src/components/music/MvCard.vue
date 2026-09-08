<script setup lang="ts">
import type { MusicMvItem } from '@zplayer/shared/music'

defineProps<{ mv: MusicMvItem }>()
const emit = defineEmits<{ play: [mv: MusicMvItem] }>()

function playCountLabel(n?: number): string {
  const count = n || 0
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)  }亿`
  if (count >= 10000) return `${(count / 10000).toFixed(1)  }万`
  return count ? String(count) : ''
}

function fmtDuration(s: number): string {
  if (!s || s <= 0) return ''
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}
</script>

<template>
  <view class="mv-card" @tap="emit('play', mv)">
    <view class="mv-cover" :style="mv.cover ? { backgroundImage: `url(${mv.cover})` } : {}">
      <view v-if="!mv.cover" class="mv-cover-empty">
        <text class="mv-cover-empty-text">
          MV
        </text>
      </view>
      <text v-if="playCountLabel(mv.playCount)" class="mv-playcount">
        {{ playCountLabel(mv.playCount) }}
      </text>
      <text v-if="fmtDuration(mv.duration)" class="mv-duration">
        {{ fmtDuration(mv.duration) }}
      </text>
    </view>
    <text class="mv-name">
      {{ mv.name }}
    </text>
    <text class="mv-artist">
      {{ mv.artist }}
    </text>
  </view>
</template>

<style lang="scss" scoped>
.mv-card {
  min-width: 0;

  &:active { opacity: 0.75; }
}

.mv-cover {
  position: relative;
  width: 100%;
  /* padding-bottom 撑 16:9，不用 aspect-ratio（老 WebView 兼容） */
  height: 0;
  padding-bottom: 56.25%;
  border-radius: 12rpx;
  overflow: hidden;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
}

.mv-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mv-cover-empty-text {
  font-size: 28rpx;
  font-weight: 700;
  color: var(--zy-text-dim);
}

.mv-playcount {
  position: absolute;
  top: 8rpx;
  right: 12rpx;
  font-size: 20rpx;
  color: #fff;
  text-shadow: 0 1px 4rpx rgba(0, 0, 0, 0.7);
  font-variant-numeric: tabular-nums;
}

.mv-duration {
  position: absolute;
  bottom: 8rpx;
  right: 12rpx;
  font-size: 20rpx;
  color: #fff;
  background: rgba(0, 0, 0, 0.55);
  border-radius: 6rpx;
  padding: 2rpx 8rpx;
  font-variant-numeric: tabular-nums;
}

.mv-name {
  display: block;
  margin-top: 10rpx;
  font-size: 26rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mv-artist {
  display: block;
  margin-top: 4rpx;
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
