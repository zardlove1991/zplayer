<script setup lang="ts">
// 网盘搜索页（redesign 收编顶栏）：标题与搜索上收顶栏（pageNav.search 缝注册 PanSearchField，
// 状态单例共享），页面只剩 左列（盘类型快筛 + 按盘分组结果 + 脚注）+ 右侧栏（服务状态/搜索历史/偏好）。
// 数据面全部沿用 usePanSearch（竞态守卫/健康缓存/失效检测/搜索历史），本页只做视图编排。
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NAlert, NEmpty, NIcon, NSkeleton } from 'naive-ui'
import {
  OptionsOutline, PulseOutline, RefreshOutline, ScanOutline,
  SearchOutline, ServerOutline, SwapVerticalOutline,
  TimeOutline, TrashOutline,
} from '@vicons/ionicons5'
import {
  PAN_CLOUD_TYPE_LABELS, PAN_CHECK_BATCH_CAP, PAN_SNIFF_CONCURRENCY,
  usePanSearch, usePanStore, panHealth, panLinkKey,
} from '@zplayer/shared/pan'
import type { PanLink, PanSearchItem } from '@zplayer/shared/pan'
import { addTorrent } from '@/composables/useTorrentPlayer'
import { useBuiltinPanService, isBuiltinPanUrl } from '@/composables/useBuiltinPanService'
import { getDesktopPlatform } from '@/platform/current'
import { scheduleDataSync } from '@/utils/webdav'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import PanGroupCard from '@/components/pan/PanGroupCard.vue'
import PanSearchField from '@/components/pan/PanSearchField.vue'

defineOptions({ name: 'PanSearch' })

const router = useRouter()
const panStore = usePanStore()
const {
  keyword, loading, error, results, total, lastKw, checkedStates, checkingKeys, lastElapsedMs,
  search, checkLink, checkAllLinks,
} = usePanSearch()

// ── 顶栏面包屑 + 搜索（topBarNavigation 缝）：KeepAlive 页 mounted/activated 双写 ──
function syncPageNav() {
  setPageNav({ title: '网盘搜索', search: PanSearchField })
}
onMounted(syncPageNav)
onActivated(syncPageNav)
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => clearPageNav())

// 内置服务拉起（与磁力搜索共用 useBuiltinPanService）：挂载时未配置或已是内置地址段则 ensure
const { provisioning, provisionFailed, provision, provisionOnMount } = useBuiltinPanService()
provisionOnMount()

// 搜索触发（输入/回车）已上收顶栏字段组件；耗时统计由 usePanSearch.lastElapsedMs 承载。
// 强制刷新仍带 refresh 选项走 runSearch（跳过服务端缓存重新抓取）。
async function runSearch(opts: { kw?: string, refresh?: boolean } = {}) {
  await search(opts.kw, { refresh: opts.refresh })
}

async function onRefresh() {
  if (!lastKw.value) return
  showToast({ title: '正在强制刷新源缓存，可能较慢' })
  await runSearch({ refresh: true })
}

// 失效链接自动过滤：搜索落地后 composable 会后台自动批量检测，确认 bad 的链接不再
// 展示（整卡全失效则整卡隐藏），省去手动逐条验证。默认隐藏，偏好卡可一键切回查看。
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

// 盘类型本地快筛（不发新请求）：行级过滤——条目级会把混合盘型条目的其他盘链接也带进
// 对应组，分组视图下必须按行滤。新搜索落地（或清空）后重置筛选，避免沿用上一轮的盘类型
// 造成「有结果却显示筛选为空」。
const activeTypeFilter = ref<string>('all')
watch(lastKw, () => {
  activeTypeFilter.value = 'all'
})

