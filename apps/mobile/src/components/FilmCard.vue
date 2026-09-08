<script setup lang="ts">
import type { CmsVideo } from '@zplayer/shared/video';

const props = defineProps<{
  film: CmsVideo;
  /** 跨源聚合搜索结果带 sourceId，详情页据此切到正确的源（对齐 desktop VideoCard） */
  siteId?: string;
}>();

function goDetail(id: string) {
  // 跨源结果带 ?site=，避免 currentSite 是源 A、点的是源 B 的视频导致详情拉错
  const site = props.siteId ? `&site=${encodeURIComponent(props.siteId)}` : '';
  uni.navigateTo({ url: `/pages-sub/detail/index?id=${id}${site}` });
}
</script>
<template>
  <view class="film-card" @tap="goDetail(film.id)">
    <view
      class="poster"
      :style="film.pic ? { backgroundImage: `url(${proxyResourceUrl(film.pic)})` } : {}"
    >
      <view v-if="!film.pic" class="poster-fallback">
        <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
      </view>
      <view class="poster-fade" />
      <text v-if="film.last" class="badge">
        {{ film.last }}
      </text>
    </view>
    <view class="info">
      <text class="name">
        {{ film.name }}
      </text>
    </view>
  </view>
</template>
<style lang="scss" scoped>
.film-card {
  display: flex;
  flex-direction: column;
  border-radius: 16rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
  transition: transform 0.15s;

  &:active {
    transform: scale(0.96);
  }
}

// 用 CSS background-image 强制走 webview 渲染，绕开 uni-app APP-VUE 平台 <image> 的 native 渲染路径
// H5 平台 background-image 跟 <img> 行为完全一致；APP-VUE 平台也走 webview，跨平台行为统一
.poster {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  overflow: hidden;
}

.poster-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card-hover);
}

.poster-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 50%;
  background: linear-gradient(transparent, rgba(245, 245, 245, 0.5));
  pointer-events: none;
}

.badge {
  position: absolute;
  right: 6rpx;
  bottom: 6rpx;
  font-size: 18rpx;
  color: var(--zy-accent);
  background: rgba(245, 245, 245, 0.7);
  padding: 2rpx 8rpx;
  border-radius: 6rpx;
  max-width: 80%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info {
  padding: 12rpx 14rpx 16rpx;
}

.name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 24rpx;
  font-weight: 500;
  color: var(--zy-text);
  line-height: 1.4;
}
</style>

