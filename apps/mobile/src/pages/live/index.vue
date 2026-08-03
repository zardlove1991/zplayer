<template>
  <view class="live-page">
    <view class="status-bar-spacer" :style="{ height: `${statusBarHeight}px` }" />

    <!-- Header -->
    <view class="live-header">
      <text class="live-title">直播</text>
      <view class="header-actions">
        <view class="icon-btn" @tap="openSourceManager">
          <wd-icon name="add" size="22px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <!-- Empty: no source -->
    <view v-if="!iptvStore.sources.length" class="live-empty">
      <view class="empty-icon-wrap">
        <wd-icon name="play-circle-stroke" size="64px" color="var(--zy-accent)" />
      </view>
      <text class="empty-title">还没有直播源</text>
      <text class="empty-desc">添加 IPTV 直播源开始看电视</text>
      <view class="empty-action" @tap="openSourceManager">
        <text class="empty-action-text">添加直播源</text>
      </view>
    </view>

    <!-- Empty: no channels loaded -->
    <view v-else-if="!channelStore.channels.length && !loading" class="live-empty">
      <view class="empty-icon-wrap">
        <wd-icon name="play-circle-stroke" size="48px" color="var(--zy-text-dim)" />
      </view>
      <text class="empty-title">暂无频道</text>
      <text class="empty-desc">点击右上角刷新直播源</text>
    </view>

    <!-- Loading -->
    <view v-else-if="loading" class="live-loading">
      <view class="loading-spinner" />
      <text class="loading-text">正在加载频道...</text>
    </view>

    <!-- Dual-column layout: left groups + right channels -->
    <view v-else class="live-body">
      <!-- Left: group sidebar -->
      <scroll-view scroll-y class="group-sidebar" :scroll-into-view="scrollIntoGroupId">
        <view
          v-for="g in channelStore.groups"
          :id="`group-${g}`"
          :key="g"
          class="group-item"
          :class="{ active: activeGroup === g }"
          @tap="selectGroup(g)"
        >
          <text class="group-name">{{ g }}</text>
          <text class="group-count">{{ channelStore.getChannelsByGroup(g).length }}</text>
        </view>
      </scroll-view>

      <!-- Right: channel list -->
      <scroll-view scroll-y class="channel-panel" :scroll-into-view="scrollIntoChannelId">
        <view
          v-for="ch in activeChannels"
          :id="`ch-${ch.id}`"
          :key="ch.id"
          class="channel-item"
          :class="{ playing: playingChannelId === ch.id }"
          @tap="playChannel(ch)"
        >
          <view v-if="ch.logo || ch.routes[0]?.logo" class="channel-logo-wrap">
            <image class="channel-logo" :src="proxyResourceUrl(ch.logo || ch.routes[0]?.logo || '')" mode="aspectFill" />
          </view>
          <view v-else class="channel-logo-placeholder">
            <text class="channel-logo-text">{{ ch.name.slice(0, 1) }}</text>
          </view>
          <view class="channel-info">
            <text class="channel-name">{{ ch.name }}</text>
            <template v-if="ch.tvgId && epgCurrent.get(ch.tvgId)">
              <text class="channel-now">{{ epgCurrent.get(ch.tvgId)?.title }}</text>
              <view class="channel-progress">
                <!-- 用 key 在节目切换时强制重建（避免旧 width transition 到 0%） -->
                <view
                  :key="ch.tvgId + '-' + epgCurrent.get(ch.tvgId)?.start"
                  class="channel-progress-bar"
                  :style="{ width: (epgStore.progress(epgCurrent.get(ch.tvgId)) * 100) + '%' }"
                />
              </view>
            </template>
          </view>
          <text v-if="ch.routes.length > 1" class="channel-routes">{{ ch.routes.length }}线</text>
          <view v-if="playingChannelId === ch.id" class="playing-indicator">
            <view class="playing-dot" />
          </view>
        </view>
      </scroll-view>
    </view>

    <!-- Source Manager Popup -->
    <wd-popup v-model="showSourcePopup" position="bottom" :safe-area-inset-bottom="true" :z-index="500" custom-style="border-radius: 24rpx 24rpx 0 0; max-height: 80vh;">
      <view class="source-popup">
        <view class="source-popup-header">
          <text class="source-popup-title">直播源管理</text>
          <view class="source-popup-close" @tap="showSourcePopup = false">
            <wd-icon name="close" size="20px" color="var(--zy-text-dim)" />
          </view>
        </view>

        <!-- Existing sources -->
        <view v-for="src in iptvStore.sources" :key="src.id" class="source-row">
          <view class="source-indicator" :class="{ on: src.id === iptvStore.currentSourceId }" />
          <view class="source-info" @tap="switchSource(src.id)">
            <text class="source-name">{{ src.name }}</text>
            <text class="source-url">{{ src.url }}</text>
          </view>
          <view class="source-actions">
            <view class="source-action-btn" @tap="syncSource(src.id)">
              <wd-icon name="refresh" size="18px" color="var(--zy-text-secondary)" />
            </view>
            <view class="source-action-btn" @tap="deleteSource(src.id)">
              <wd-icon name="delete" size="18px" color="#ef4444" />
            </view>
          </view>
        </view>

        <!-- Add new source -->
        <view class="add-source-form">
          <wd-input
            v-model="newName"
            label="名称"
            label-width="80rpx"
            placeholder="如：我的直播源"
            clearable
            :cursor-spacing="20"
          />
          <wd-input
            v-model="newUrl"
            label="地址"
            label-width="80rpx"
            placeholder="TXT 直播源 URL"
            clearable
            :cursor-spacing="20"
          />
          <view class="form-submit" :class="{ disabled: !canAddSource }" @tap="addSource">
            <text class="form-submit-text">添加</text>
          </view>
        </view>
      </view>
    </wd-popup>
  </view>