// ── 按盘类型分组（redesign：组头带有效性小结，行 = 单条链接）──
type PanGroupRow = { item: PanSearchItem, link: PanLink }
type PanGroup = { type: string, rows: PanGroupRow[] }
const sortMode = ref<'relevance' | 'latest'>('relevance')
function rowTime(row: PanGroupRow): string {
  return row.link.datetime || row.item.datetime || ''
}
function typeOfRow(row: PanGroupRow): string {
  return row.link.diskType ?? 'others'
}
const allRows = computed<PanGroupRow[]>(() =>
  visibleResults.value.flatMap(item => item.links.map(link => ({ item, link }))),
)
const typeFilters = computed(() => {
  const counts = new Map<string, number>()
  for (const row of allRows.value) {
    const t = typeOfRow(row)
    counts.set(t, (counts.get(t) ?? 0) + 1)
  }
  return [
    { key: 'all', label: '全部', count: allRows.value.length },
    ...[...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key, count]) => ({ key, label: PAN_CLOUD_TYPE_LABELS[key] ?? key.toUpperCase(), count })),
  ]
})
const filteredRows = computed(() =>
  activeTypeFilter.value === 'all'
    ? allRows.value
    : allRows.value.filter(row => typeOfRow(row) === activeTypeFilter.value),
)
const groups = computed<PanGroup[]>(() => {
  const map = new Map<string, PanGroupRow[]>()
  for (const row of filteredRows.value) {
    const type = typeOfRow(row)
    const rows = map.get(type) ?? []
    rows.push(row)
    map.set(type, rows)
  }
  const list = [...map.entries()].map(([type, rows]) => {
    if (sortMode.value === 'latest') rows.sort((a, b) => rowTime(b).localeCompare(rowTime(a)))
    return { type, rows }
  })
  if (sortMode.value === 'latest') {
    list.sort((a, b) => {
      const ta = a.rows.reduce((m, r) => (rowTime(r) > m ? rowTime(r) : m), '')
      const tb = b.rows.reduce((m, r) => (rowTime(r) > m ? rowTime(r) : m), '')
      return tb.localeCompare(ta)
    })
  }
  return list
})
function cycleSort() {
  sortMode.value = sortMode.value === 'relevance' ? 'latest' : 'relevance'
}

// ── 页头统计（全部真实口径：筛选后链接数 / 涉及盘类型数 / 客户端实测耗时）──
const totalLinkCount = computed(() => filteredRows.value.length)
const driveTypeCount = computed(() => {
  const types = new Set<string>()
  for (const row of filteredRows.value) types.add(typeOfRow(row))
  return types.size
})
const elapsedLabel = computed(() =>
  lastElapsedMs.value === null ? '—' : (lastElapsedMs.value / 1000).toFixed(1),
)

