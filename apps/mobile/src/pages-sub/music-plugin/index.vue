<script setup lang="ts">
/**
 * 音乐插件管理
 *
 * 功能：
 *   - 已安装插件列表（启用/禁用切换、删除）
 *   - 安装插件：从 URL 下载 / 粘贴代码
 *   - 导出插件
 */
import { useMusicPluginStore } from '@zplayer/shared/music/pluginEngine'
import type { StoredPlugin } from '@zplayer/shared/music/pluginEngine'

definePage({
  style: {
    navigationBarTitleText: '音乐插件',
    navigationStyle: 'custom',
  },
})

const pluginStore = useMusicPluginStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── 安装弹窗 ───────────────────────────────────────────
const showInstallSheet = ref(false)
const installUrl = ref('')
const installTab = ref<'url' | 'paste'>('url')
const pasteCode = ref('')
const installing = ref(false)
const installError = ref('')

function openInstall() {
  showInstallSheet.value = true
  installUrl.value = ''
  pasteCode.value = ''
  installError.value = ''
  installTab.value = 'url'
}

function closeInstall() {
  showInstallSheet.value = false
}

async function doInstallFromUrl() {
  if (!installUrl.value.trim()) {
    installError.value = '请输入插件 URL'
    return
  }
  installing.value = true
  installError.value = ''
  try {
    const res = await fetch(installUrl.value.trim())
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const code = await res.text()
    await pluginStore.installPlugin(code, installUrl.value.trim())
    closeInstall()
  } catch (e: any) {
    installError.value = e?.message || '安装失败'
  } finally {
    installing.value = false
  }
}

async function doInstallFromPaste() {
  if (!pasteCode.value.trim()) {
    installError.value = '请输入插件代码'
    return
  }
  installError.value = ''
  try {
    await pluginStore.installPlugin(pasteCode.value.trim(), `pasted:${Date.now()}`)
    closeInstall()
  } catch (e: any) {
    installError.value = e?.message || '安装失败'
  }
}

// ─── 操作 ───────────────────────────────────────────────
function togglePlugin(plugin: StoredPlugin) {
  pluginStore.setPluginEnabled(plugin.hash, !plugin.enabled)
}

function deletePlugin(plugin: StoredPlugin) {
  uni.showModal({
    title: '删除插件',
    content: `确定删除插件「${plugin.platform}」？`,
    success(res) {
      if (res.confirm) {
        pluginStore.uninstallPlugin(plugin.hash)
      }
    },
  })
}