</template>

<script setup lang="ts">
import type { Channel } from '@/types/iptv'
import { useIptvStore } from '@/stores/iptv'
import { useChannelStore } from '@/stores/channel'
import { useEpgStore } from '@/stores/epg'
import { detectIptvFormat, parseM3uSource, parseTxtSource } from '@/utils/iptvParser'
import { http, proxyResourceUrl } from '@/api/http'

definePage({
  layout: 'tabbar',
  style: {
    navigationBarTitleText: '直播',
    navigationStyle: 'custom',
  },
})

const iptvStore = useIptvStore()
const channelStore = useChannelStore()
const epgStore = useEpgStore()

const { statusBarHeight } = useStatusBar()
const loading = ref(false)
const activeGroup = ref('')
const playingChannelId = ref('')
const scrollIntoGroupId = ref('')
const scrollIntoChannelId = ref('')
const showSourcePopup = ref(false)

// 每 60s 触发一次响应式更新（节目边界 / 进度前进）
const nowTick = ref(Date.now())
let epgTimer: ReturnType<typeof setInterval> | null = null

const newName = ref('')
const newUrl = ref('')
const canAddSource = computed(() => newName.value.trim() && newUrl.value.trim())

// 当前正在播的节目 Map（O(1) lookup，60s 跟随 nowTick 自动更新）
const epgCurrent = computed(() => {
  void nowTick.value // 显式读 nowTick 触发响应式
  return epgStore.indexedByChannel()
})

const activeChannels = computed(() => {
  if (!activeGroup.value) return []
  return channelStore.getChannelsByGroup(activeGroup.value)
})

function selectGroup(g: string) {
  activeGroup.value = g
}

