<script setup lang="ts">
import { computed, onActivated, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInput, NModal, NSpin, useMessage } from 'naive-ui'
import { Add, PulseOutline, Refresh, TrashOutline, TvOutline } from '@vicons/ionicons5'
import type { Channel } from '@zplayer/shared/live'
import { isSyncStale } from '@zplayer/shared/live'
import { useIptvStore } from '@zplayer/shared/live'
import { useChannelStore } from '@zplayer/shared/live'
import { useEpgStore } from '@zplayer/shared/live'
import { useLiveHealthStore } from '@zplayer/shared/live'
import { useLiveSourceSync } from '@zplayer/shared/live'
import { proxyResourceUrl } from '@/api/http'
import { useLiveHealth } from '@zplayer/shared/live'
import { dotClassFor } from '@zplayer/shared/live'

// 从 desktop Live.vue 移植 TV 版：
// - 砍：频道测速（zplayer:channel-speed-test IPC）、健康详情 NPopover（焦点穿透风险），
//   健康状态保留色点 + 行内「检测」按钮
// - 新增：分组/频道/弹窗控件全部 v-tv-focus；频道列表分组内分页（每页 100），
//   防止 1000+ 频道全量挂焦点候选导致逐键几何计算卡顿
defineOptions({ name: 'Live' })

const router = useRouter()
const iptvStore = useIptvStore()
const channelStore = useChannelStore()
const epgStore = useEpgStore()
const liveHealthStore = useLiveHealthStore()
const { checkOne, checkAllInBackground } = useLiveHealth()
const { syncSource: syncLiveSource, whenSourceSynced, syncingSourceIds } = useLiveSourceSync()
const message = useMessage()

const loading = shallowRef(false)
const activeGroup = ref('')
const playingChannelId = ref('')
const showSourcePopup = ref(false)

// 每 60s 触发一次响应式更新（节目边界 / 进度前进）
const nowTick = ref(Date.now())
let epgTimer: ReturnType<typeof setInterval> | null = null

const newName = ref('')
const newUrl = ref('')
const canAddSource = computed(() => newName.value.trim() !== '' && newUrl.value.trim() !== '')

// 当前正在播的节目 Map（O(1) lookup，60s 跟随 nowTick 自动更新）
const epgCurrent = computed(() => {
  void nowTick.value // 显式读 nowTick 触发响应式
  return epgStore.indexedByChannel()
})

const currentChannels = computed(() =>
  channelStore.channels.filter(channel => channel.iptvSourceId === iptvStore.currentSourceId),
)

const currentGroups = computed(() => Array.from(new Set(currentChannels.value.map(channel => channel.group))))

const groupCount = (g: string) => currentChannels.value.filter(channel => channel.group === g).length

const activeChannels = computed(() => {
  if (!activeGroup.value) return []
  return currentChannels.value.filter(channel => channel.group === activeGroup.value)
})

// === 焦点性能：分组内分页渲染 ===
const PAGE_SIZE = 100
const visibleCount = ref(PAGE_SIZE)
const visibleChannels = computed(() => activeChannels.value.slice(0, visibleCount.value))
watch(activeGroup, () => {
  visibleCount.value = PAGE_SIZE
})
function loadMoreChannels() {
  visibleCount.value += PAGE_SIZE
}

const isCurrentSourceSyncing = computed(() => syncingSourceIds.value.has(iptvStore.currentSourceId))

function channelCountOf(sourceId: string): number {
  return channelStore.channels.filter(c => c.iptvSourceId === sourceId).length
}

function selectGroup(g: string) {
  activeGroup.value = g
}

async function syncSource(sourceId: string, options: { background?: boolean } = {}) {
  const showPageLoading = !options.background && sourceId === iptvStore.currentSourceId
  if (showPageLoading) loading.value = true
  try {
    const result = await syncLiveSource(sourceId)
    if (!result.ok) {
      message.error(options.background ? `直播源后台刷新失败：${result.error ?? '未知错误'}` : `加载失败：${result.error ?? '未知错误'}`)
      return
    }
    if (
      sourceId === iptvStore.currentSourceId
      && (!activeGroup.value || !result.channels.some(channel => channel.group === activeGroup.value))
    ) {
      activeGroup.value = result.channels[0]?.group ?? ''
    }
    if (!options.background) message.success(`已加载 ${result.channels.length} 个频道`)
  }
  finally {
    if (showPageLoading) loading.value = false
  }
}

function switchSource(sourceId: string) {
  // 切源时清空旧 EPG，避免内存里残留上一个源的节目数据
  epgStore.clear()
  iptvStore.setCurrentSource(sourceId)
  visibleCount.value = PAGE_SIZE
  if (!currentChannels.value.length) {
    syncSource(sourceId)
  }
  else {
    if (!activeGroup.value || !currentGroups.value.includes(activeGroup.value)) {
      activeGroup.value = currentGroups.value[0] ?? ''
    }
  }
  showSourcePopup.value = false
}

