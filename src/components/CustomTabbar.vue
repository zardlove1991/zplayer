<template>
  <view class="tabbar">
    <view
      v-for="(tab, index) in tabs"
      :key="index"
      class="tabbar-item"
      :class="{ active: index === props.current }"
      @tap="switchTab(index)"
    >
      <view class="tabbar-icon-wrap">
        <wd-icon
          :name="tab.icon"
          :size="index === props.current ? '24px' : '22px'"
          :color="index === props.current ? settingStore.currentThemeColor.primary : 'var(--zy-text-dim)'"
        />
        <view
          v-if="index === props.current"
          class="tabbar-glow"
          :style="{ background: `${settingStore.currentThemeColor.primary}40` }"
        />
      </view>
      <text class="tabbar-label">{{ tab.text }}</text>
    </view>
  </view>
</template>
<script setup lang="ts">
import { useSettingStore } from '@/stores/setting';

const props = defineProps<{
  current: number;
}>();

const settingStore = useSettingStore();

const tabs = [
  { text: '首页', icon: 'home' },
  { text: '收藏', icon: 'star' },
  { text: '我的', icon: 'user' },
];

const urls = ['/pages/index/index', '/pages/favorites/index', '/pages/my/index'];

function switchTab(index: number) {
  uni.switchTab({ url: urls[index] });
}
</script>
<style lang="scss" scoped>
.tabbar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: space-around;
  padding: 12rpx 0;
  padding-bottom: calc(12rpx + env(safe-area-inset-bottom));
  background: color-mix(in srgb, var(--zy-bg) 92%, transparent);
  backdrop-filter: blur(20px);
  border-top: 1rpx solid var(--zy-border);
  z-index: 999;
}

.tabbar-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4rpx;
  padding: 8rpx 32rpx;
  transition: all 0.2s;
}

.tabbar-icon-wrap {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56rpx;
  height: 56rpx;
}

.tabbar-glow {
  position: absolute;
  width: 32rpx;
  height: 32rpx;
  border-radius: 50%;
  filter: blur(12rpx);
}

.tabbar-label {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  transition: color 0.2s;
}

.tabbar-item.active .tabbar-label {
  color: var(--zy-accent);
  font-weight: 600;
}
</style>