// 当前筛选结果的可检测链接池 + 批量检测
const checkableLinks = computed<PanLink[]>(() =>
  filteredRows.value.map(row => row.link).filter(l => /^https?:\/\//i.test(l.url)),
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

// ── 右侧栏 · 服务状态卡：/api/health 探活（带实测延迟），重启仅内置地址段有意义 ──
type SvcStatus = 'unconfigured' | 'checking' | 'ok' | 'down'
const svcStatus = ref<SvcStatus>('unconfigured')
const svcLatency = ref<number | null>(null)
const svcProbing = ref(false)
const svcRestarting = ref(false)

async function probeService() {
  if (!panStore.isConfigured || svcProbing.value) return
  svcProbing.value = true
  svcStatus.value = 'checking'
  const t0 = performance.now()
  try {
    await panHealth({ baseURL: panStore.baseURL, token: panStore.token })
    svcLatency.value = Math.round(performance.now() - t0)
    svcStatus.value = 'ok'
  }
  catch {
    svcLatency.value = null
    svcStatus.value = 'down'
  }
  finally {
    svcProbing.value = false
  }
}
onMounted(() => {
  if (panStore.isConfigured) probeService()
})
watch(() => panStore.baseURL, () => probeService())

async function onRestartService() {
  if (svcRestarting.value || !isBuiltinPanUrl(panStore.baseURL)) return
  svcRestarting.value = true
  try {
    const legacy = getDesktopPlatform().capabilities.legacyServices ? getDesktopPlatform().legacy : undefined
    const res = await legacy?.invoke<{ ok?: boolean, url?: string, error?: string }>('zplayer:pan:restart')
    if (res?.ok && res.url) panStore.setConfig({ baseURL: res.url })
    else showToast({ title: res?.error || '重启失败' })
  }
  catch {
    showToast({ title: '重启失败' })
  }
  finally {
    svcRestarting.value = false
  }
}
const svcStatusLabel = computed(() => ({
  unconfigured: '未配置',
  checking: '检测中',
  ok: '运行中',
  down: '异常',
})[svcStatus.value])
const svcAddr = computed(() => panStore.baseURL.replace(/^https?:\/\//, '') || '—')
const isBuiltin = computed(() => isBuiltinPanUrl(panStore.baseURL))

const emptyText = computed(() =>
  keyword.value.trim() ? '没有找到相关资源，换个关键词试试' : '输入关键词开始搜索',
)
</script>

<template>
  <div class="pan-page -no-drag">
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
          <button v-if="error.kind === 'auth' || error.kind === 'config'" class="alert-btn primary" @click="goSettings">去设置</button>
          <button v-else class="alert-btn" @click="runSearch()">重试</button>
        </span>
      </div>
    </n-alert>

    <div class="page-body">
      <!-- 左列：结果 -->
      <div class="results-col">
        <!-- 内置服务拉起中 -->
        <div v-if="provisioning" class="center-area">
          <div class="provision-box">
            <span class="provision-spinner" aria-hidden="true" />
            <span>正在启动内置网盘搜索服务…</span>
          </div>
        </div>

        <!-- 拉起失败：可重试 / 去设置手动配地址 -->
        <div v-else-if="provisionFailed" class="center-area">
          <NEmpty :description="provisionFailed">
            <template #extra>
              <div class="provision-actions">
                <button class="rz-cta" @click="provision">重试</button>
                <button class="rz-ghost" @click="goSettings">去手动配置服务地址</button>
              </div>
            </template>
          </NEmpty>
        </div>

        <!-- 未配置：引导去设置（非 Electron 环境等场景的兜底） -->
        <div v-else-if="!panStore.isConfigured" class="center-area">
          <NEmpty description="还没有配置网盘搜索服务">
            <template #extra>
              <button class="rz-cta" @click="goSettings">去配置 pansou 服务地址</button>
            </template>
          </NEmpty>
        </div>

        <!-- 首屏骨架屏 -->
        <template v-else-if="loading && !results.length">
          <div v-for="i in 3" :key="i" class="skeleton-card">
            <n-skeleton animated text class="sk-line" />
            <n-skeleton animated text class="sk-line sk-line--short" />
            <n-skeleton animated height="26" :sharp="false" class="sk-row" />
          </div>
        </template>

        <!-- 空结果（已配置、无错误、无结果） -->
        <div v-else-if="panStore.isConfigured && !error && !results.length" class="center-area">
          <NEmpty :description="emptyText" />
        </div>

        <!-- 筛选后为空 / 全部失效被隐藏（两种空态文案区分，避免误导） -->
        <div v-else-if="results.length && !filteredRows.length" class="center-area">
          <NEmpty
            :description="
              hideBadLinks && badLinkCount
                ? `全部 ${badLinkCount} 条链接已失效，已被自动隐藏（可在右侧偏好卡查看）`
                : '当前盘类型筛选下没有结果'
            "
          />
        </div>

        <!-- 结果：盘类型快筛 + 按盘分组卡 + 脚注 -->
        <template v-else-if="filteredRows.length">
          <div class="filter-bar flex-shrink-0">
            <div class="type-filters">
              <button
                v-for="f in typeFilters"
                :key="f.key"
                class="filter-chip"
                :class="{ active: activeTypeFilter === f.key }"
                @click="activeTypeFilter = f.key"
              >
                {{ f.label }}
                <span class="filter-count">{{ f.count }}</span>
              </button>
            </div>
            <!-- 页头统计收编为一行 mono 统计簇（原三格统计的真实口径不变） -->
            <div v-if="lastKw" class="filter-stats" role="status" aria-live="polite">
              {{ totalLinkCount }} 条链接 · {{ driveTypeCount }} 个网盘 · 耗时 {{ elapsedLabel }}s
            </div>
            <div class="filter-actions">
              <span class="head-spacer" />
              <button
                v-if="lastKw"
                class="filter-chip"
                title="跳过服务端缓存，重新抓取聚合源（较慢）"
                :disabled="loading"
                @click="onRefresh"
              >
                <NIcon :component="RefreshOutline" :size="13" />
                强制刷新
              </button>
              <button
                class="filter-chip"
                :disabled="batchChecking || !checkableLinks.length"
                title="批量检测当前筛选结果的链接有效性"
                @click="onCheckAll"
              >
                <NIcon :component="ScanOutline" :size="13" />
                {{ batchChecking ? '检测中…' : `批量检测${checkableLinks.length > PAN_CHECK_BATCH_CAP ? `（前 ${PAN_CHECK_BATCH_CAP} 条）` : ''}` }}
              </button>
              <button class="filter-chip" title="切换结果排序（相关度 = 源站默认顺序）" @click="cycleSort">
                <NIcon :component="SwapVerticalOutline" :size="13" />
                {{ sortMode === 'relevance' ? '相关度' : '最新' }}
              </button>
            </div>
          </div>

          <div class="scroll-area">
            <PanGroupCard
              v-for="g in groups"
              :key="g.type"
              :type="g.type"
              :rows="g.rows"
              :checked-states="checkedStates"
              :checking-keys="checkingKeys"
              :keyword="lastKw"
              @check="checkLink"
              @download="onDownload"
            />
            <div class="results-foot">
              <span class="foot-note">
                已展示 {{ totalLinkCount }} 条链接<template v-if="hideBadLinks && badLinkCount"> · 已隐藏 {{ badLinkCount }} 条失效链接</template><template v-else-if="!hideBadLinks && badLinkCount"> · 显示中：{{ badLinkCount }} 条失效</template> · 有效性与网盘官方接口 + 分享页嗅探双重判定
              </span>
              <span class="foot-total" v-if="total > totalLinkCount">服务端共 {{ total }} 条</span>
            </div>
          </div>
        </template>

        <!-- 加载中 / 未配置兜底占位（撑起滚动区高度） -->
        <div v-else class="scroll-area" />
      </div>

      <!-- 右侧栏：服务状态 / 搜索历史 / 筛选与检测 -->
      <aside class="rail">
        <!-- 服务状态卡 -->
        <section class="rail-card">
          <header class="rail-head">
            <NIcon :component="ServerOutline" :size="15" class="rail-head-icon accent" />
            <span class="rail-title">{{ isBuiltin ? '内置 pansou 服务' : 'pansou 服务' }}</span>
            <span class="flex-spacer" />
            <span class="live-pill" :class="`live-pill--${svcStatus}`">
              <span class="pill-dot" />
              {{ svcStatusLabel }}
            </span>
          </header>
          <div class="svc-addr-row">
            <span class="svc-addr">{{ svcAddr }}</span>
            <span v-if="svcLatency !== null" class="svc-latency">{{ svcLatency }} ms</span>
          </div>
          <div class="svc-actions">
            <button class="rail-btn" :disabled="svcProbing || !panStore.isConfigured" @click="probeService">
              <NIcon :component="PulseOutline" :size="13" />
              健康检查
            </button>
            <button v-if="isBuiltin" class="rail-btn" :disabled="svcRestarting" @click="onRestartService">
              <NIcon :component="RefreshOutline" :size="13" />
              {{ svcRestarting ? '重启中…' : '重启服务' }}
            </button>
            <button v-else class="rail-btn" @click="goSettings">
              <NIcon :component="OptionsOutline" :size="13" />
              服务设置
            </button>
          </div>
        </section>

        <!-- 搜索历史卡 -->
        <section v-if="panStore.searchHistory.length" class="rail-card">
          <header class="rail-head">
            <NIcon :component="TimeOutline" :size="14" class="rail-head-icon" />
            <span class="rail-title">搜索历史</span>
            <span class="flex-spacer" />
            <button class="rail-clear" @click="panStore.clearHistory()">清空</button>
          </header>
          <div class="history-list">
            <div v-for="kw in panStore.searchHistory" :key="kw" class="history-row" @click="runSearch({ kw })">
              <NIcon :component="SearchOutline" :size="12" class="history-icon" />
              <span class="history-query">{{ kw }}</span>
              <span class="flex-spacer" />
              <button class="history-del" title="删除该记录" @click.stop="panStore.removeHistory(kw)">
                <NIcon :component="TrashOutline" :size="12" />
              </button>
            </div>
          </div>
        </section>

        <!-- 筛选与检测偏好卡 -->
        <section class="rail-card">
          <header class="rail-head">
            <NIcon :component="OptionsOutline" :size="14" class="rail-head-icon" />
            <span class="rail-title">筛选与检测</span>
          </header>
          <div class="pref-row">
            <div class="pref-text">
              <span class="pref-label">仅显示有效链接</span>
              <span class="pref-hint">自动隐藏已判定失效的条目</span>
            </div>
            <button
              class="pref-toggle"
              :class="{ on: hideBadLinks }"
              role="switch"
              :aria-checked="hideBadLinks"
              aria-label="仅显示有效链接"
              @click="hideBadLinks = !hideBadLinks"
            />
          </div>
          <div class="pref-row">
            <div class="pref-text">
              <span class="pref-label">自动检测失效</span>
              <span class="pref-hint">搜索后自动批量检测新链接</span>
            </div>
            <button
              class="pref-toggle"
              :class="{ on: panStore.autoCheck }"
              role="switch"
              :aria-checked="panStore.autoCheck"
              aria-label="自动检测失效"
              @click="panStore.autoCheck = !panStore.autoCheck"
            />
          </div>
          <div class="pref-row">
            <div class="pref-text">
              <span class="pref-label">批量检测</span>
              <span class="pref-hint">单次上限 {{ PAN_CHECK_BATCH_CAP }} 条 · 页面嗅探 {{ PAN_SNIFF_CONCURRENCY }} 并发</span>
            </div>
            <span class="pref-value">{{ PAN_CHECK_BATCH_CAP }} 条/批</span>
          </div>
          <div class="pref-row">
            <div class="pref-text">
              <span class="pref-label">结果排序</span>
              <span class="pref-hint">{{ sortMode === 'relevance' ? '源站默认顺序（相关度优先）' : '按分享时间从新到旧' }}</span>
            </div>
            <button class="pref-value clickable" @click="cycleSort">
              {{ sortMode === 'relevance' ? '相关度' : '最新' }}
            </button>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.pan-page {
  /* 固定头部 + 内部滚动，与 MusicSearch 同构 */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 20px 26px 0;
}

.flex-spacer { flex: 1; }

/* === 主体两列 === */
.page-body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 16px;
}
.results-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.center-area {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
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
.provision-actions { display: flex; gap: 10px; justify-content: center; }

/* 错误告警 */
.error-alert { margin-bottom: 0; }
.error-body { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.error-actions { flex-shrink: 0; display: flex; gap: 6px; }
.alert-btn {
  border: 1px solid var(--border);
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  padding: 3px 10px;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.alert-btn:hover { border-color: var(--border-hover); color: var(--text-primary); }
.alert-btn.primary { border-color: color-mix(in oklab, var(--accent) 45%, transparent); color: var(--accent-text); }

/* === 盘类型快筛 === */
.filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.type-filters { display: flex; gap: 8px; flex-wrap: wrap; }
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 13px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out), transform 0.12s ease;
}
.filter-chip:hover:not(:disabled) { border-color: var(--border-hover); color: var(--text-primary); }
.filter-chip:active:not(:disabled) { transform: scale(0.96); }
.filter-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.filter-chip:disabled { opacity: 0.5; cursor: not-allowed; }
.filter-chip.active {
  background: var(--accent-bg);
  border-color: color-mix(in oklab, var(--accent) 40%, transparent);
  color: var(--accent-text);
  font-weight: 600;
}
.filter-count {
  height: 17px;
  padding: 0 5px;
  display: inline-flex;
  align-items: center;
  border-radius: 5px;
  background: color-mix(in oklab, currentColor 14%, transparent);
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
/* 页头统计收编为一行 mono 统计簇 */
.filter-stats {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.filter-actions { display: flex; gap: 8px; margin-left: auto; }
.head-spacer { flex: 1; }

/* === 结果滚动区 === */
.scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 20px;
}
.results-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 2px;
}
.foot-note { font-size: 11px; color: var(--text-muted); }
.foot-total { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; flex-shrink: 0; }

/* 骨架屏（分组卡形态） */
.skeleton-card {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sk-line--short { width: 55%; }
.sk-row { width: 70%; align-self: flex-start; }

/* === 右侧栏 === */
.rail {
  width: 320px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  padding-bottom: 20px;
}
.rail-card {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-surface);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex-shrink: 0;
}
.rail-head { display: flex; align-items: center; gap: 8px; }
.rail-head-icon { color: var(--text-muted); flex-shrink: 0; }
.rail-head-icon.accent { color: var(--accent-text); }
.rail-title { font-size: 12.5px; font-weight: 600; color: var(--text-primary); }
.rail-clear {
  border: none;
  background: none;
  padding: 2px 6px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  border-radius: var(--radius-sm, 6px);
  transition: color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.rail-clear:hover { color: var(--text-primary); background: var(--bg-hover); }

/* 服务状态 */
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 10.5px;
  background: var(--bg-elevated);
  color: var(--text-muted);
}
.live-pill--ok { color: var(--success); background: color-mix(in oklab, var(--success) 10%, transparent); }
.live-pill--checking { color: var(--warning); background: color-mix(in oklab, var(--warning) 10%, transparent); }
.live-pill--down { color: var(--danger); background: color-mix(in oklab, var(--danger) 10%, transparent); }
.live-pill .pill-dot { width: 5px; height: 5px; border-radius: 999px; background: currentcolor; }
.svc-addr-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.svc-addr {
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-latency { font-family: var(--font-mono, monospace); font-size: 10.5px; color: var(--text-secondary); flex-shrink: 0; font-variant-numeric: tabular-nums; }
.svc-actions { display: flex; gap: 8px; }
.rail-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.rail-btn:hover:not(:disabled) { border-color: var(--border-hover); color: var(--text-primary); }
.rail-btn:disabled { opacity: 0.5; cursor: default; }

/* 搜索历史 */
.history-list { display: flex; flex-direction: column; }
.history-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 6px;
  border-radius: 6px;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}
.history-row:hover { background: var(--bg-hover); }
.history-icon { color: var(--text-muted); opacity: 0.7; flex-shrink: 0; }
.history-query {
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.history-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  opacity: 0;
  cursor: pointer;
  transition: opacity var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.history-row:hover .history-del { opacity: 1; }
.history-del:hover { color: var(--danger); }

/* 偏好行 */
.pref-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
}
.pref-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pref-label { font-size: 12px; color: var(--text-primary); }
.pref-hint { font-size: 10px; color: var(--text-muted); }
.pref-value {
  font-size: 11px;
  color: var(--text-secondary);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.pref-value.clickable {
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-elevated);
  padding: 4px 10px;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.pref-value.clickable:hover { border-color: var(--accent); color: var(--accent-text); }

/* 开关（设计稿 30×17，on 态 accent 底 + knob 位移） */
.pref-toggle {
  position: relative;
  width: 30px;
  height: 17px;
  padding: 0;
  border: none;
  border-radius: 9px;
  background: var(--bg-active, var(--border));
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-fast) var(--ease-out);
}
.pref-toggle::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: #fff;
  transition: transform var(--duration-fast) var(--ease-out);
}
.pref-toggle.on { background: var(--accent); }
.pref-toggle.on::after { transform: translateX(13px); }
.pref-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

@media (prefers-reduced-motion: reduce) {
  .filter-chip, .rail-btn, .rail-clear, .bar-clear, .history-row, .pref-toggle, .toggle-knob, .alert-btn { transition: none; }
  .provision-spinner { animation-duration: 1.6s; }
}

/* 窄窗口：右侧栏收到底部 */
@media (max-width: 1080px) {
  .page-body { flex-direction: column; overflow-y: auto; }
  .results-col { flex: none; min-height: 480px; }
  .rail { width: 100%; overflow: visible; }
}
</style>
