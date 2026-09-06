<script setup lang="ts">
withDefaults(defineProps<{
  /** 显示序号占位（歌单/榜单/歌手热门歌曲场景与 SongItem 的 index 对齐） */
  index?: boolean
}>(), { index: false })
</script>

<template>
  <view class="song-skel-row">
    <view v-if="index" class="zy-skel song-skel-index" />
    <view class="zy-skel song-skel-cover" />
    <view class="song-skel-lines">
      <view class="zy-skel song-skel-title" />
      <view class="zy-skel song-skel-sub" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
/* 尺寸对齐 SongItem：80rpx 封面 + 标题/歌手两行 */
.song-skel-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 32rpx;
}

.song-skel-index {
  width: 40rpx;
  height: 28rpx;
  flex-shrink: 0;
}

.song-skel-cover {
  width: 80rpx;
  height: 80rpx;
  border-radius: 12rpx;
  flex-shrink: 0;
}

.song-skel-lines {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}

.song-skel-title {
  width: 64%;
  height: 28rpx;
}

.song-skel-sub {
  width: 40%;
  height: 22rpx;
}
</style>
