<template>
  <view class="reader-toolbar">
    <view class="left" @tap="emit('prev')">
      <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
      <text class="label">上一章</text>
    </view>
    <view class="middle" @tap="emit('chapters')">
      <text class="chapter-title">{{ chapterTitle }}</text>
      <text class="progress">{{ progressText }}</text>
    </view>
    <view class="right" @tap="emit('bookmark')">
      <wd-icon
        :name="bookmarked ? 'bookmark' : 'bookmark-outline'"
        size="20px"
        :color="bookmarked ? 'var(--zy-accent)' : 'var(--zy-text)'"
      />
      <text class="label">书签</text>
    </view>
  </view>
</template>

<script setup lang="ts">
defineProps<{
  chapterTitle: string
  progressText: string
  bookmarked: boolean
}>()

const emit = defineEmits<{
  (e: 'prev'): void
  (e: 'next'): void
  (e: 'chapters'): void
  (e: 'bookmark'): void
}>()
</script>

<style lang="scss" scoped>
.reader-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 24rpx;
  background: var(--zy-bg-card);
  border-top: 1rpx solid var(--zy-bg-card-hover);
}
.left, .right {
  display: flex;
  align-items: center;
  gap: 6rpx;
  flex: 0 0 auto;
}
.middle {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2rpx;
  padding: 0 24rpx;
}
.chapter-title {
  font-size: 26rpx;
  color: var(--zy-text);
}
.progress {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}
.label {
  font-size: 20rpx;
  color: var(--zy-text);
}
</style>
