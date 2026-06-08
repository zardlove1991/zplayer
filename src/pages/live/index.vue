<template>
  <view class="live-page">
    <view class="status-bar-spacer" :style="{ height: `${statusBarHeight}px` }" />
    <view class="live-content">
      <view class="live-icon-wrap">
        <view class="live-icon-bg" />
        <view class="live-icon">
          <view class="live-dot" />
        </view>
      </view>
      <text class="live-title">直播功能即将上线</text>
      <text class="live-desc">实时观看精彩内容，敬请期待</text>
      <view class="back-home-btn" @tap="goHome">
        <text class="back-home-text">返回首页</text>
      </view>
    </view>

    <wd-tabbar
      :model-value="currentTab"
      fixed
      safe-area-inset-bottom
      bordered
      placeholder
      @change="handleTabChange"
    >
      <wd-tabbar-item name="home" title="首页" icon="home" />
      <wd-tabbar-item name="star" title="收藏" icon="star" />
      <wd-tabbar-item name="live" title="直播" icon="play-circle-stroke" />
      <wd-tabbar-item name="user" title="我的" icon="user" />
    </wd-tabbar>
  </view>
</template>
<script setup lang="ts">
definePage({
  style: {
    navigationBarTitleText: '直播',
    navigationStyle: 'custom',
  },
});

const statusBarHeight = ref(uni.getSystemInfoSync().statusBarHeight || 0);

function goHome() {
  uni.switchTab({ url: '/pages/index/index' });
}

const currentTab = ref('live');
const tabUrlMap: Record<string, string> = {
  home: '/pages/index/index',
  star: '/pages/favorites/index',
  live: '/pages/live/index',
  user: '/pages/my/index',
};
function handleTabChange({ value }: { value: string }) {
  if (value === currentTab.value) return;
  uni.switchTab({ url: tabUrlMap[value] });
}
</script>
<style lang="scss" scoped>
.live-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.status-bar-spacer {
  // status bar 高度占位：custom 导航栏模式下需要手动给 status bar 留位置
  background: var(--zy-bg);
}

.live-content {
  min-height: calc(100vh - 100rpx);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 0 64rpx;
}

.live-icon-wrap {
  position: relative;
  width: 200rpx;
  height: 200rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 48rpx;
}

.live-icon-bg {
  position: absolute;
  inset: -20rpx;
  border-radius: 50%;
  background: color-mix(in srgb, var(--zy-accent) 15%, transparent);
  filter: blur(20rpx);
}

.live-icon {
  position: relative;
  width: 120rpx;
  height: 120rpx;
  background: var(--zy-accent);
  border-radius: 28rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 8rpx 32rpx color-mix(in srgb, var(--zy-accent) 30%, transparent);
}

.live-dot {
  width: 28rpx;
  height: 28rpx;
  border-radius: 50%;
  background: #ef4444;
  box-shadow: 0 0 0 6rpx rgba(239, 68, 68, 0.25);
}

.live-title {
  font-size: 40rpx;
  font-weight: 700;
  color: var(--zy-text);
  margin-bottom: 16rpx;
  text-align: center;
}

.live-desc {
  font-size: 28rpx;
  color: var(--zy-text-secondary);
  margin-bottom: 64rpx;
  text-align: center;
}

.back-home-btn {
  padding: 24rpx 80rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
  box-shadow: 0 4rpx 16rpx color-mix(in srgb, var(--zy-accent) 30%, transparent);
}

.back-home-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
}
</style>