function deleteSource(sourceId: string) {
  const wasCurrent = sourceId === iptvStore.currentSourceId
  iptvStore.removeSource(sourceId)
  channelStore.removeChannelsBySource(sourceId)
  if (wasCurrent) epgStore.clear()
  // removeSource 会自动切到 sources[0]：新当前源若从未同步过频道，
  // 自动拉取，否则页面会停在空分组态、必须手动点「刷新」
  const newCurrentId = iptvStore.currentSourceId
  if (wasCurrent && newCurrentId && channelCountOf(newCurrentId) === 0) {
    activeGroup.value = ''
    syncSource(newCurrentId)
  }
  if (!currentGroups.value.includes(activeGroup.value)) {
    activeGroup.value = currentGroups.value[0] || ''
  }
}

function addSource() {
  if (!canAddSource.value) return
  const url = newUrl.value.trim()
  // 按 URL 查重：同一地址重复添加会产生多个同名源、重复拉取频道列表
  if (iptvStore.sources.some(src => src.url === url)) {
    message.warning('该直播源 URL 已存在')
    return
  }
  const id = `iptv_${Date.now()}`
  iptvStore.addSource({
    id,
    name: newName.value.trim(),
    url,
    type: 'remote',
    enabled: true,
  })
  newName.value = ''
  newUrl.value = ''
  syncSource(id)
  showSourcePopup.value = false
}