function exportPlugin(plugin: StoredPlugin) {
  const json = pluginStore.exportPlugin(plugin.hash)
  if (!json) return
  // H5: 下载文件；其他端: 复制到剪贴板
  // #ifdef H5
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${plugin.platform}.json`
  a.click()
  URL.revokeObjectURL(url)
  // #endif
  // #ifndef H5
  uni.setClipboardData({
    data: json,
    success() {
      uni.showToast({ title: '已复制到剪贴板', icon: 'success' })
    },
  })
  // #endif
}

// ─── 存储用量格式化 ─────────────────────────────────────
function formatStorage(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// ─── 订阅源 ─────────────────────────────────────────────
const showSubscribeSheet = ref(false)
const subscribeUrl = ref('')
const subscribing = ref(false)
const subscribeError = ref('')

// 官方订阅源（可选）
const officialSubscribeUrl = 'https://raw.gitcode.com/maotoumao/MusicFreePlugins/raw/master/plugins.json'

function openSubscribe() {
  showSubscribeSheet.value = true
  subscribeUrl.value = ''
  subscribeError.value = ''
}

async function doSubscribe() {
  const url = subscribeUrl.value.trim() || officialSubscribeUrl
  subscribing.value = true
  subscribeError.value = ''
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    const plugins = data?.plugins
    if (!Array.isArray(plugins)) throw new Error('订阅源格式错误')

    let successCount = 0
    let failCount = 0
    for (const item of plugins) {
      if (!item.url) continue
      try {
        const r = await fetch(item.url)
        if (!r.ok) { failCount++; continue }
        const code = await r.text()
        await pluginStore.installPlugin(code, item.url)
        successCount++
      } catch {
        failCount++
      }
    }
    uni.showToast({
      title: `安装完成：${successCount} 成功${failCount ? `, ${failCount} 失败` : ''}`,
      icon: 'none',
    })
    showSubscribeSheet.value = false
  } catch (e: any) {
    subscribeError.value = e?.message || '订阅失败'
  } finally {
    subscribing.value = false
  }
}
</script>

<template>
  <view class="plugin-page">
    <view class="header" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
      <view class="header-title">音乐插件</view>
      <view class="header-subtitle">已安装 {{ pluginStore.plugins.length }} 个插件 · 占用 {{ formatStorage(pluginStore.storageUsage) }}</view>
    </view>

    <!-- 操作按钮 -->
    <view class="action-bar">
      <view class="action-btn" @tap="openInstall">
        <wd-icon name="add" size="18px" color="var(--zy-accent)" />
        <text class="action-text">安装插件</text>
      </view>
      <view class="action-btn" @tap="openSubscribe">
        <wd-icon name="download" size="18px" color="var(--zy-accent)" />
        <text class="action-text">订阅源</text>
      </view>
    </view>

    <!-- 插件列表 -->
    <view v-if="pluginStore.sortedPlugins.length" class="plugin-list">
      <view
        v-for="plugin in pluginStore.sortedPlugins"
        :key="plugin.hash"
        class="plugin-row"
      >
        <view class="plugin-info">
          <text class="plugin-name">{{ plugin.platform }}</text>
          <text class="plugin-meta">
            v{{ plugin.version || '0.0.0' }}
            <template v-if="plugin.path.startsWith('http')"> · {{ plugin.path }}</template>
          </text>
        </view>
        <view class="plugin-actions">
          <wd-switch
            :model-value="plugin.enabled"
            size="small"
            @update:model-value="togglePlugin(plugin)"
          />
          <view class="icon-btn" @tap="exportPlugin(plugin)">
            <wd-icon name="share" size="18px" color="var(--zy-text-dim)" />
          </view>
          <view class="icon-btn" @tap="deletePlugin(plugin)">
            <wd-icon name="delete" size="18px" color="var(--zy-danger, #e5484d)" />
          </view>
        </view>
      </view>
    </view>

    <!-- 空状态 -->
    <view v-else class="empty-area">
      <wd-icon name="folder" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">暂无插件</text>
      <text class="empty-hint">点击上方按钮安装或订阅插件</text>
    </view>

    <!-- 安装弹窗 -->
    <wd-action-sheet v-model="showInstallSheet" title="安装插件">
      <view class="install-sheet">
        <view class="tab-bar">
          <view
            class="tab-item"
            :class="{ active: installTab === 'url' }"
            @tap="installTab = 'url'"
          >
            从 URL 安装
          </view>
          <view
            class="tab-item"
            :class="{ active: installTab === 'paste' }"
            @tap="installTab = 'paste'"
          >
            粘贴代码
          </view>
        </view>

        <view v-if="installTab === 'url'" class="install-content">
          <input
            v-model="installUrl"
            class="install-input"
            placeholder="输入插件 .js 文件 URL"
            placeholder-class="input-placeholder"
          />
          <wd-button
            block
            :loading="installing"
            :disabled="!installUrl.trim()"
            @tap="doInstallFromUrl"
          >
            安装
          </wd-button>
        </view>

        <view v-else class="install-content">
          <textarea
            v-model="pasteCode"
            class="install-textarea"
            placeholder="粘贴插件 JavaScript 代码"
            placeholder-class="input-placeholder"
          />
          <wd-button
            block
            :disabled="!pasteCode.trim()"
            @tap="doInstallFromPaste"
          >
            安装
          </wd-button>
        </view>

        <view v-if="installError" class="error-text">{{ installError }}</view>
      </view>
    </wd-action-sheet>

    <!-- 订阅源弹窗 -->
    <wd-action-sheet v-model="showSubscribeSheet" title="订阅插件源">
      <view class="install-sheet">
        <view class="install-content">
          <input
            v-model="subscribeUrl"
            class="install-input"
            placeholder="订阅源 URL（留空使用官方源）"
            placeholder-class="input-placeholder"
          />
          <text class="subscribe-hint">
            官方源：{{ officialSubscribeUrl }}
          </text>
          <wd-button
            block
            :loading="subscribing"
            @tap="doSubscribe"
          >
            订阅并安装全部
          </wd-button>
        </view>
        <view v-if="subscribeError" class="error-text">{{ subscribeError }}</view>
      </view>
    </wd-action-sheet>
  </view>
</template>

<style scoped>
.plugin-page {
  min-height: 100vh;
  background: var(--zy-bg);
  padding-bottom: 40rpx;
}

.header {
  padding: 24rpx 32rpx 32rpx;
}

.header-title {
  font-size: 40rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.header-subtitle {
  margin-top: 8rpx;
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

/* ─── 操作栏 ─────────────────────────────────────────── */
.action-bar {
  display: flex;
  gap: 24rpx;
  padding: 0 32rpx 24rpx;
}

.action-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10rpx;
  padding: 20rpx 0;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 14rpx;
}

.action-text {
  font-size: 26rpx;
  color: var(--zy-text);
}

/* ─── 插件列表 ───────────────────────────────────────── */
.plugin-list {
  margin: 0 32rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  overflow: hidden;
}

.plugin-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx 28rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.plugin-row:last-child {
  border-bottom: none;
}

.plugin-info {
  flex: 1;
  min-width: 0;
}

.plugin-name {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.plugin-meta {
  display: block;
  margin-top: 6rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-actions {
  display: flex;
  align-items: center;
  gap: 16rpx;
  flex-shrink: 0;
  margin-left: 16rpx;
}

.icon-btn {
  padding: 8rpx;
}

/* ─── 空状态 ─────────────────────────────────────────── */
.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120rpx 0;
}

.empty-text {
  margin-top: 24rpx;
  font-size: 28rpx;
  color: var(--zy-text);
}

.empty-hint {
  margin-top: 8rpx;
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

/* ─── 安装弹窗 ───────────────────────────────────────── */
.install-sheet {
  padding: 24rpx 32rpx 40rpx;
}

.tab-bar {
  display: flex;
  gap: 32rpx;
  margin-bottom: 24rpx;
}

.tab-item {
  font-size: 28rpx;
  color: var(--zy-text-dim);
  padding-bottom: 8rpx;
  border-bottom: 2rpx solid transparent;
}

.tab-item.active {
  color: var(--zy-accent);
  border-bottom-color: var(--zy-accent);
}

.install-content {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

.install-input {
  width: 100%;
  padding: 20rpx;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  font-size: 26rpx;
  color: var(--zy-text);
  box-sizing: border-box;
}

.install-textarea {
  width: 100%;
  min-height: 240rpx;
  padding: 20rpx;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  font-size: 24rpx;
  color: var(--zy-text);
  box-sizing: border-box;
}

.input-placeholder {
  color: var(--zy-text-dim);
}

.subscribe-hint {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  word-break: break-all;
}

.error-text {
  margin-top: 16rpx;
  font-size: 24rpx;
  color: var(--zy-danger, #e5484d);
}
</style>
