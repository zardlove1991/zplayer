<template>
  <view class="mv-skel-grid">
    <view v-for="i in 4" :key="i" class="mv-skel-card">
      <view class="zy-skel mv-skel-cover" />
      <view class="zy-skel mv-skel-name" />
      <view class="zy-skel mv-skel-artist" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
/* 尺寸对齐 MvCard：16:9 封面 + 标题/歌手两行（padding-bottom 撑高，老 WebView 兼容） */
.mv-skel-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300rpx, 1fr));
  gap: 24rpx 16rpx;
  padding: 0 32rpx;
}

.mv-skel-card {
  display: flex;
  flex-direction: column;
  gap: 12rpx;
  min-width: 0;
}

.mv-skel-cover {
  width: 100%;
  height: 0;
  padding-bottom: 56.25%;
  border-radius: 12rpx;
}

.mv-skel-name {
  width: 85%;
  height: 26rpx;
  margin-top: 6rpx;
}

.mv-skel-artist {
  width: 50%;
  height: 22rpx;
}
</style>
