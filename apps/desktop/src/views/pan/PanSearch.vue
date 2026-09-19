<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NAlert, NButton, NEmpty, NIcon, NInput, NSkeleton, NTag } from 'naive-ui'
import { SearchOutline, RefreshOutline, SettingsOutline } from '@vicons/ionicons5'
import {
  PAN_CLOUD_TYPE_LABELS, PAN_CHECK_BATCH_CAP, usePanSearch, usePanStore, panLinkKey,
} from '@zplayer/shared/pan'
import type { PanLink, PanSearchItem } from '@zplayer/shared/pan'
import { addTorrent } from '@/composables/useTorrentPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import PanResultCard from '@/components/pan/PanResultCard.vue'

defineOptions({ name: 'PanSearch' })

const router = useRouter()
const panStore = usePanStore()
const {
  keyword, loading, error, results, total, lastKw, checkedStates, checkingKeys,
  search, checkLink, checkAllLinks, clear,
} = usePanSearch()

// 内置服务自动拉起：未配置服务地址时走主进程 zplayer:pan:ensure（拉起/收养本地 pansou
// 并返回 127.0.0.1 地址），成功即写进 store 持久化，用户全程无感；失败才引导去设置。
const provisioning = ref(false)
const provisionFailed = ref('')

// 内置服务端口窗口（与 electron/pan-service.js 的 PORT_BASE/PORT_SPAN 保持一致；
// 端口是探测出来的，跨会话可能变化，挂载时凡内置地址段一律重新 ensure 刷新）
const BUILTIN_PORT_BASE = 28888
const BUILTIN_PORT_SPAN = 22

function isBuiltinPanUrl(url: string): boolean {
  const m = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(url.trim())
  if (!m) return false
  const port = Number(m[1])
  return port >= BUILTIN_PORT_BASE && port < BUILTIN_PORT_BASE + BUILTIN_PORT_SPAN
}

async function provision() {
  if (provisioning.value) return
  provisioning.value = true
  provisionFailed.value = ''
  try {
    const api = (window as any).electronAPI
    const res = await api?.invoke?.('zplayer:pan:ensure')
    if (res?.ok && res.url) {
      panStore.setConfig({ baseURL: res.url })
    }
    else {
      provisionFailed.value = res?.error || '无法启动内置网盘搜索服务'
    }
  }
  catch {
    provisionFailed.value = '无法启动内置网盘搜索服务'
  }
  finally {
    provisioning.value = false
  }
}

onMounted(() => {
  // 未配置 → 自动拉起；已配置且是内置地址段 → 重新 ensure 刷新端口（自定义地址不碰）
  if (!panStore.isConfigured || isBuiltinPanUrl(panStore.baseURL)) provision()
})

let debounceTimer: ReturnType<typeof setTimeout> | null = null
onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
})

function onInput() {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => search(), 400)
}

function onEnter() {
  if (debounceTimer) clearTimeout(debounceTimer)
  search()
}

async function onRefresh() {
  if (!lastKw.value) return
  showToast({ title: '正在强制刷新源缓存，可能较慢' })
  await search(undefined, { refresh: true })
}

// 盘类型本地快筛（不发新请求）：按结果里实际出现的盘类型生成 chips
const activeTypeFilter = ref<string>('all')
// 新搜索落地（或清空）后重置筛选，避免沿用上一轮的盘类型造成「有结果却显示筛选为空」
watch(lastKw, () => {
  activeTypeFilter.value = 'all'
})

// 失效链接自动过滤：搜索落地后 composable 会后台自动批量检测，确认 bad 的链接不再
// 展示（整卡全失效则整卡隐藏），省去手动逐条验证。默认隐藏，可一键切回查看。
const hideBadLinks = ref(true)
const badLinkCount = computed(() => results.value.reduce(
  (n, item) => n + item.links.filter(l => checkedStates.value[panLinkKey(l)] === 'bad').length,
  0,
))
const visibleResults = computed(() => {
  if (!hideBadLinks.value) return results.value
  return results.value
    .map((item) => {
      const links = item.links.filter(l => checkedStates.value[panLinkKey(l)] !== 'bad')
      return links.length ? { ...item, links } : null
    })
    .filter((item): item is PanSearchItem => item !== null)
})

