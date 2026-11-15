<script setup lang="ts">
// 小说搜索页（redesign 收编顶栏）：标题与搜索上收顶栏（pageNav.search 缝注册 NovelSearchField，
// 状态经 useNovelSearchTrigger 总线共享），页面只剩历史/警告/结果列表。
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, shallowRef, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NEmpty, NIcon, NTag } from 'naive-ui'
import { WarningOutline } from '@vicons/ionicons5'
import {
  aggregatedSearch,
  getAllNovelAdapters,
  setBookHandoff,
  useNovelSettingStore,
  type MergedSearchResult,
} from '@zplayer/shared/novel'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useNovelSearchTrigger } from '@/composables/useNovelSearchTrigger'
import NovelSearchField from '@/components/novel/NovelSearchField.vue'
import NovelSearchResultCard from '@/components/novel/NovelSearchResultCard.vue'

defineOptions({ name: 'NovelSearch' })

const HISTORY_KEY = '__novel_search_history__'
const HISTORY_MAX = 20

const router = useRouter()
const route = useRoute()
const settingStore = useNovelSettingStore()

// ── 搜索触发上收顶栏（pageNav.search 缝）：keyword/searched 经总线与 NovelSearchField 共享 ──
const { keyword, searched, registerSearcher } = useNovelSearchTrigger()

// ── 顶栏面包屑 + 搜索：KeepAlive 页 mounted/activated 双写 ──
function syncPageNav() {
  setPageNav({ title: '小说搜索', midTitle: '小说中心', midTarget: '/novel', search: NovelSearchField })
}
onMounted(syncPageNav)
onActivated(() => {
  syncPageNav()
  // KeepAlive 回切后 setup 期注册已过期，重挂本页编排（last-activated searcher wins）
  registerSearcher(doSearch)
})
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => {
  registerSearcher(null)
  clearPageNav()
})

const loading = shallowRef(false)
const results = shallowRef<MergedSearchResult[]>([])
const history = shallowRef<string[]>([])
const warnings = shallowRef<Record<string, string>>({})
const searchError = shallowRef('')
let searchToken = 0

const siteNames = computed(() => Object.fromEntries(
  getAllNovelAdapters().map(adapter => [adapter.key, adapter.name]),
))
const searchableSourceCount = computed(() =>
  getAllNovelAdapters().filter(adapter => adapter.capabilities.search).length,
)

const emptyText = computed(() => {
  if (searchError.value) return searchError.value
  if (!searchableSourceCount.value) return '暂无可用书源，请先导入书源'
  if (!searched.value) return '搜索书名或作者以开始'
  return '没有找到相关小说'
})

