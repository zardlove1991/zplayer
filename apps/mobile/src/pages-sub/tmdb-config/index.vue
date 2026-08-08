<script setup lang="ts">
import { isTmdbApiKey, useSettingStore } from '@zplayer/shared/video'
import { scheduleDataSync } from '@/utils/webdav'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: 'TMDB 配置', navigationStyle: 'custom' },
})

const settingStore = useSettingStore()
const { statusBarHeight } = useStatusBar()

const apiKey = ref(settingStore.tmdbApiKey)

function onSave() {
  const key = apiKey.value.trim()
  if (key && !isTmdbApiKey(key)) {
    uni.showToast({ title: 'Key 格式不正确（应为 32 位十六进制）', icon: 'none' })
    return
  }
  settingStore.tmdbApiKey = key
  scheduleDataSync()
  uni.showToast({ title: '已保存', icon: 'success' })
  setTimeout(() => uni.navigateBack(), 500)
}

function onClear() {
  apiKey.value = ''
  settingStore.tmdbApiKey = ''
  scheduleDataSync()
  uni.showToast({ title: '已清除', icon: 'none' })
}

function onBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="nav-bar">
      <view class="back-btn" @tap="onBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">TMDB 配置</text>
      <view class="nav-placeholder" />
    </view>

    <view class="form">
      <view class="field">
        <text class="label">TMDB API Key</text>
        <wd-input v-model="apiKey" placeholder="请输入 TMDB API Key" :show-password="true" custom-class="input" />
      </view>
      <text class="tip">TMDB（The Movie Database）用于视频详情页的演员照片与简介增强。Key 留空时不启用该功能。</text>
      <text class="tip">获取方式：登录 https://www.themoviedb.org/ → 设置 → API → 创建 API Key。</text>

      <view class="actions">
        <wd-button plain @click="onClear">
          清除
        </wd-button>
        <wd-button type="primary" @click="onSave">
          保存
        </wd-button>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  background: var(--zy-bg);
}
.nav-bar {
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
.nav-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.nav-placeholder {
  width: 72rpx;
}
.form {
  padding: 24rpx 32rpx;
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}
.label {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}
:deep(.input) {
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  padding: 16rpx 20rpx;
}
.tip {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  line-height: 1.6;
}
.actions {
  display: flex;
  gap: 20rpx;
  margin-top: 20rpx;
}
.actions :deep(.wd-button) {
  flex: 1;
}
</style>