const typeFilters = computed(() => {
  const counts = new Map<string, number>()
  for (const item of visibleResults.value) {
    const types = new Set(item.links.map(l => l.diskType ?? 'others'))
    for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  return [
    { key: 'all', label: '全部', count: visibleResults.value.length },
    ...[...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key, count]) => ({ key, label: PAN_CLOUD_TYPE_LABELS[key] ?? key.toUpperCase(), count })),
  ]
})
const filteredResults = computed(() => {
  if (activeTypeFilter.value === 'all') return visibleResults.value
  return visibleResults.value.filter(item =>
    item.links.some(l => (l.diskType ?? 'others') === activeTypeFilter.value),
  )
})

// 当前筛选结果的可检测链接池 + 批量检测
const checkableLinks = computed<PanLink[]>(() =>
  filteredResults.value.flatMap(item => item.links).filter(l => /^https?:\/\//i.test(l.url)),
)
const batchChecking = ref(false)
async function onCheckAll() {
  if (batchChecking.value || !checkableLinks.value.length) return
  batchChecking.value = true
  try {
    // force：跳过「已有结论」过滤，主动复验全部（含此前判失效/不确定的）
    const n = await checkAllLinks(checkableLinks.value, PAN_CHECK_BATCH_CAP, { force: true })
    showToast({ title: `已检测 ${n} 条链接` })
  }
  catch {
    showToast({ title: '批量检测失败，请检查服务状态' })
  }
  finally {
    batchChecking.value = false
  }
}

// 磁力 → 接入既有磁力下载链路（rarest 策略：吞吐优先批量下载；ed2k 主进程不支持，不渲染下载按钮）
async function onDownload(link: PanLink) {
  try {
    await addTorrent({ magnetURI: link.url }, { strategy: 'rarest' })
    scheduleDataSync()
    showToast({ title: '已添加到磁力下载' })
  }
  catch (err) {
    showToast({ title: err instanceof Error ? `添加失败：${err.message}` : '添加失败' })
  }
}

function goSettings() {
  router.push('/settings?section=pan')
}

const totalLinkCount = computed(() =>
  filteredResults.value.reduce((sum, item) => sum + item.links.length, 0),
)
const emptyText = computed(() =>
  keyword.value.trim() ? '没有找到相关资源，换个关键词试试' : '输入关键词开始搜索',
)

/** 结果卡列表 key（messageId 可能缺失，退化为 标题+下标） */
function itemKey(item: PanSearchItem, i: number): string {
  return String(item.messageId ?? `${item.title}#${i}`)
}
</script>

<template>
  <div class="pan-page -no-drag">
    <PageHeader
      kicker="聚合资源" title="网盘搜索"
      description="聚合搜索各网盘分享资源（pansou）" class="flex-shrink-0"
    >
      <template #side>
        <span v-if="!loading && filteredResults.length" class="result-count">
          {{ filteredResults.length }} 条结果 / {{ totalLinkCount }} 条链接
        </span>
      </template>
    </PageHeader>

    <!-- 搜索行 -->
    <div class="search-row flex-shrink-0">
      <n-input
        v-model:value="keyword"
        placeholder="搜索影视、剧集、学习资料等网盘资源"
        size="large"
        round
        clearable
        class="search-input"
        @input="onInput"
        @keyup.enter="onEnter"
        @clear="clear()"
      >
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
      <n-button
        size="large" circle quaternary
        title="跳过服务端缓存，重新抓取聚合源（较慢）"
        :disabled="!lastKw || loading"
        @click="onRefresh"
      >
        <template #icon><n-icon><RefreshOutline /></n-icon></template>
      </n-button>
    </div>

    <!-- 内置服务拉起中 -->
    <div v-if="provisioning" class="center-area flex-shrink-0">
      <div class="provision-box">
        <span class="provision-spinner" aria-hidden="true" />
        <span>正在启动内置网盘搜索服务…</span>
      </div>
    </div>

    <!-- 拉起失败：可重试 / 去设置手动配地址 -->
    <div v-else-if="provisionFailed" class="center-area flex-shrink-0">
      <n-empty :description="provisionFailed">
        <template #extra>
          <div class="provision-actions">
            <n-button type="primary" @click="provision">重试</n-button>
            <n-button @click="goSettings">去手动配置服务地址</n-button>
          </div>
        </template>
      </n-empty>
    </div>

    <!-- 未配置：引导去设置（非 Electron 环境等场景的兜底） -->
    <div v-else-if="!panStore.isConfigured" class="center-area flex-shrink-0">
      <n-empty description="还没有配置网盘搜索服务">
        <template #extra>
          <n-button type="primary" @click="goSettings">
            <template #icon><n-icon><SettingsOutline /></n-icon></template>
            去配置 pansou 服务地址
          </n-button>
        </template>
      </n-empty>
    </div>

    <!-- 搜索历史（无结果时展示） -->
    <div v-else-if="!loading && !results.length && panStore.searchHistory.length" class="search-history flex-shrink-0">
      <div class="history-label-row">
        <span class="history-label">搜索历史</span>
        <button class="history-clear" @click="panStore.clearHistory()">清空全部</button>
      </div>
      <div class="history-tags">
        <n-tag
          v-for="kw in panStore.searchHistory"
          :key="kw"
          size="small"
          round
          checkable
          class="history-tag"
          @click="search(kw)"
        >
          {{ kw }}
          <span class="history-close" title="删除该记录" @click.stop="panStore.removeHistory(kw)">×</span>
        </n-tag>
      </div>
    </div>

    <!-- 错误态 -->
    <n-alert
      v-if="error"
      type="error"
      class="error-alert flex-shrink-0"
      :title="error.kind === 'auth' ? '服务需要鉴权' : error.kind === 'config' ? '配置不完整' : '搜索失败'"
    >
      <div class="error-body">
        <span>{{ error.message }}</span>
        <span class="error-actions">
          <n-button v-if="error.kind === 'auth' || error.kind === 'config'" size="tiny" type="primary" @click="goSettings">去设置</n-button>
          <n-button v-else size="tiny" @click="search()">重试</n-button>
        </span>
      </div>
    </n-alert>

    <!-- 盘类型快筛 + 失效链接开关 + 批量检测（有结果时） -->
    <div v-if="results.length" class="filter-bar flex-shrink-0">
      <div class="type-filters">
        <button
          v-for="f in typeFilters"
          :key="f.key"
          class="filter-chip"
          :class="{ active: activeTypeFilter === f.key }"
          @click="activeTypeFilter = f.key"
        >{{ f.label }} <span class="filter-count">{{ f.count }}</span></button>
      </div>
      <div class="filter-actions">
        <button
          v-if="badLinkCount"
          class="filter-chip filter-chip--bad"
          :class="{ active: !hideBadLinks }"
          :title="hideBadLinks ? '点击显示已自动过滤的失效链接' : '点击重新隐藏失效链接'"
          @click="hideBadLinks = !hideBadLinks"
        >
          {{ hideBadLinks ? `已隐藏 ${badLinkCount} 条失效链接` : `显示中：${badLinkCount} 条失效链接` }}
        </button>
        <button
          class="filter-chip"
          :disabled="batchChecking || !checkableLinks.length"
          title="批量检测当前筛选结果的链接有效性"
          @click="onCheckAll"
        >
          {{ batchChecking ? '检测中…' : `批量检测${checkableLinks.length > PAN_CHECK_BATCH_CAP ? `（前 ${PAN_CHECK_BATCH_CAP} 条）` : ''}` }}
        </button>
      </div>
    </div>

    <!-- 首屏骨架屏 -->
    <div v-if="loading && !results.length" class="scroll-area">
      <div v-for="i in 5" :key="i" class="skeleton-card">
        <n-skeleton animated text class="sk-line" />
        <n-skeleton animated text class="sk-line sk-line--short" />
        <n-skeleton animated height="26" :sharp="false" class="sk-row" />
      </div>
    </div>

    <!-- 空结果（已配置、无错误、无结果时才会走到这里） -->
    <n-empty
      v-else-if="panStore.isConfigured && !error && !results.length"
      :description="emptyText"
      class="center-area scroll-area"
    />

    <!-- 筛选后为空 / 全部失效被隐藏（两种空态文案区分，避免误导） -->
    <div v-else-if="results.length && !filteredResults.length" class="scroll-area center-area">
      <n-empty
        :description="
          hideBadLinks && badLinkCount
            ? `全部 ${badLinkCount} 条链接已失效，已被自动隐藏（可用上方开关查看）`
            : '当前盘类型筛选下没有结果'
        "
      />
    </div>

    <!-- 结果列表 -->
    <div v-else-if="filteredResults.length" class="scroll-area">
      <PanResultCard
        v-for="(item, i) in filteredResults"
        :key="itemKey(item, i)"
        :item="item"
        :checked-states="checkedStates"
        :checking-keys="checkingKeys"
        @check="checkLink"
        @download="onDownload"
      />
      <div class="no-more">已展示 {{ filteredResults.length }} 条结果</div>
    </div>

    <!-- 加载中 / 未配置兜底占位（撑起滚动区高度） -->
    <div v-else class="scroll-area" />
  </div>
</template>

<style scoped>
.pan-page {
  /* 固定头部 + 内部滚动，与 MusicSearch 同构 */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 24px 28px 0;
}

.search-row {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 700px;
  margin-bottom: 16px;
}
.search-input { flex: 1; }

.center-area {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
}

/* 内置服务拉起态 */
.provision-box {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--text-secondary);
}
.provision-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid color-mix(in oklab, var(--accent) 35%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: pan-provision-spin 0.7s linear infinite;
}
@keyframes pan-provision-spin {
  to { transform: rotate(360deg); }
}
.provision-actions { display: flex; gap: 8px; justify-content: center; }

