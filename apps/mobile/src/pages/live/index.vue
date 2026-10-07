<script setup lang="ts">
import type { Channel  } from '@zplayer/shared/live'
import { detectIptvFormat, dotClassFor , formatRelativeTime , isSyncStale , parseM3uSource , parseTxtSource, pruneOrphans, useChannelStore, useEpgStore , useIptvStore , useLiveHealth, useLiveHealthStore  } from '@zplayer/shared/live'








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
const liveHealthStore = useLiveHealthStore()
const { checkOne, checkAllInBackground } = useLiveHealth()

const { statusBarHeight } = useStatusBar()
const loading = ref(false)
const activeGroup = ref('')
const playingChannelId = ref('')
const scrollIntoGroupId = ref('')
const scrollIntoChannelId = ref('')
const showSourcePopup = ref(false)

// 直播源健康检测详情（色点 → action sheet）
const liveHealthVisible = ref(false)
const liveHealthDotSourceId = ref('')

const liveHealthContent = computed(() => {
  if (!liveHealthDotSourceId.value) return null
  const r = liveHealthStore.results[liveHealthDotSourceId.value]
  if (!r) return null
  return {
    sourceName: iptvStore.sources.find(s => s.id === liveHealthDotSourceId.value)?.name ?? '',
    status: r.status,
    latencyMs: r.latencyMs,
    channelCount: r.channelCount,
    error: r.error,
    capabilities: r.capabilities,
    checkedAt: r.checkedAt,
  }
})

const checkingAll = computed(() => Object.keys(liveHealthStore.isChecking).length > 0)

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

// Map 以 EPG 真实 channelId 为键，tvg-id 对不上时按归一化频道名次级解析
function channelEpgCurrent(ch: Channel) {
  return epgCurrent.value.get(epgStore.resolveChannelKey(ch.tvgId || ''))
}

const activeChannels = computed(() => {
  if (!activeGroup.value) return []
  return channelStore.getChannelsByGroup(activeGroup.value)
})

function selectGroup(g: string) {
  activeGroup.value = g
}