const warningText = computed(() => {
  const names = Object.keys(warnings.value)
  if (!names.length) return ''
  return `${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 个` : ''}书源未返回结果`
})

function loadHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
    history.value = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []
  }
  catch {
    history.value = []
  }
}

function saveHistory(value: string) {
  history.value = [value, ...history.value.filter(item => item !== value)].slice(0, HISTORY_MAX)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value))
}

function removeHistory(value: string) {
  history.value = history.value.filter(item => item !== value)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.value))
}

function clearHistory() {
  history.value = []
  localStorage.removeItem(HISTORY_KEY)
}

async function doSearch(value?: string) {
  const query = (value ?? keyword.value).trim()
  if (!query) return

  const token = ++searchToken
  keyword.value = query
  saveHistory(query)
  settingStore.lastSearchKeyword = query
  loading.value = true
  searched.value = true
  results.value = []
  warnings.value = {}
  searchError.value = ''

  try {
    const response = await aggregatedSearch(query)
    if (token !== searchToken) return
    results.value = response.results
    warnings.value = response.warnings
  }
  catch (error) {
    if (token !== searchToken) return
    results.value = []
    warnings.value = {}
    searchError.value = (error as Error)?.message || '搜索失败，请稍后重试'
  }
  finally {
    if (token === searchToken) loading.value = false
  }
}

function openBook(result: MergedSearchResult) {
  // 整本书对象交接给详情页（各源自带 bookId）：换源列表零延迟上屏，
  // 换源兜底也优先试这些已知 bookId，免一进详情就全源重搜
  setBookHandoff(result)
  router.push({
    path: '/novel/detail',
    query: {
      site: result.preferredSite,
      bookId: result.primary.bookId,
      title: result.title || '',
      author: result.author || '',
    },
  })
}

// 搜索触发（输入/回车）已上收顶栏字段组件；总线注册本页搜索编排
registerSearcher(doSearch)

// KeepAlive 缓存后 route.query.q 变化不会重新触发 setup/onMounted，需显式监听
// （ComicSearch 同款接力：库页 goSearch 带词跳转 / 库页顶栏搜索字段深链入口）
watch(() => route.query.q, (q) => {
  if (typeof q === 'string' && q.trim()) doSearch(q)
})

onMounted(() => {
  loadHistory()
  // 冷启动深链 /novel/search?q=X：query 优先；无 q 才回填上次关键词
  if (route.query.q) doSearch(String(route.query.q))
  else keyword.value = settingStore.lastSearchKeyword || ''
})
</script>

<template>
  <div class="search-page -no-drag">
    <!-- 结果计数（原 PageHeader 侧栏收编为一行小字） -->
    <div v-if="!loading && results.length" class="result-line">
      <span class="result-count">{{ results.length }} 本书</span>
    </div>

    <section v-if="history.length && (!searched || (!loading && !results.length))" class="history-panel">
      <div class="history-head">
        <span class="history-label">搜索历史</span>
        <button class="history-clear" type="button" @click="clearHistory">清空</button>
      </div>
      <div class="history-tags">
        <n-tag
          v-for="item in history"
          :key="item"
          size="small"
          round
          closable
          class="history-tag"
          @click="doSearch(item)"
          @close="removeHistory(item)"
        >
          {{ item }}
        </n-tag>
      </div>
    </section>

    <div v-if="warningText" class="warning-bar">
      <n-icon size="14"><WarningOutline /></n-icon>
      <span>{{ warningText }}</span>
    </div>

    <section class="result-scroll">
      <div v-if="loading" class="result-list" aria-busy="true">
        <div v-for="index in 5" :key="index" class="skeleton-card">
          <div class="nv-skel skeleton-cover" />
          <div class="skeleton-body">
            <div class="nv-skel nv-skel-title skeleton-title" />
            <div class="nv-skel nv-skel-text skeleton-short" />
            <div class="nv-skel nv-skel-text skeleton-line" />
            <div class="nv-skel nv-skel-text skeleton-line skeleton-line--narrow" />
          </div>
        </div>
      </div>

      <n-empty v-else-if="!results.length" :description="emptyText" class="empty-state" />

      <div v-else class="result-list">
        <NovelSearchResultCard
          v-for="result in results"
          :key="result.key"
          :result="result"
          :site-names="siteNames"
          @open="openBook"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.search-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 20px 26px 0;
}

/* 结果计数行（原 PageHeader 侧栏收编） */
.result-line { flex-shrink: 0; margin-bottom: 10px; }
.result-count {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.history-panel {
  max-width: 720px;
  margin-bottom: 6px;
  flex-shrink: 0;
}

.history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.history-label {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
}

.history-clear {
  border: none;
  background: none;
  padding: 2px 4px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}

.history-clear:hover {
  color: var(--danger);
}

.history-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.history-tag {
  cursor: pointer;
}

.warning-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 12px;
  padding: 7px 10px;
  border: 1px solid color-mix(in oklab, var(--warning) 28%, transparent);
  border-radius: var(--radius-sm);
  background: color-mix(in oklab, var(--warning) 9%, transparent);
  color: var(--warning);
  font-size: 12px;
  flex-shrink: 0;
}

.result-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 22px;
}

.result-list {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.skeleton-card {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}

.skeleton-cover {
  aspect-ratio: 3 / 4;
}

.skeleton-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding-top: 3px;
}

.skeleton-title {
  width: 42%;
}

.skeleton-short {
  width: 24%;
}

.skeleton-line {
  width: 92%;
}

.skeleton-line--narrow {
  width: 66%;
}

.empty-state {
  min-height: 280px;
  display: flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 720px) {
  .search-page {
    padding: 18px 16px 0;
  }

  .skeleton-card {
    grid-template-columns: 78px minmax(0, 1fr);
    gap: 12px;
    padding: 10px;
  }
}
</style>
