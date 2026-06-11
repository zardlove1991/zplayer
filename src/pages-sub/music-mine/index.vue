<script setup lang="ts">
import MineTabBar from './components/MineTabBar.vue'
import MineTopBar from './components/MineTopBar.vue'
import MineSongItem from './components/MineSongItem.vue'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { statusBarHeight } = useStatusBar()

// 应用 reactivity.md 原则：基本类型用 shallowRef
const activeTab = shallowRef<'fav' | 'recent'>('fav')

const tabs = [
  { key: 'fav', label: '我喜欢' },
  { key: 'recent', label: '最近' },
]

function goBack() {
  uni.navigateBack({ delta: 1 })
}
</script>

<template>
  <view class="mine-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="mine-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="mine-title">我的音乐</text>
      <view style="width: 72rpx" />
    </view>

    <MineTabBar v-model="activeTab" :tabs="tabs" />
  </view>
</template>

<style lang="scss" scoped>
.mine-page {
  min-height: 100vh;
  background: var(--zy-bg);
}

.mine-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
}

.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mine-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}
</style>