function formatSyncTime(ts?: number): string {
  if (!ts) return '未同步'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const checkingAll = computed(() => Object.keys(liveHealthStore.isChecking).length > 0)
let playChannelToken = 0

function runAllChecks() {
  checkAllInBackground()
  message.info('正在后台检测全部直播源...')
}

async function playChannel(ch: Channel) {
  const token = ++playChannelToken
  playingChannelId.value = ch.id
  const result = await whenSourceSynced(ch.iptvSourceId)
  if (token !== playChannelToken) return

  const latest = result?.ok
    ? result.channels.find(channel => channel.id === ch.id)
    : channelStore.getChannelById(ch.id)
  if (result?.ok && !latest) {
    message.warning('频道不存在，请刷新直播源')
    return
  }
  const channel = latest ?? ch
  const url = channel.routes[0]?.url || ''
  if (!url) {
    message.warning('频道线路不存在，请刷新直播源')
    return
  }
  router.push({
    name: 'LivePlayer',
    query: {
      name: channel.name,
      url,
      channelId: channel.id,
      routes: JSON.stringify(channel.routes),
      group: channel.group,
      ...(channel.tvgId ? { tvgId: channel.tvgId } : {}),
    },
  })
}

onMounted(() => {
  epgTimer = setInterval(() => {
    nowTick.value = Date.now()
  }, 60_000)
  checkAllInBackground()
})

onUnmounted(() => {
  if (epgTimer) {
    clearInterval(epgTimer)
    epgTimer = null
  }
})

onActivated(() => {
  const source = iptvStore.currentSource
  if (!source) return

  if (!currentChannels.value.length) {
    void syncSource(source.id)
  }
  else {
    if (!activeGroup.value || !currentGroups.value.includes(activeGroup.value)) {
      activeGroup.value = currentGroups.value[0] ?? ''
    }
    // 保留旧频道先可看，后台换新签名，避免 stale 源进播放器后一路 403
    if (isSyncStale(source)) void syncSource(source.id, { background: true })
  }
  nowTick.value = Date.now()
})
</script>

<template>
  <div class="live-page">
    <!-- Header -->
    <header class="live-header">
      <div class="live-header-copy">
        <span class="live-kicker">直播中心</span>
        <span class="live-sep">/</span>
        <h1 class="page-title">直播</h1>
        <span class="live-sep live-sep-dot">·</span>
        <p class="live-desc">IPTV / m3u / TXT 直播源聚合</p>
      </div>
      <div class="live-header-actions">
        <span class="live-badge"><span class="live-dot"></span>直播</span>
        <n-button size="small" type="primary" v-tv-focus @click="showSourcePopup = true">
          <template #icon><n-icon><Add /></n-icon></template>
          添加源
        </n-button>
        <n-button
          size="small"
          quaternary
          v-tv-focus
          :loading="loading || isCurrentSourceSyncing"
          :disabled="!iptvStore.currentSourceId"
          @click="iptvStore.currentSourceId && syncSource(iptvStore.currentSourceId)"
        >
          <template #icon><n-icon><Refresh /></n-icon></template>
          刷新
        </n-button>
      </div>
    </header>

    <!-- Empty: no source -->
    <div v-if="!iptvStore.sources.length" class="live-empty">
      <n-icon size="64" :component="TvOutline" />
      <p class="empty-title">还没有直播源</p>
      <p class="empty-desc">添加 IPTV 直播源开始看电视</p>
      <div class="empty-actions">
        <n-button type="primary" v-tv-focus @click="showSourcePopup = true">手动添加</n-button>
      </div>
    </div>

    <!-- Empty: no channels loaded -->
    <div v-else-if="!channelStore.channels.length && !loading" class="live-empty">
      <n-icon size="48" :component="TvOutline" />
      <p class="empty-title">暂无频道</p>
      <p class="empty-desc">点击「添加源」或「刷新」同步直播源</p>
    </div>

    <!-- Loading -->
    <div v-else-if="loading" class="live-loading">
      <n-spin size="large" />
      <p class="loading-text">正在加载频道...</p>
    </div>

    <!-- 双栏：左分组 + 右频道（焦点几何最近邻天然支持左右穿越） -->
    <div v-else class="live-body">
      <div class="group-sidebar">
        <button
          v-for="g in currentGroups"
          :key="g"
          class="group-item"
          v-tv-focus
          :class="{ active: activeGroup === g }"
          @click="selectGroup(g)"
        >
          <span class="group-name">{{ g }}</span>
          <span class="group-count">{{ groupCount(g) }}</span>
        </button>
      </div>

      <div class="channel-panel">
        <div
          v-for="ch in visibleChannels"
          :key="ch.id"
          class="channel-item"
          v-tv-focus
          :class="{ playing: playingChannelId === ch.id }"
          @click="playChannel(ch)"
        >
          <div v-if="ch.logo || ch.routes[0]?.logo" class="channel-logo-wrap">
            <img class="channel-logo" :src="proxyResourceUrl(ch.logo || ch.routes[0]?.logo || '')" alt="" loading="lazy" />
          </div>
          <div v-else class="channel-logo-placeholder">
            <span class="channel-logo-text">{{ ch.name.slice(0, 1) }}</span>
          </div>
          <div class="channel-info">
            <span class="channel-name">{{ ch.name }}</span>
            <template v-if="ch.tvgId && epgCurrent.get(ch.tvgId)">
              <span class="channel-now">{{ epgCurrent.get(ch.tvgId)?.title }}</span>
              <div class="channel-progress">
                <!-- 用 key 在节目切换时强制重建（避免旧 width transition 回到 0%） -->
                <div
                  :key="ch.tvgId + '-' + epgCurrent.get(ch.tvgId)?.start"
                  class="channel-progress-bar"
                  :style="{ width: (epgStore.progress(epgCurrent.get(ch.tvgId)) * 100) + '%' }"
                />
              </div>
            </template>
          </div>
          <span v-if="ch.routes.length > 1" class="channel-routes">{{ ch.routes.length }}线</span>
          <span v-if="playingChannelId === ch.id" class="playing-indicator"><span class="playing-dot" /></span>
        </div>
        <button
          v-if="activeChannels.length > visibleCount"
          class="load-more"
          v-tv-focus
          @click="loadMoreChannels"
        >
          加载更多（{{ visibleCount }}/{{ activeChannels.length }}）
        </button>
        <n-empty v-if="!activeChannels.length" description="该分组暂无频道" class="group-empty" />
      </div>
    </div>

    <!-- 源管理弹窗（useTvFocus 的 modal 焦点约束已覆盖 n-modal-container） -->
    <n-modal
      v-model:show="showSourcePopup"
      preset="card"
      title="直播源管理"
      :style="{ width: '600px' }"
      :bordered="false"
      size="small"
    >
      <div class="source-toolbar">
        <n-button size="tiny" quaternary v-tv-focus :loading="checkingAll" @click="runAllChecks">
          <template #icon><n-icon><PulseOutline /></n-icon></template>
          全部检测
        </n-button>
      </div>
      <div class="source-list">
        <div v-for="src in iptvStore.sources" :key="src.id" class="source-row">
          <span class="source-indicator" :class="{ on: src.id === iptvStore.currentSourceId }" />
          <span class="health-dot" :class="dotClassFor(src.id, liveHealthStore.results)" :title="src.name" />
          <div class="source-info" v-tv-focus @click="switchSource(src.id)">
            <span class="source-name">{{ src.name }}<template v-if="src.id === iptvStore.currentSourceId">（当前）</template></span>
            <span class="source-url">{{ src.url }}</span>
            <span class="source-meta">
              {{ formatSyncTime(src.lastSyncAt) }} · {{ channelCountOf(src.id) }} 频道
            </span>
            <span v-if="isSyncStale(src)" class="source-stale">源可能过期，点击刷新</span>
          </div>
          <div class="source-actions">
            <n-button
              size="tiny"
              quaternary
              circle
              v-tv-focus
              :loading="liveHealthStore.isSourceChecking(src.id)"
              :disabled="liveHealthStore.isSourceChecking(src.id)"
              title="健康检测"
              @click="checkOne(src.id)"
            >
              <template #icon><n-icon><PulseOutline /></n-icon></template>
            </n-button>
            <n-button
              size="tiny"
              quaternary
              circle
              v-tv-focus
              :loading="syncingSourceIds.has(src.id)"
              :disabled="syncingSourceIds.has(src.id)"
              title="刷新"
              @click="syncSource(src.id)"
            >
              <template #icon><n-icon><Refresh /></n-icon></template>
            </n-button>
            <n-button size="tiny" quaternary circle type="error" v-tv-focus title="删除" @click="deleteSource(src.id)">
              <template #icon><n-icon><TrashOutline /></n-icon></template>
            </n-button>
          </div>
        </div>
      </div>

      <!-- 添加新源 -->
      <div class="add-source-form">
        <div class="form-row">
          <n-input v-model:value="newName" v-tv-focus placeholder="名称，如：我的直播源" />
          <n-input v-model:value="newUrl" v-tv-focus placeholder="TXT / m3u 直播源 URL" />
          <n-button type="primary" v-tv-focus :disabled="!canAddSource" @click="addSource">添加</n-button>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.live-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 18px 24px 26px;
  box-sizing: border-box;
  overflow: hidden;
}

