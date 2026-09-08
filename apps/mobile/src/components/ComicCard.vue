<script setup lang="ts">
import { computed } from 'vue'
import { proxyResourceUrl } from '@/api/http'

const props = defineProps<{
  coverUrl?: string
  title: string
  authors?: string[]
  lastChapter?: string
}>()

const emit = defineEmits<{ (e: 'tap'): void }>()

// 沿用 FilmCard 模式：CSS background-image 强制走 webview 渲染路径，
// 保证 APP-VUE（安卓原生 webview）与 H5 封面行为一致
const coverStyle = computed(() =>
  props.coverUrl ? { backgroundImage: `url(${proxyResourceUrl(props.coverUrl)})` } : {},
)
</script>

<template>
  <view class="comic-card" @tap="emit('tap')">
    <view class="cover" :style="coverStyle">
      <view v-if="!coverUrl" class="cover-fallback">
        <wd-icon name="photo" size="48px" color="var(--zy-text-dim)" />
      </view>
      <text v-if="lastChapter" class="badge">
        {{ lastChapter }}
      </text>
    </view>
    <view class="info">
      <text class="title">
        {{ title }}
      </text>
      <text v-if="authors?.length" class="authors">
        {{ authors.join(' / ') }}
      </text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.comic-card {
  display: flex;
  flex-direction: column;
  /* 作为 grid 子项时阻止 nowrap 文本的 min-content 撑破 1fr 轨道（保证等宽列） */
  min-width: 0;
  border-radius: 16rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
  transition: transform 0.15s;

  &:active {
    transform: scale(0.96);
  }
}

.cover {
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  overflow: hidden;
}

.cover-fallback {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card-hover);
}

.badge {
  position: absolute;
  left: 6rpx;
  right: 6rpx;
  bottom: 6rpx;
  font-size: 18rpx;
  color: var(--zy-accent);
  background: rgba(0, 0, 0, 0.55);
  padding: 4rpx 10rpx;
  border-radius: 6rpx;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info {
  padding: 12rpx 12rpx 14rpx;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 24rpx;
  font-weight: 500;
  color: var(--zy-text);
  line-height: 1.4;
}

.authors {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
