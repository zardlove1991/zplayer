<script setup lang="ts">
import { computed, onActivated, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInput, NModal, NPopover, NSpin, useMessage } from 'naive-ui'
import { Add, PulseOutline, Refresh, TrashOutline, TvOutline } from '@vicons/ionicons5'
import type { Channel } from '@zplayer/shared/live'
import { isSyncStale } from '@zplayer/shared/live'
import type { LiveHealth } from '@zplayer/shared/live'
import { useIptvStore } from '@zplayer/shared/live'
import { useChannelStore } from '@zplayer/shared/live'
import { useEpgStore } from '@zplayer/shared/live'
import { useLiveHealthStore } from '@zplayer/shared/live'
import { useLiveSourceSync } from '@zplayer/shared/live'
import { useLiveHealth } from '@zplayer/shared/live'
import { dotClassFor, formatRelativeTime, pruneOrphans, summarizeTestResult } from '@zplayer/shared/live'
import { getAppPlatform, type ChannelSpeedResult } from '@zplayer/app-core/platform/context'

// 直播中心（desktop 与 tv 共用，期 2 下沉）。
// 端差异经 AppPlatformConfig 注入：
// - liveSpeedTest：desktop 走 Electron IPC 频道测速；tv 不注入 → 不渲染测速入口。
// - liveHealthPopover：desktop 用 NPopover 展示健康详情；tv 缺省仅色点
//   （NPopover 焦点穿透风险）。
// - channelPageSize：tv 100（1000+ 频道全量挂焦点候选会逐键卡顿，分组内分页 +
//   「加载更多」）；desktop 缺省全量渲染。
// TV 焦点用 data-tv-focus 属性标记（desktop 无副作用），.tv-focused 态与 :hover
// 并列（desktop 空匹配）。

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

// Map 以 EPG 真实 channelId 为键，tvg-id 对不上时按归一化频道名次级解析
function channelEpgCurrent(ch: Channel) {
  return epgCurrent.value.get(epgStore.resolveChannelKey(ch.tvgId || ''))
}

const currentChannels = computed(() =>
  channelStore.channels.filter(channel => channel.iptvSourceId === iptvStore.currentSourceId),
)

const currentGroups = computed(() => Array.from(new Set(currentChannels.value.map(channel => channel.group))))

const groupCount = (g: string) => currentChannels.value.filter(channel => channel.group === g).length

const activeChannels = computed(() => {
  if (!activeGroup.value) return []
  return currentChannels.value.filter(channel => channel.group === activeGroup.value)
})

// === 焦点性能：分组内分页（channelPageSize 注入；desktop 缺省全量） ===
const PAGE_SIZE = getAppPlatform().channelPageSize ?? 0
const visibleCount = ref(PAGE_SIZE)
const visibleChannels = computed(() =>
  PAGE_SIZE ? activeChannels.value.slice(0, visibleCount.value) : activeChannels.value,
)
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

// 频道级测速（desktop 注入 liveSpeedTest；tv 无此能力）
const channelSpeeds = ref<Map<string, ChannelSpeedResult>>(new Map())
const channelSpeedTesting = ref<Set<string>>(new Set())

async function testChannelSpeed(ch: Channel) {
  const speedTest = getAppPlatform().liveSpeedTest
  if (!speedTest) return
  const url = ch.routes[0]?.url
  if (!url) return
  channelSpeedTesting.value.add(ch.id)
  try {
    const result = await speedTest(url)
    channelSpeeds.value.set(ch.id, result || { ok: false, error: 'no result' })
    channelSpeeds.value = new Map(channelSpeeds.value)
  } catch (err) {
    channelSpeeds.value.set(ch.id, { ok: false, error: (err as Error)?.message || String(err) })
    channelSpeeds.value = new Map(channelSpeeds.value)
  } finally {
    channelSpeedTesting.value.delete(ch.id)
    channelSpeedTesting.value = new Set(channelSpeedTesting.value)
  }
}

