<script setup lang="ts">
import { useSettingStore } from '@zplayer/shared/video'
import { useSync } from '@zplayer/shared/sync'
import { createWebDAVTransport, testWebDAV } from '@/utils/webdav'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: 'WebDAV 同步', navigationStyle: 'custom' },
})

const settingStore = useSettingStore()
const { statusBarHeight } = useStatusBar()

const url = ref(settingStore.webdavConfig.url)
const username = ref(settingStore.webdavConfig.username)
const password = ref(settingStore.webdavConfig.password)
const syncPassword = ref(settingStore.webdavConfig.syncPassword || '')
const remotePath = ref(settingStore.webdavConfig.remotePath || '/zplayer-sync')
const testing = ref(false)
const syncing = ref(false)
const syncMessage = ref('')

// useSync 注入 mobile 端 transport
const sync = useSync(createWebDAVTransport())

const lastSyncText = computed(() => {
  if (!sync.lastSyncedAt.value) return '从未同步'
  const diff = Date.now() - sync.lastSyncedAt.value
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
})

async function onTest() {
  if (!url.value) {
    uni.showToast({ title: '请填写 WebDAV 地址', icon: 'none' })
    return
  }
  testing.value = true
  try {
    await testWebDAV({
      url: url.value.trim().replace(/\/+$/, ''),
      username: username.value,
      password: password.value,
      syncPassword: syncPassword.value,
      remotePath: (remotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
    })
    uni.showToast({ title: '连接成功', icon: 'success' })
  } catch (err) {
    uni.showToast({ title: `连接失败: ${(err as Error).message}`, icon: 'none', duration: 3000 })
  } finally {
    testing.value = false
  }
}

async function onSave() {
  const config = {
    url: url.value.trim().replace(/\/+$/, ''),
    username: username.value,
    password: password.value,
    syncPassword: syncPassword.value,
    remotePath: (remotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
  }
  settingStore.webdavConfig = config
  // 镜像到 uni 原生 storage（APP 端清 webview 缓存后仍可据此自动同步恢复）
  try {
    uni.setStorageSync('zplayer-webdav-config', config)
  } catch {
    // H5 隐私模式等场景忽略
  }
  uni.showToast({ title: '已保存', icon: 'success' })
  setTimeout(() => uni.navigateBack(), 500)
}

async function onSync() {
  syncing.value = true
  syncMessage.value = ''
  try {
    const result = await sync.sync()
    syncMessage.value = result.message
    uni.showToast({ title: result.message, icon: 'none' })
  } catch (err) {
    syncMessage.value = (err as Error).message
    uni.showToast({ title: `同步失败: ${(err as Error).message}`, icon: 'none', duration: 3000 })
  } finally {
    syncing.value = false
  }
}

async function onForcePush() {
  const { confirm } = await uni.showModal({
    title: '强制上传',
    content: '将用本机数据覆盖远程快照。其他设备下次同步会拉取到本机数据。继续？',
    confirmText: '上传',
  })
  if (!confirm) return
  syncing.value = true
  try {
    await sync.forcePush()
    uni.showToast({ title: '上传成功', icon: 'success' })
  } catch (err) {
    uni.showToast({ title: `上传失败: ${(err as Error).message}`, icon: 'none', duration: 3000 })
  } finally {
    syncing.value = false
  }
}

async function onForcePull() {
  const { confirm } = await uni.showModal({
    title: '强制下载',
    content: '将用远程快照覆盖本机数据（以远程为准）。继续？',
    confirmText: '下载',
  })
  if (!confirm) return
  syncing.value = true
  try {
    await sync.forcePull()
    uni.showToast({ title: '下载成功', icon: 'success' })
  } catch (err) {
    uni.showToast({ title: `下载失败: ${(err as Error).message}`, icon: 'none', duration: 3000 })
  } finally {
    syncing.value = false
  }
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
      <text class="nav-title">WebDAV 同步</text>
      <view class="nav-placeholder" />
    </view>

    <view class="form">
      <view class="field">
        <text class="label">WebDAV 地址</text>
        <wd-input v-model="url" placeholder="http://192.168.x.x:5212" custom-class="input" />
      </view>
      <view class="field">
        <text class="label">账号</text>
        <wd-input v-model="username" placeholder="WebDAV 账号" custom-class="input" />
      </view>
      <view class="field">
        <text class="label">密码</text>
        <wd-input v-model="password" placeholder="WebDAV 密码" :show-password="false" custom-class="input" />
      </view>
      <view class="field">
        <text class="label">同步密码（可选）</text>
        <wd-input v-model="syncPassword" placeholder="用于加密同步快照" :show-password="true" custom-class="input" />
      </view>
      <view class="field">
        <text class="label">远程目录</text>
        <wd-input v-model="remotePath" placeholder="/zplayer-sync" custom-class="input" />
      </view>
      <text class="tip">坚果云填 https://dav.jianguoyun.com/dav + 目录 /zplayer-sync；极空间地址如 http://内网IP:端口 + 目录 /dav/zplayer-sync</text>
      <text class="tip">同步密码会用 AES-256 加密上传的快照，坚果云只能看到密文；忘记后远程数据无法找回。留空则按明文同步。</text>

      <view class="actions">
        <wd-button :loading="testing" @click="onTest">
          测试连接
        </wd-button>
        <wd-button type="primary" @click="onSave">
          保存
        </wd-button>
      </view>

      <view v-if="settingStore.webdavConfig.url" class="sync-section">
        <view class="sync-status">
          <text class="sync-status-label">上次同步</text>
          <text class="sync-status-value">{{ syncing ? '同步中…' : lastSyncText }}</text>
        </view>
        <view v-if="syncMessage" class="sync-message" :class="{ error: sync.error.value }">
          {{ syncMessage }}
        </view>
        <wd-button type="primary" block :loading="syncing" @click="onSync" custom-style="margin-bottom: 16rpx;">
          双向同步
        </wd-button>
        <view class="sync-actions">
          <wd-button plain :loading="syncing" @click="onForcePush" custom-style="flex: 1;">
            仅上传
 </wd-button>
          <wd-button plain :loading="syncing" @click="onForcePull" custom-style="flex: 1;">
            仅下载
          </wd-button>
        </view>
        <text class="sync-tip">双向同步会先下载远程数据合并到本地，再上传合并后的结果。首次使用建议先在一端「仅上传」，另一端「仅下载」。</text>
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
.sync-section {
  margin-top: 16rpx;
  padding: 24rpx 20rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.sync-status {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.sync-status-label {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}
.sync-status-value {
  font-size: 26rpx;
  color: var(--zy-text);
}
.sync-message {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  line-height: 1.5;
}
.sync-message.error {
  color: #ef4444;
}
.sync-actions {
  display: flex;
  gap: 16rpx;
}
.sync-tip {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  line-height: 1.6;
}
</style>