/* === 页面头部 === */
.live-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 12px;
  flex-shrink: 0;
}
.live-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.live-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.live-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 800;
}
.live-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
}
.live-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.live-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
}
.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}

/* === 空态 / 加载 === */
.live-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 0;
}
.empty-title { margin: 8px 0 0; font-size: 16px; font-weight: 700; color: var(--text-primary); }
.empty-desc { margin: 0 0 8px; font-size: 12px; color: var(--text-muted); }

.live-loading {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  min-height: 0;
}
.loading-text { margin: 0; font-size: 12px; color: var(--text-secondary); }

/* === 双栏布局 === */
.live-body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 14px;
}
.group-sidebar {
  width: 180px;
  flex-shrink: 0;
  overflow-y: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.group-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border: none;
  border-left: 3px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: all 0.15s;
}
.group-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.group-item.active {
  background: var(--accent-bg);
  color: var(--accent);
  border-left-color: var(--accent);
}
.group-item.active .group-name { font-weight: 600; }
.group-count { font-size: 10px; color: var(--text-muted); }
.group-item.active .group-count { color: var(--accent); }

.channel-panel {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.channel-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  transition: background 0.12s;
  position: relative;
}
.channel-item:hover, .channel-item.tv-focused { background: var(--bg-hover); }
.channel-item.playing { background: var(--accent-bg); }

.channel-logo-wrap {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}
.channel-logo { width: 100%; height: 100%; object-fit: cover; }
.channel-logo-placeholder {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-bg);
  flex-shrink: 0;
}
.channel-logo-text { font-size: 15px; font-weight: 700; color: var(--accent); }

.channel-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow: hidden;
}
.channel-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.channel-now {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.channel-progress {
  width: 100%;
  height: 3px;
  background: var(--bg-elevated);
  border-radius: 2px;
  overflow: hidden;
}
.channel-progress-bar {
  height: 100%;
  background: var(--accent);
  transition: width 0.6s linear;
}

.channel-routes {
  font-size: 10px;
  color: var(--text-muted);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  padding: 2px 8px;
  border-radius: 999px;
  flex-shrink: 0;
}
.playing-indicator { flex-shrink: 0; width: 12px; display: flex; align-items: center; justify-content: center; }
.playing-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ef4444;
  animation: pulse 1.5s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.8); }
}
.group-empty { padding: 32px 0; }
.load-more {
  display: block;
  width: 100%;
  padding: 12px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  cursor: pointer;
}
.load-more:hover, .load-more.tv-focused { background: var(--bg-hover); }

/* === 源管理弹窗 === */
.source-list {
  display: flex;
  flex-direction: column;
  max-height: 320px;
  overflow-y: auto;
}
.source-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 4px;
  border-bottom: 1px solid var(--border);
}
.source-row:last-child { border-bottom: none; }
.source-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-muted);
  flex-shrink: 0;
}
.source-indicator.on {
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent-glow);
}
.health-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: inline-block;
  flex-shrink: 0;
}
.source-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  cursor: pointer;
  border-radius: var(--radius-sm);
}
.source-name { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.source-url {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.source-meta { font-size: 10px; color: var(--text-muted); }
.source-stale { font-size: 10px; color: #ffa726; margin-top: 2px; }
.source-actions { display: flex; gap: 4px; flex-shrink: 0; }
.add-source-form {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.form-row { display: flex; gap: 8px; }
.form-row .n-input { flex: 1; }
.source-toolbar {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-bottom: 10px;
}
.empty-actions { display: flex; gap: 10px; align-items: center; }
</style>
