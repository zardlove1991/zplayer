<script setup lang="ts">
import { shallowRef, computed, onMounted, onActivated, onBeforeUnmount, onDeactivated, watch } from 'vue'
import { NButton, NPopover, NRadioButton, NRadioGroup, NSelect } from 'naive-ui'
import { useRouter, useRoute } from 'vue-router'
import {
  getAllComicAdapters,
  getCategoryComicAdapters,
  useComicSourceHealthStore,
  useComicSourceHealth,
  useComicSourceStore,
  useComicSettingStore,
  comicDotClassFor,
  comicFormatRelativeTime,
  summarizeComicHealth,
  type ComicBrowseTab,
} from '@zplayer/shared/comic'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useComicSearchTrigger } from '@/composables/useComicSearchTrigger'
import ComicSearchField from '@/components/comic/ComicSearchField.vue'
import ComicHomeTab from './tabs/ComicHomeTab.vue'
import ComicCategoryTab from './tabs/ComicCategoryTab.vue'
import ComicRankingTab from './tabs/ComicRankingTab.vue'

const router = useRouter()
// ── 搜索上收顶栏（pageNav.search 缝）：keyword 经 useComicSearchTrigger 总线与 ComicSearchField 共享 ──
const { keyword, registerSearcher } = useComicSearchTrigger()
const route = useRoute()

// ── 漫画源健康检测 + 源列表 revision（tab 显隐与顶栏源下拉依赖）──
const healthStore = useComicSourceHealthStore()
const { checkOne } = useComicSourceHealth()
const comicSourceStore = useComicSourceStore()
const adapterRevision = shallowRef(0)
watch(
  () => ({
    customRules: comicSourceStore.customRules,
    enabledBuiltinKeys: comicSourceStore.enabledBuiltinKeys,
  }),
  () => {
    adapterRevision.value++
  },
  { deep: true },
)
const allAdapters = computed(() => {
  void adapterRevision.value
  return getAllComicAdapters()
})

// ── 浏览聚合：模式切换（推荐/分类/排行），tab 记忆进 comicSettingStore.currentTab（设备本地）──
const comicSettingStore = useComicSettingStore()
const showCategory = computed(() => {
  void adapterRevision.value
  return getCategoryComicAdapters().length > 0
})
const showRanking = computed(() => {
  void adapterRevision.value
  return getAllComicAdapters().some(adapter => adapter.capabilities.rank)
})
const activeTab = computed<ComicBrowseTab>({
  get: () => {
    const tab = comicSettingStore.currentTab
    if (tab === 'category' && !showCategory.value) return 'home'
    if (tab === 'ranking' && !showRanking.value) return 'home'
    return tab
  },
  set: (tab) => {
    // radio 切换：写记忆 + URL 同步（replace 免历史噪声，深链可分享）
    comicSettingStore.currentTab = tab
    router.replace({ query: { ...route.query, tab } })
  },
})

// 深链 /comic?tab=X：query 显式给出时以 query 为准（非法/被隐藏的 tab 回退推荐）。
// immediate：挂载时 query 已带 tab（redirect 落地）也要吃一次。
watch(() => route.query.tab, (tab) => {
  if (typeof tab !== 'string') return
  const requested = tab as ComicBrowseTab
  const valid = requested === 'home' || (requested === 'category' && showCategory.value) || (requested === 'ranking' && showRanking.value)
  comicSettingStore.currentTab = valid ? requested : 'home'
}, { immediate: true })

const activeTabComponent = computed(() => {
  switch (activeTab.value) {
    case 'category': return ComicCategoryTab
    case 'ranking': return ComicRankingTab
    default: return ComicHomeTab
  }
})

/** 首页的搜索编排 = 带词跳搜索页（ComicSearch 的路由 watcher 接力 doSearch） */
function goSearch(kw?: string) {
  const q = (kw ?? keyword.value).trim()
  if (!q) return
  keyword.value = q
  router.push({ path: '/comic/search', query: { q } })
}