const speedTestEnabled = computed(() => !!getAppPlatform().liveSpeedTest)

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
  if (!currentGroups.value.includes(activeGroup.value)) {
    activeGroup.value = currentGroups.value[0] || ''
  }
  // removeSource 会自动切到 sources[0]：新当前源若从未同步过频道，
  // 自动拉取，否则页面会停在空分组态、必须手动点「刷新」
  const newCurrentId = iptvStore.currentSourceId
  if (wasCurrent && newCurrentId && channelCountOf(newCurrentId) === 0) {
    activeGroup.value = ''
    syncSource(newCurrentId)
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

function openSourceManager() {
  showSourcePopup.value = true
}

function formatSyncTime(ts?: number): string {
  if (!ts) return '未同步'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 源健康检测详情 */
function healthOf(sourceId: string): LiveHealth | undefined {
  return liveHealthStore.results[sourceId]
}

function statusClassOf(sourceId: string): string {
  const r = liveHealthStore.results[sourceId]
  if (!r) return ''
  if (r.status === 'healthy') return 'status-ok'
  if (r.status === 'degraded') return 'status-warn'
  return 'status-bad'
}

const checkingAll = computed(() => Object.keys(liveHealthStore.isChecking).length > 0)
let playChannelToken = 0

/** 源管理弹窗「全部检测」 */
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
  // 先清已删源的孤儿健康记录再后台检测（对齐 video/novel/comic 启动约定）
  liveHealthStore.results = pruneOrphans(liveHealthStore.results, iptvStore.sources.map(s => s.id))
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
  // 立即刷新一次（用户切回来时进度条不要等下一分钟）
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
        <n-button size="small" type="primary" data-tv-focus @click="openSourceManager">
          <template #icon><n-icon><Add /></n-icon></template>
          添加源
        </n-button>
        <n-button
          size="small"
          quaternary
          data-tv-focus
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
        <n-button type="primary" data-tv-focus @click="openSourceManager">手动添加</n-button>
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
      <!-- Left: group sidebar -->
      <div class="group-sidebar">
        <button
          v-for="g in currentGroups"
          :key="g"
          class="group-item"
          :class="{ active: activeGroup === g }"
          data-tv-focus
          @click="selectGroup(g)"
        >
          <span class="group-name">{{ g }}</span>
          <span class="group-count">{{ groupCount(g) }}</span>
        </button>
      </div>

      <!-- Right: channel list -->
      <div class="channel-panel">
        <div
          v-for="ch in visibleChannels"
          :key="ch.id"
          class="channel-item"
          :class="{ playing: playingChannelId === ch.id }"
          data-tv-focus
          @click="playChannel(ch)"
        >
          <div v-if="ch.logo || ch.routes[0]?.logo" class="channel-logo-wrap">
            <img class="channel-logo" :src="getAppPlatform().imageUrl(ch.logo || ch.routes[0]?.logo || '')" alt="" loading="lazy" />
          </div>
          <div v-else class="channel-logo-placeholder">
            <span class="channel-logo-text">{{ ch.name.slice(0, 1) }}</span>
          </div>
          <div class="channel-info">
            <span class="channel-name">{{ ch.name }}</span>
            <template v-if="ch.tvgId && channelEpgCurrent(ch)">
              <span class="channel-now">{{ channelEpgCurrent(ch)?.title }}</span>
              <div class="channel-progress">
                <!-- 用 key 在节目切换时强制重建（避免旧 width transition 回到 0%） -->
                <div
                  :key="ch.tvgId + '-' + channelEpgCurrent(ch)?.start"
                  class="channel-progress-bar"
                  :style="{ width: (epgStore.progress(channelEpgCurrent(ch)) * 100) + '%' }"
                />
              </div>
            </template>
          </div>
          <span v-if="ch.routes.length > 1" class="channel-routes">{{ ch.routes.length }}线</span>
          <template v-if="speedTestEnabled">
            <span
              v-if="channelSpeeds.get(ch.id)"
              class="channel-speed"
              :class="{ fail: !channelSpeeds.get(ch.id)?.ok }"
            >
              <template v-if="channelSpeeds.get(ch.id)?.ok">
                {{ channelSpeeds.get(ch.id)?.latency }}ms
                <span v-if="channelSpeeds.get(ch.id)?.ipVersion && channelSpeeds.get(ch.id)?.ipVersion !== 'unknown'" class="ip-tag">{{ channelSpeeds.get(ch.id)?.ipVersion }}</span>
              </template>
              <template v-else>超时</template>
            </span>
            <button
              v-else-if="!channelSpeedTesting.has(ch.id)"
              class="speed-btn"
              title="测速"
              @click.stop="testChannelSpeed(ch)"
            >测速</button>
            <span v-else class="speed-loading"><NSpin :size="12" /></span>
          </template>
          <span v-if="playingChannelId === ch.id" class="playing-indicator"><span class="playing-dot" /></span>
        </div>
        <button
          v-if="PAGE_SIZE && activeChannels.length > visibleCount"
          class="load-more"
          data-tv-focus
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
        <n-button size="tiny" quaternary data-tv-focus :loading="checkingAll" @click="runAllChecks">
          <template #icon><n-icon><PulseOutline /></n-icon></template>
          全部检测
        </n-button>
      </div>
      <div class="source-list">
        <div v-for="src in iptvStore.sources" :key="src.id" class="source-row">
          <span class="source-indicator" :class="{ on: src.id === iptvStore.currentSourceId }" />
          <n-popover v-if="getAppPlatform().liveHealthPopover" trigger="click" placement="right">
            <template #trigger>
              <span class="health-dot-wrap" title="健康状态，点击查看详情">
                <span class="health-dot" :class="dotClassFor(src.id, liveHealthStore.results)" />
              </span>
            </template>
            <div class="health-pop">
              <template v-if="healthOf(src.id)">
                <div class="health-status" :class="statusClassOf(src.id)">
                  {{ summarizeTestResult(healthOf(src.id)!) }}
                </div>
                <div v-if="healthOf(src.id)?.error" class="health-error">{{ healthOf(src.id)?.error }}</div>
                <div class="health-time">检测于 {{ formatRelativeTime(healthOf(src.id)!.checkedAt) }}</div>
              </template>
              <div v-else class="health-empty-text">尚未检测</div>
              <n-button
                size="tiny"
                type="primary"
                quaternary
                :loading="liveHealthStore.isCheckingId(src.id)"
                @click="checkOne(src.id)"
              >
                重新检测
              </n-button>
            </div>
          </n-popover>
          <span
            v-else
            class="health-dot"
            :class="dotClassFor(src.id, liveHealthStore.results)"
            :title="src.name"
          />
          <div class="source-info" data-tv-focus @click="switchSource(src.id)">
            <span class="source-name">{{ src.name }}</span>
            <span class="source-url">{{ src.url }}</span>
            <span class="source-meta">
              {{ formatSyncTime(src.lastSyncAt) }} · {{ channelCountOf(src.id) }} 频道
              <template v-if="src.id === iptvStore.currentSourceId"> · 当前</template>
            </span>
            <span v-if="isSyncStale(src)" class="source-stale">源可能过期，点击刷新</span>
          </div>
          <div class="source-actions">
            <n-button
              size="tiny"
              quaternary
              circle
              data-tv-focus
              :loading="liveHealthStore.isCheckingId(src.id)"
              :disabled="liveHealthStore.isCheckingId(src.id)"
              title="健康检测"
              @click="checkOne(src.id)"
            >
              <template #icon><n-icon><PulseOutline /></n-icon></template>
            </n-button>
            <n-button
              size="tiny"
              quaternary
              circle
              data-tv-focus
              :loading="syncingSourceIds.has(src.id)"
              :disabled="syncingSourceIds.has(src.id)"
              title="刷新"
              @click="syncSource(src.id)"
            >
              <template #icon><n-icon><Refresh /></n-icon></template>
            </n-button>
            <n-button size="tiny" quaternary circle type="error" data-tv-focus title="删除" @click="deleteSource(src.id)">
              <template #icon><n-icon><TrashOutline /></n-icon></template>
            </n-button>
          </div>
        </div>
      </div>

      <!-- 添加新源 -->
      <div class="add-source-form">
        <div class="form-row">
          <n-input v-model:value="newName" data-tv-focus placeholder="名称，如：我的直播源" />
          <n-input v-model:value="newUrl" data-tv-focus placeholder="TXT / m3u 直播源 URL" />
          <n-button type="primary" data-tv-focus :disabled="!canAddSource" @click="addSource">添加</n-button>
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
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 800;
  letter-spacing: var(--tracking-tighter, -0.02em);
  color: var(--text-primary);
}
.live-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12.5px;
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
.empty-actions { display: flex; gap: 10px; align-items: center; }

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
.group-item:hover, .group-item.tv-focused { background: var(--bg-hover); color: var(--text-primary); }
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
.channel-item:last-child { border-bottom: none; }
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
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent);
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
.channel-speed {
  font-size: 10px;
  font-weight: 600;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.channel-speed.fail { color: var(--text-muted); }
.ip-tag {
  font-size: 8px;
  opacity: 0.7;
  padding: 1px 3px;
  border-radius: 3px;
  background: var(--bg-elevated);
}
.speed-btn {
  font-size: 10px;
  color: var(--text-muted);
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-xs, 3px);
  transition: all 0.15s;
  flex-shrink: 0;
}
.speed-btn:hover { color: var(--accent); background: var(--bg-hover); }
.speed-loading { flex-shrink: 0; display: flex; align-items: center; }
.playing-indicator { flex-shrink: 0; width: 12px; display: flex; align-items: center; justify-content: center; }
.playing-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
  animation: pulse 1.5s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.8); }
}
.load-more {
  display: block;
  width: 100%;
  padding: 12px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
}
.load-more:hover, .load-more.tv-focused { background: var(--bg-hover); }
.group-empty { padding: 32px 0; }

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
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 30%, transparent),
    0 1px 4px color-mix(in oklab, var(--accent) 24%, transparent);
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
.source-stale { font-size: 10px; color: var(--warning); margin-top: 2px; }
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

/* === 直播源健康检测 === */
.health-dot-wrap {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  cursor: pointer;
  padding: 2px;
}
.health-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: inline-block;
  flex-shrink: 0;
}
.dot-healthy { background: var(--health-ok, #4caf50); box-shadow: 0 0 6px color-mix(in oklab, var(--health-ok, #4caf50) 50%, transparent); }
.dot-degraded { background: var(--health-warn, #ffa726); }
.dot-unhealthy { background: var(--health-bad, #f44336); }
.dot-unknown { background: var(--text-muted); opacity: 0.5; }
.health-pop { max-width: 340px; font-size: 12px; line-height: 1.6; }
.health-status { font-weight: 600; }
.status-ok { color: var(--health-ok, #4caf50); }
.status-warn { color: var(--health-warn, #ffa726); }
.status-bad { color: var(--health-bad, #f44336); }
.health-error {
  color: var(--text-secondary);
  word-break: break-all;
  white-space: pre-wrap;
  margin-top: 4px;
}
.health-time { color: var(--text-muted); margin: 4px 0 8px; }
.health-empty-text { color: var(--text-muted); margin-bottom: 8px; }
</style>
