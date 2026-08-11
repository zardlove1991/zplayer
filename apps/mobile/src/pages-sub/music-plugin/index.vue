<script setup lang="ts">
/**
 * 音乐插件管理
 *
 * 功能：
 *   - 已安装插件列表（启用/禁用切换、删除、导出）
 *   - 插件由聚合插件（WebDAV 拉取）自动安装，不再支持手动安装 / 订阅
 */
import { useMusicPluginStore } from '@zplayer/shared/music/pluginEngine'
import type { StoredPlugin } from '@zplayer/shared/music/pluginEngine'
import { useMusicStore } from '@zplayer/shared/music'

definePage({
  style: {
    navigationBarTitleText: '音乐插件',
    navigationStyle: 'custom',
  },
})

const pluginStore = useMusicPluginStore()
const musicStore = useMusicStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── 操作 ───────────────────────────────────────────────
function togglePlugin(plugin: StoredPlugin) {
  pluginStore.setPluginEnabled(plugin.hash, !plugin.enabled)
}

function deletePlugin(plugin: StoredPlugin) {
  // 当前正在播放该源时给更醒目警告：删除后下一首切歌会找不到 adapter
  const playing = musicStore.currentSong?.source === plugin.platform
  uni.showModal({
    title: '删除插件',
    content: playing
      ? `插件「${plugin.platform}」正在播放，删除后切换下一首将无法获取播放地址，仍要删除？`
      : `确定删除插件「${plugin.platform}」？`,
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
</script>

<template>
  <view class="plugin-page">
    <view class="header" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
      <view class="header-title">音乐插件</view>
      <view class="header-subtitle">已安装 {{ pluginStore.plugins.length }} 个插件 · 占用 {{ formatStorage(pluginStore.storageUsage) }}</view>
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
      <text class="empty-hint">拉取聚合插件后会自动安装内置音乐源</text>
    </view>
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
</style>