// ── 顶栏面包屑 + 搜索：KeepAlive 页 mounted/activated 双写（last-activated searcher wins）──
function syncPageNav() {
  setPageNav({ title: '漫画', search: ComicSearchField })
}
onMounted(syncPageNav)
onActivated(() => {
  syncPageNav()
  // KeepAlive 回切后 setup 期注册已过期，重挂本页编排
  registerSearcher(goSearch)
})
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => {
  registerSearcher(null)
  clearPageNav()
})
registerSearcher(goSearch)

// 漫画源切换（同族镜像：copymanga / rela1-3）；tab 数据经各自 watcher 随源切换重拉
const siteOptions = computed(() =>
  allAdapters.value.map(a => ({ label: a.name, value: a.key })),
)

function onSiteChange(key: string) {
  if (!key) return
  comicSettingStore.currentSite = key
  checkOne(key)
}

function onHealthDotClick(siteId: string) {
  checkOne(siteId)
}
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">漫画</h1>
      <n-radio-group v-model:value="activeTab" size="small" class="mode-group">
        <n-radio-button value="home">推荐</n-radio-button>
        <n-radio-button v-if="showCategory" value="category">分类</n-radio-button>
        <n-radio-button v-if="showRanking" value="ranking">排行</n-radio-button>
      </n-radio-group>
      <n-select
        class="source-select"
        :value="comicSettingStore.currentSite"
        :options="siteOptions"
        size="small"
        @update:value="onSiteChange"
      />
    </header>

    <!-- 漫画源健康状态 -->
    <div class="source-health-bar">
      <n-popover
        v-for="adapter in allAdapters"
        :key="adapter.key"
        trigger="hover"
        placement="bottom"
      >
        <template #trigger>
          <div class="source-health-pill" @click="onHealthDotClick(adapter.key)">
            <span class="health-dot" :class="comicDotClassFor(adapter.key, healthStore.results)" />
            <span class="source-health-name">{{ adapter.name }}</span>
          </div>
        </template>
        <div class="health-tooltip">
          <template v-if="healthStore.results[adapter.key]">
            <div class="tt-status">{{ summarizeComicHealth(healthStore.results[adapter.key]) }}</div>
            <div class="tt-time">检测于 {{ comicFormatRelativeTime(healthStore.results[adapter.key].checkedAt) }}</div>
          </template>
          <div v-else class="tt-unknown">未检测</div>
          <n-button
            size="tiny"
            :loading="healthStore.isCheckingId(adapter.key)"
            @click="checkOne(adapter.key)"
          >重新检测</n-button>
        </div>
      </n-popover>
    </div>

    <!-- 浏览聚合：三 tab 内容（KeepAlive 保 tab 状态，切回零重拉） -->
    <div class="tab-area">
      <KeepAlive>
        <component :is="activeTabComponent" :key="activeTab" :revision="adapterRevision" />
      </KeepAlive>
    </div>
  </div>
</template>

<style scoped>
.page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px;
}
.page-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 14px; flex-shrink: 0; }
.page-title { font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); margin: 0; flex-shrink: 0; }
.mode-group { flex-shrink: 0; margin-right: auto; }
.source-select { width: 150px; flex-shrink: 0; }
.tab-area { flex: 1; min-height: 0; overflow-y: auto; }

/* 漫画源健康状态 */
.source-health-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; flex-shrink: 0; }
.source-health-pill {
  display: flex; align-items: center; gap: 6px;
  padding: 4px 12px; border-radius: 999px;
  background: var(--bg-elevated); border: 1px solid var(--border);
  cursor: pointer; transition: all 0.15s;
}
.source-health-pill:hover { border-color: var(--border-hover); }
.health-dot { width: 8px; height: 8px; border-radius: 50%; background: #ccc; flex-shrink: 0; }
.source-health-name { font-size: 12px; color: var(--text-secondary); }
.health-tooltip { display: flex; flex-direction: column; gap: 6px; max-width: 220px; }
.tt-status { font-size: 13px; color: var(--text-primary); }
.tt-time { font-size: 12px; color: var(--text-muted); }
.tt-unknown { font-size: 13px; color: var(--text-muted); }

/* 色点状态 */
:deep(.dot-healthy) { background: var(--health-ok) !important; }
:deep(.dot-degraded) { background: var(--health-warn) !important; }
:deep(.dot-unhealthy) { background: var(--health-bad) !important; }
:deep(.dot-unknown) { background: #ccc !important; }
</style>
