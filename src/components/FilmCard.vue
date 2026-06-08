<template>
  <view class="film-card" @tap="goDetail(film.id)">
    <view class="poster-wrap">
      <image class="poster" :src="film.pic" mode="aspectFill" lazy-load />
      <view class="poster-fade" />
      <text v-if="film.last" class="badge">{{ film.last }}</text>
    </view>
    <view class="info">
      <text class="name">{{ film.name }}</text>
    </view>
  </view>
</template>
<script setup lang="ts">
import type { CmsVideo } from '@/adapters/types';

defineProps<{
  film: CmsVideo;
}>();

function goDetail(id: string) {
  uni.navigateTo({ url: `/pages-sub/detail/index?id=${id}` });
}
</script>
<style lang="scss" scoped>
.film-card {
  display: flex;
  flex-direction: column;
  border-radius: 12rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
  transition: transform 0.15s;

  &:active {
    transform: scale(0.96);
  }
}

.poster-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
}

.poster {
  width: 100%;
  height: 100%;
}

.poster-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 50%;
  background: linear-gradient(transparent, color-mix(in srgb, var(--zy-bg) 50%, transparent));
  pointer-events: none;
}

.badge {
  position: absolute;
  right: 6rpx;
  bottom: 6rpx;
  font-size: 18rpx;
  color: var(--zy-accent);
  background: color-mix(in srgb, var(--zy-bg) 70%, transparent);
  padding: 2rpx 8rpx;
  border-radius: 6rpx;
  max-width: 80%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info {
  padding: 10rpx 12rpx 14rpx;
}

.name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 24rpx;
  font-weight: 500;
  color: var(--zy-text);
  line-height: 1.35;
}
</style>