async function syncSource(sourceId: string, options: { background?: boolean } = {}) {
  const source = iptvStore.sources.find(s => s.id === sourceId)
  if (!source) return

  // 后台模式（过期自动重同步）：频道已在渲染，不打 loading / 不弹 toast / 不抢分组
  if (!options.background) loading.value = true
  try {
    const resp = await http<string>({ url: source.url })
    // 非 2xx 直接报 HTTP 状态，别把 502 错误页 body 当列表解析成「已加载 0 个频道」
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw new Error(`HTTP ${resp.statusCode}`)
    }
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
    channelStore.setChannels([...channelStore.channels.filter(c => c.iptvSourceId !== sourceId), ...channels])
    iptvStore.updateSource(source.id, {
      lastSyncAt: Date.now(),
      ...(epgUrl ? { epgUrl } : {}),
    })

    if (channels.length && !options.background) {
      activeGroup.value = channels[0].group
    }
    else if (options.background && sourceId === iptvStore.currentSourceId
      && (!activeGroup.value || !channels.some(c => c.group === activeGroup.value))) {
      // 浏览中的分组被上游删掉/改名：后台刷新别留空白面板（对齐桌面 syncSource 的守卫）
      activeGroup.value = channels[0]?.group ?? ''
    }
    if (!options.background) {
      uni.showToast({ title: `已加载 ${channels.length} 个频道`, icon: 'none' })
    }

    if (epgUrl) {
      epgStore.ensureLoaded(epgUrl).catch(() => { /* 静默 */ })
    }
  }
  catch (e: any) {
    // 后台失败静默留痕（源服务器不可达是常态，别每次切 tab 都弹错误）
    if (options.background) console.warn('[live] 过期源后台重同步失败:', e?.message || e)
    else uni.showToast({ title: `加载失败: ${e?.message || '未知错误'}`.slice(0, 40), icon: 'none' })
  }
  finally {
    if (!options.background) loading.value = false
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
  // 删除的恰是当前分组时，回退到第一个分组
  if (!channelStore.groups.includes(activeGroup.value)) {
    activeGroup.value = channelStore.groups[0] || ''
  }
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

function channelCountOf(sourceId: string): number {
  return channelStore.channels.filter(c => c.iptvSourceId === sourceId).length
}

function formatSyncTime(ts?: number): string {
  if (!ts) return '未同步'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 启动后执行后台健康检测（fire-and-forget）。先清已删源的孤儿记录（对齐 video/novel/comic 启动约定） */
function startBackgroundHealthCheck() {
  const iptvStore = useIptvStore()
  const liveHealthStore = useLiveHealthStore()
  liveHealthStore.results = pruneOrphans(liveHealthStore.results, iptvStore.sources.map(s => s.id))
  checkAllInBackground()
}

/** 源管理弹窗「全部检测」 */
function runAllChecks() {
  checkAllInBackground()
  uni.showToast({ title: '正在后台检测全部直播源...', icon: 'none' })
}

/** 点色点查看健康详情（action sheet） */
function onDotTap(src: { id: string, enabled: boolean }) {
  if (!src.enabled) {
    uni.showToast({ title: '此源已禁用，无需检测', icon: 'none' })
    return
  }
  liveHealthDotSourceId.value = src.id
  liveHealthVisible.value = true
}

async function onRefreshFromPopover() {
  if (!liveHealthDotSourceId.value) return
  await checkOne(liveHealthDotSourceId.value)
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
  startBackgroundHealthCheck()
})

onUnmounted(() => {
  if (epgTimer) {
    clearInterval(epgTimer)
    epgTimer = null
  }
})

// 旧版本同步的源没有存 epgUrl：补一次同步把它带回来（每源每实例只试一次，tab 页不销毁）
const epgBackfillTried = new Set<string>()
// 过期源自动重同步（对齐桌面 Live.vue onActivated）：每源每实例只试一次，
// 服务器不可达时不要每次切 tab 都白打一发请求
const staleResyncTried = new Set<string>()

onShow(() => {
  const source = iptvStore.currentSource
  if (source && !channelStore.channels.some(c => c.iptvSourceId === iptvStore.currentSourceId)) {
    syncSource(iptvStore.currentSourceId)
  }
  else if (source) {
    if (channelStore.groups.length && !activeGroup.value) {
      activeGroup.value = channelStore.groups[0]
    }
    // 频道缓存命中时不再走同步路径，EPG 需要在这里补拉（store 内幂等）
    if (source.epgUrl) {
      epgStore.ensureLoaded(source.epgUrl).catch(() => { /* 静默 */ })
    }
    else if (channelStore.channels.some(c => c.iptvSourceId === source.id) && !epgBackfillTried.has(source.id)) {
      epgBackfillTried.add(source.id)
      staleResyncTried.add(source.id) // 前台同步本身会刷新 lastSyncAt，别再并发一发后台的
      void syncSource(source.id)
    }
    // 频道在但源已过期（如隔了多天再打开）：后台静默重同步一次，把 catchup
    // 模板 / 最新频道分组 / epgUrl 带回来，用户不用记得手动点同步
    if (isSyncStale(source) && !staleResyncTried.has(source.id) && channelStore.channels.some(c => c.iptvSourceId === source.id)) {
      staleResyncTried.add(source.id)
      void syncSource(source.id, { background: true })
    }
  }
  // 立即刷新一次（用户切回来时进度条不要等下一分钟）
  nowTick.value = Date.now()
})
</script>

<template>
  <view class="live-page">
    <view class="status-bar-spacer" :style="{ height: `${statusBarHeight}px` }" />

    <!-- Header -->
    <view class="live-header">
      <text class="live-title">
        直播
      </text>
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
      <text class="empty-title">
        还没有直播源
      </text>
      <text class="empty-desc">
        添加 IPTV 直播源开始看电视
      </text>
      <view class="empty-actions">
        <view class="empty-action primary" @tap="openSourceManager">
          <text class="empty-action-text">
            手动添加
          </text>
        </view>
      </view>
    </view>

    <!-- Empty: no channels loaded -->
    <view v-else-if="!channelStore.channels.length && !loading" class="live-empty">
      <view class="empty-icon-wrap">
        <wd-icon name="play-circle-stroke" size="48px" color="var(--zy-text-dim)" />
      </view>
      <text class="empty-title">
        暂无频道
      </text>
      <text class="empty-desc">
        点击右上角刷新直播源
      </text>
    </view>

    <!-- Loading：双栏骨架（分组侧栏 + 频道行，与真实布局同形） -->
    <view v-else-if="loading" class="live-body">
      <view class="group-sidebar">
        <view v-for="i in 8" :key="i" class="zy-skel skel-group-pill" />
      </view>
      <view class="channel-panel">
        <view v-for="i in 10" :key="i" class="skel-channel-row">
          <view class="zy-skel skel-channel-logo" />
          <view class="skel-channel-lines">
            <view class="zy-skel skel-channel-name" />
            <view class="zy-skel skel-channel-sub" />
          </view>
        </view>
      </view>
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
          <text class="group-name">
            {{ g }}
          </text>
          <text class="group-count">
            {{ channelStore.getChannelsByGroup(g).length }}
          </text>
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
            <text class="channel-logo-text">
              {{ ch.name.slice(0, 1) }}
            </text>
          </view>
          <view class="channel-info">
            <text class="channel-name">
              {{ ch.name }}
            </text>
            <template v-if="ch.tvgId && channelEpgCurrent(ch)">
              <text class="channel-now">
                {{ channelEpgCurrent(ch)?.title }}
              </text>
              <view class="channel-progress">
                <!-- 用 key 在节目切换时强制重建（避免旧 width transition 到 0%） -->
                <view
                  :key="`${ch.tvgId }-${ channelEpgCurrent(ch)?.start}`"
                  class="channel-progress-bar"
                  :style="{ width: `${epgStore.progress(channelEpgCurrent(ch)) * 100 }%` }"
                />
              </view>
            </template>
          </view>
          <text v-if="ch.routes.length > 1" class="channel-routes">
            {{ ch.routes.length }}线
          </text>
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
          <text class="source-popup-title">
            直播源管理
          </text>
          <view class="source-popup-close" @tap="showSourcePopup = false">
            <wd-icon name="close" size="20px" color="var(--zy-text-dim)" />
          </view>
        </view>

        <!-- Source toolbar -->
        <view class="source-toolbar">
          <view class="source-toolbar-btn" :class="{ disabled: checkingAll }" @tap="runAllChecks">
            <wd-icon name="refresh" size="16px" color="var(--zy-accent)" />
            <text class="source-toolbar-text">
              {{ checkingAll ? '检测中...' : '全部检测' }}
            </text>
          </view>
        </view>

        <!-- Existing sources -->
        <view v-for="src in iptvStore.sources" :key="src.id" class="source-row">
          <view class="source-indicator" :class="{ on: src.id === iptvStore.currentSourceId }" />
          <view
            class="health-dot"
            :class="dotClassFor(src.id, liveHealthStore.results)"
            @tap.stop="onDotTap(src)"
          />
          <view class="source-info" @tap="switchSource(src.id)">
            <text class="source-name">
              {{ src.name }}
            </text>
            <text class="source-url">
              {{ src.url }}
            </text>
            <text class="source-meta">
              {{ formatSyncTime(src.lastSyncAt) }} · {{ channelCountOf(src.id) }} 频道
              <template v-if="src.id === iptvStore.currentSourceId">
                · 当前
              </template>
            </text>
            <text v-if="isSyncStale(src)" class="source-stale">
              源可能过期，点击刷新
            </text>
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
            <text class="form-submit-text">
              添加
            </text>
          </view>
        </view>
      </view>
    </wd-popup>

    <!-- 直播源健康检测详情 -->
    <wd-action-sheet
      v-model="liveHealthVisible"
      :title="liveHealthContent ? `${liveHealthContent.sourceName} 健康状态` : '健康状态'"
    >
      <view v-if="liveHealthContent" class="health-detail">
        <view v-if="liveHealthContent.status === 'healthy'" class="health-row health-ok">
          <text class="health-status">
            健康
          </text>
          <text class="health-metric">
            延迟 {{ liveHealthContent.latencyMs }}ms · {{ liveHealthContent.channelCount ?? '--' }} 频道
          </text>
        </view>
        <view v-else-if="liveHealthContent.status === 'degraded'" class="health-row health-warn">
          <text class="health-status">
            部分能力异常
          </text>
          <view v-if="liveHealthContent.capabilities" class="health-caps">
            <text class="cap-item" :class="liveHealthContent.capabilities.list === 'fail' ? 'cap-fail' : 'cap-ok'">
              列表 {{ liveHealthContent.capabilities.list === 'fail' ? '✗' : '✓' }}
            </text>
            <text class="cap-item" :class="liveHealthContent.capabilities.stream === 'fail' ? 'cap-fail' : 'cap-ok'">
              播放 {{ liveHealthContent.capabilities.stream === 'fail' ? '✗' : '✓' }}
            </text>
          </view>
          <text v-if="liveHealthContent.error" class="health-error">
            {{ liveHealthContent.error }}
          </text>
        </view>
        <view v-else-if="liveHealthContent.status === 'unhealthy'" class="health-row health-bad">
          <text class="health-status">
            检测失败
          </text>
          <text class="health-error">
            {{ liveHealthContent.error }}
          </text>
        </view>
        <view class="health-time">
          检测于 {{ formatRelativeTime(liveHealthContent.checkedAt) }}
        </view>
        <view class="health-actions">
          <wd-button size="small" plain :loading="liveHealthStore.isCheckingId(liveHealthDotSourceId)" @tap="onRefreshFromPopover">
            重新检测
          </wd-button>
        </view>
      </view>
      <view v-else class="health-empty">
        <text>尚未检测</text>
      </view>
    </wd-action-sheet>
  </view>
</template>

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

/* Empty */
.live-empty {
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

.empty-actions {
  display: flex;
  align-items: center;
  gap: 24rpx;
}

.empty-action {
  padding: 20rpx 48rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 48rpx;

  &.primary {
    background: var(--zy-accent);
    border-color: var(--zy-accent);

    .empty-action-text {
      color: var(--zy-bg);
    }
  }
}

.empty-action-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-accent);
}