/* 搜索历史（与 MusicSearch 同款交互） */
.search-history { max-width: 700px; margin-bottom: 20px; }
.history-label-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.history-label { font-size: 12px; color: var(--text-muted); }
.history-clear {
  background: none; border: none; cursor: pointer;
  font-size: 12px; color: var(--text-muted); padding: 2px 6px;
  border-radius: var(--radius-sm);
  transition: color 0.15s ease, background 0.15s ease;
}
.history-clear:hover { color: var(--text-primary); background: var(--bg-hover); }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.history-tag { cursor: pointer; }
.history-close {
  margin-left: 4px; opacity: 0.4; font-size: 13px; line-height: 1;
  transition: opacity 0.12s ease;
}
.history-close:hover { opacity: 1; }

/* 错误告警 */
.error-alert { max-width: 700px; margin-bottom: 12px; }
.error-body { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.error-actions { flex-shrink: 0; display: flex; gap: 6px; }

/* 盘类型快筛 */
.filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.type-filters { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-chip {
  background: none; border: 1px solid var(--border); cursor: pointer;
  padding: 4px 10px; border-radius: 999px; font-size: 12px;
  color: var(--text-muted);
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease, transform 0.12s ease;
  white-space: nowrap;
}
.filter-chip:hover:not(:disabled) { border-color: var(--border-hover); color: var(--text-primary); }
.filter-chip:active:not(:disabled) { transform: scale(0.96); }
.filter-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.filter-chip.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); }
.filter-chip:disabled { opacity: 0.5; cursor: not-allowed; }
.filter-actions { display: flex; gap: 6px; margin-left: auto; }
/* 失效链接开关：暖色提示但不刺眼 */
.filter-chip--bad { border-color: color-mix(in oklab, var(--warning) 45%, transparent); color: var(--warning); }
.filter-chip--bad.active { background: color-mix(in oklab, var(--warning) 14%, transparent); border-color: var(--warning); color: var(--warning); }
.filter-count { opacity: 0.6; font-variant-numeric: tabular-nums; }

/* 滚动区 + 结果流 */
.scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 20px;
}

.no-more {
  display: flex;
  justify-content: center;
  padding: 10px 0 4px;
  font-size: 12px;
  color: var(--text-muted);
}

/* 骨架屏（卡片形态与结果卡一致） */
.skeleton-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sk-line--short { width: 55%; }
.sk-row { width: 70%; align-self: flex-end; }

@media (prefers-reduced-motion: reduce) {
  .filter-chip, .history-clear, .history-close { transition: none; }
  .provision-spinner { animation-duration: 1.6s; }
}
</style>