async function syncSource(sourceId: string) {
  const source = iptvStore.sources.find(s => s.id === sourceId)
  if (!source) return

  loading.value = true
  try {
    const resp = await http<string>({ url: source.url })
    const format = detectIptvFormat(resp.data)
    let channels: Channel[]
    let epgUrl: string | undefined
    if (format === 'm3u') {
      const parsed = parseM3uSource(resp.data, source.id)
      channels = parsed.channels
      epgUrl = parsed.epgUrl
    }
    else {
      channels = parseTxtSource(resp.data, source.id)
    }
    channelStore.removeChannelsBySource(source.id)
    channelStore.setChannels([...channelStore.channels.filter(c => c.iptvSourceId !== sourceId), ...channels])
    iptvStore.updateSource(source.id, {
      lastSyncAt: Date.now(),
      ...(epgUrl ? { epgUrl } : {}),
    })

    if (channels.length) {
      activeGroup.value = channels[0].group
    }
    uni.showToast({ title: `已加载 ${channels.length} 个频道`, icon: 'none' })

    if (epgUrl) {
      epgStore.ensureLoaded(epgUrl).catch(() => { /* 静默 */ })
    }
  }
  catch (e: any) {
    uni.showToast({ title: '加载失败', icon: 'none' })
  }
  finally {
    loading.value = false
  }
}

function switchSource(sourceId: string) {
  // 切源时清空旧 EPG，避免内存里残留上一个源的节目数据
  epgStore.clear()
  iptvStore.setCurrentSource(sourceId)
  const hasChannels = channelStore.channels.some(c => c.iptvSourceId === sourceId)
  if (!hasChannels) {
    syncSource(sourceId)
  }
  else {
    const groups = channelStore.groups
    if (groups.length) activeGroup.value = groups[0]
  }
  showSourcePopup.value = false
}

function deleteSource(sourceId: string) {
  iptvStore.removeSource(sourceId)
  channelStore.removeChannelsBySource(sourceId)
}

function addSource() {
  if (!canAddSource.value) return
  const id = `iptv_${Date.now()}`
  iptvStore.addSource({
    id,
    name: newName.value.trim(),
    url: newUrl.value.trim(),
    type: 'remote',
    enabled: true,
  })
  newName.value = ''
  newUrl.value = ''
  syncSource(id)
  showSourcePopup.value = false
}

function openSourceManager() {
  showSourcePopup.value = true
}

function playChannel(ch: Channel) {
  playingChannelId.value = ch.id
  const url = ch.routes[0].url
  const routeCount = ch.routes.length
  const params = [
    `name=${encodeURIComponent(ch.name)}`,
    `url=${encodeURIComponent(url)}`,
    `channelId=${encodeURIComponent(ch.id)}`,
    `routes=${encodeURIComponent(JSON.stringify(ch.routes))}`,
    `group=${encodeURIComponent(ch.group)}`,
    ...(ch.tvgId ? [`tvgId=${encodeURIComponent(ch.tvgId)}`] : []),
  ].join('&')
  uni.navigateTo({ url: `/pages-sub/live-player/index?${params}` })
}

onMounted(() => {
  epgTimer = setInterval(() => {
    nowTick.value = Date.now()
  }, 60_000)
})

onUnmounted(() => {
  if (epgTimer) {
    clearInterval(epgTimer)
    epgTimer = null
  }
})

onShow(() => {
  if (iptvStore.currentSource && !channelStore.channels.some(c => c.iptvSourceId === iptvStore.currentSourceId)) {
    syncSource(iptvStore.currentSourceId)
  }
  else if (channelStore.groups.length && !activeGroup.value) {
    activeGroup.value = channelStore.groups[0]
  }
  // 立即刷新一次（用户切回来时进度条不要等下一分钟）
  nowTick.value = Date.now()
})
</script>

<style lang="scss" scoped>
.live-page {
  height: 100vh;
  overflow: hidden;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.status-bar-spacer {
  flex-shrink: 0;
  background: var(--zy-bg);
}

.live-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
  flex-shrink: 0;
}

.live-title {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 20rpx;
}

.icon-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--zy-border);
}

/* Empty & Loading */
.live-empty,
.live-loading {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding-bottom: 120rpx;
}

.empty-icon-wrap {
  position: relative;
  margin-bottom: 32rpx;

  &::after {
    content: '';
    position: absolute;
    inset: -20rpx;
    border-radius: 50%;
    background: color-mix(in srgb, var(--zy-accent) 15%, transparent);
    filter: blur(20rpx);
  }
}

.empty-title {
  font-size: 34rpx;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 12rpx;
}

.empty-desc {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  margin-bottom: 40rpx;
}

.empty-action {
  padding: 20rpx 64rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
}