/* 骨架屏（加载频道占位，尺寸对齐分组项 + 频道行） */
.skel-group-pill {
  width: 120rpx;
  height: 52rpx;
  margin: 20rpx auto;
}

.skel-channel-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 20rpx 16rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.skel-channel-logo {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  flex-shrink: 0;
}

.skel-channel-lines {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}

.skel-channel-name {
  width: 48%;
  height: 28rpx;
}

.skel-channel-sub {
  width: 72%;
  height: 20rpx;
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

/* Source toolbar */
.source-toolbar {
  display: flex;
  align-items: center;
  gap: 16rpx;
  margin-bottom: 8rpx;
}

.source-toolbar-btn {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 12rpx 24rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;

  &.disabled {
    opacity: 0.5;
    pointer-events: none;
  }
}

.source-toolbar-text {
  font-size: 24rpx;
  color: var(--zy-accent);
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
.source-meta {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source-stale {
  font-size: 20rpx;
  color: #ffa726;
  margin-top: 4rpx;
}

/* 健康检测色点（对齐视频模块 site-health） */
.health-dot {
  width: 16rpx;
  height: 16rpx;
  border-radius: 50%;
  margin-right: 8rpx;
  flex-shrink: 0;
  transition: background-color 0.2s;
}
.dot-healthy { background: #4caf50; }
.dot-degraded { background: #ffa726; }
.dot-unhealthy { background: #f44336; }
.dot-unknown { background: var(--zy-text-dim); }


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

/* 健康检测详情（action sheet） */
.health-detail {
  padding: 24rpx 32rpx 32rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}
.health-row {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}
.health-status { font-size: 32rpx; font-weight: 600; }
.health-ok .health-status { color: #4caf50; }
.health-warn .health-status { color: #ffa726; }
.health-bad .health-status { color: #f44336; }
.health-caps { display: flex; gap: 24rpx; }
.cap-item { font-size: 26rpx; }
.cap-ok { color: #4caf50; }
.cap-fail { color: #f44336; }
.health-metric { font-size: 26rpx; color: var(--zy-text-secondary); }
.health-error { font-size: 26rpx; color: var(--zy-text-secondary); word-break: break-all; }
.health-time { font-size: 22rpx; color: var(--zy-text-dim); }
.health-actions {
  margin-top: 8rpx;
  display: flex;
  justify-content: center;
}
.health-empty {
  padding: 60rpx 32rpx;
  text-align: center;
  color: var(--zy-text-dim);
  font-size: 26rpx;
}
</style>
