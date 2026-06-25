<template>
  <view class="content-card" @tap="emit('click', item)">
    <ContentCover :cover="item.cover" :aspect-ratio="aspectRatio" />
    <view class="info">
      <text class="name">{{ item.name }}</text>
      <text v-if="item.author" class="author">{{ item.author }}</text>
      <text v-if="item.lastChapter" class="latest">{{ item.lastChapter }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import type { ContentSummary } from '@/content/types'
import ContentCover from './ContentCover.vue'

withDefaults(defineProps<{
  item: ContentSummary
  aspectRatio?: string
}>(), {
  aspectRatio: '2 / 3',
})

const emit = defineEmits<{
  (e: 'click', item: ContentSummary): void
}>()
</script>

<style lang="scss" scoped>
.content-card {
  display: flex;
  flex-direction: column;
  background: var(--zy-bg-card);
  border-radius: 12rpx;
  overflow: hidden;
  &:active { transform: scale(0.96); }
}
.info {
  padding: 10rpx 12rpx 14rpx;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}
.name {
  font-size: 24rpx;
  color: var(--zy-text);
  font-weight: 500;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.35;
}
.author, .latest {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}
</style>
