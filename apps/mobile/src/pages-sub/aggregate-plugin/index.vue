<script setup lang="ts">
import { useSettingStore } from '@zplayer/shared/video'
import { DEFAULT_AGGREGATE_FILENAME, loadAggregatePlugin, loadAggregatePluginFromWebDAV } from '@/utils/aggregate-plugin'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '聚合插件', navigationStyle: 'custom' },
})

const settingStore = useSettingStore()
const { statusBarHeight } = useStatusBar()

const enabled = ref(settingStore.aggregatePlugin.enabled)
const filename = ref(settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME)
const loading = ref(false)
const message = ref('')

const webdavConfigured = computed(() => !!settingStore.webdavConfig.url)

const webdavStatusText = computed(() => (webdavConfigured.value ? '已配置' : '未配置'))

const lastLoadedText = computed(() => {
  const t = settingStore.aggregatePlugin.lastLoadedAt
  if (!t) return '从未加载'
  const diff = Date.now() - t
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
})

function onToggleEnabled(value: boolean) {
  settingStore.updateAggregatePlugin({ enabled: value })
}

function goToWebDAVConfig() {
  uni.navigateTo({ url: '/pages-sub/webdav-config/index' })
}

async function onLoad() {
  if (!webdavConfigured.value) {
    uni.showToast({ title: '请先配置 WebDAV', icon: 'none' })
    return
  }
  loading.value = true
  message.value = ''
  try {
    const result = await loadAggregatePlugin(settingStore.webdavConfig, filename.value.trim() || DEFAULT_AGGREGATE_FILENAME)
    const a = result.added
    const t = result.total
    const text = `小说 +${a.novel}/${t.novel} · 漫画 +${a.comic}/${t.comic} · 视频 +${a.video}/${t.video} · 直播 +${a.live}/${t.live} · 音乐 +${a.music}/${t.music}`
    message.value = `导入成功：${text}（跳过 ${result.skipped.novel + result.skipped.comic + result.skipped.video + result.skipped.live + result.skipped.music} 个已存在）`
    uni.showToast({ title: `导入成功：${text}`, icon: 'none', duration: 3000 })
  }
  catch (err) {
    message.value = (err as Error).message
    uni.showToast({ title: `导入失败: ${(err as Error).message}`, icon: 'none', duration: 3000 })
  }
  finally {
    loading.value = false
  }
}

async function onSave() {
  settingStore.updateAggregatePlugin({
    enabled: enabled.value,
    filename: filename.value.trim() || DEFAULT_AGGREGATE_FILENAME,
  })
  uni.showToast({ title: '已保存', icon: 'success' })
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
      <text class="nav-title">聚合插件</text>
      <view class="nav-placeholder" />
    </view>

    <view class="form">
      <view class="status-card">
        <view class="status-row">
          <text class="label">WebDAV</text>
          <view class="status-value">
            <text class="status-text">{{ webdavStatusText }}</text>
            <text class="link" @tap="goToWebDAVConfig">去配置</text>
          </view>
        </view>
        <view class="status-row">
          <text class="label">启动自动加载</text>
          <wd-switch v-model="enabled" size="22px" :active-color="settingStore.currentThemeColor.primary" @update:model-value="onToggleEnabled" />
        </view>
        <view class="status-row">
          <text class="label">远端文件</text>
          <text class="status-text">{{ filename }}</text>
        </view>
        <view v-if="settingStore.aggregatePlugin.lastLoadedAt" class="status-row">
          <text class="label">上次加载</text>
          <text class="status-text">{{ lastLoadedText }}</text>
        </view>
      </view>

      <view class="field">
        <text class="label">文件名（放在 WebDAV remotePath 目录下）</text>
        <wd-input v-model="filename" placeholder="zplayer-aggregate.js" custom-class="input" />
      </view>
      <text class="tip">构建命令：pnpm --filter @zplayer/aggregate-plugin build，产物为 packages/aggregate-plugin/dist/index.js，重命名为 zplayer-aggregate.js 上传到坚果云（WebDAV 同步目录）。</text>

      <view class="actions">
        <wd-button plain @click="onSave">
          保存设置
        </wd-button>
        <wd-button type="primary" :loading="loading" @click="onLoad">
          拉取并导入
        </wd-button>
      </view>

      <view v-if="message" class="result-card">
        <text class="result-text">{{ message }}</text>
      </view>

      <view class="tip-block">
        <text class="tip">聚合插件把小说 / 漫画 / 视频 / 直播 / 音乐源打包成单个 JS，由本项目自己维护（不依赖第三方加密插件）。当前内嵌音乐源：千千音乐、QQ 音乐（platform 带 -aggregate 后缀，不与内置源冲突）。</text>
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
.status-card {
  padding: 24rpx 20rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  display: flex;
  flex-direction: column;
  gap: 20rpx;
}
.status-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.label {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}
.status-value {
  display: flex;
  align-items: center;
  gap: 16rpx;
}
.status-text {
  font-size: 26rpx;
  color: var(--zy-text);
}
.link {
  font-size: 26rpx;
  color: var(--zy-accent);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 10rpx;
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
.result-card {
  padding: 20rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
}
.result-text {
  font-size: 24rpx;
  color: var(--zy-text);
  line-height: 1.5;
  word-break: break-all;
}
.tip-block {
  margin-top: 8rpx;
}
</style>