.empty-action-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
}

.loading-spinner {
  width: 48rpx;
  height: 48rpx;
  border: 4rpx solid rgba(var(--zy-accent-rgb), 0.2);
  border-top-color: var(--zy-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  margin-bottom: 20rpx;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.loading-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* Dual-column layout */
.live-body {
  flex: 1;
  display: flex;
  overflow: hidden;
}

.group-sidebar {
  width: 180rpx;
  flex-shrink: 0;
  background: var(--zy-bg-card);
  border-right: 1rpx solid var(--zy-border);
  height: 100%;
}

.group-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 20rpx 8rpx;
  border-left: 4rpx solid transparent;
  transition: all 0.15s;

  &.active {
    background: var(--zy-bg);
    border-left-color: var(--zy-accent);

    .group-name {
      color: var(--zy-accent);
      font-weight: 600;
    }

    .group-count {
      color: var(--zy-accent);
    }
  }
}

.group-name {
  font-size: 24rpx;
  color: var(--zy-text);
  text-align: center;
  line-height: 1.3;
}

.group-count {
  font-size: 18rpx;
  color: var(--zy-text-dim);
  margin-top: 4rpx;
}

.channel-panel {
  flex: 1;
  height: 100%;
  padding: 0 12rpx;
}

.channel-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 20rpx 16rpx;
  border-bottom: 1rpx solid var(--zy-border);
  position: relative;

  &:active {
    background: rgba(0, 0, 0, 0.03);
  }

  &.playing {
    background: rgba(var(--zy-accent-rgb), 0.06);
  }
}

.channel-logo-wrap {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--zy-bg-card);
}

.channel-logo {
  width: 100%;
  height: 100%;
}

.channel-logo-placeholder {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(var(--zy-accent-rgb), 0.1);
  flex-shrink: 0;
}

.channel-logo-text {
  font-size: 24rpx;
  font-weight: 600;
  color: var(--zy-accent);
}

.channel-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  overflow: hidden;
}

.channel-now {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.3;
}

.channel-progress {
  width: 100%;
  height: 4rpx;
  background: var(--zy-border);
  border-radius: 2rpx;
  overflow: hidden;
  margin-top: 2rpx;
}

.channel-progress-bar {
  height: 100%;
  background: var(--zy-accent);
  transition: width 0.6s linear;
}

.channel-name {
  flex: 1;
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.channel-routes {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  background: var(--zy-bg-card);
  padding: 4rpx 12rpx;
  border-radius: 8rpx;
  flex-shrink: 0;
}

.playing-indicator {
  flex-shrink: 0;
  width: 16rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.playing-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: #ef4444;
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.8); }
}

/* Source Popup */
.source-popup {
  padding: 32rpx;
}

.source-popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24rpx;
}

.source-popup-title {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.source-popup-close {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.source-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 20rpx 0;
  border-bottom: 1rpx solid var(--zy-border);
}

.source-indicator {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: var(--zy-text-dim);
  flex-shrink: 0;

  &.on {
    background: var(--zy-accent);
    box-shadow: 0 0 12rpx rgba(var(--zy-accent-rgb), 0.4);
  }
}

.source-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  overflow: hidden;
}

.source-name {
  font-size: 28rpx;
  color: var(--zy-text);
  font-weight: 500;
}

.source-url {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-actions {
  display: flex;
  gap: 8rpx;
}

.source-action-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--zy-bg-card);
}

.add-source-form {
  margin-top: 28rpx;
  padding-top: 24rpx;
  border-top: 1rpx solid var(--zy-border);
}

.form-field {
  margin-bottom: 20rpx;
}

.form-label {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  margin-bottom: 8rpx;
  display: block;
}

.form-input {
  width: 100%;
  padding: 20rpx 24rpx;
  font-size: 28rpx;
  color: var(--zy-text);
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 12rpx;
  box-sizing: border-box;
}

.form-submit {
  margin-top: 24rpx;
  padding: 24rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
  text-align: center;

  &.disabled {
    opacity: 0.4;
    pointer-events: none;
  }
}

.form-submit-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-bg);
}
</style>
