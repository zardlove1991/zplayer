<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInput, NTag } from 'naive-ui'
import { SearchOutline, WarningOutline } from '@vicons/ionicons5'
import {
  aggregatedSearch,
  getAllNovelAdapters,
  setBookHandoff,
  useNovelSettingStore,
  type MergedSearchResult,
} from '@zplayer/shared/novel'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import NovelSearchResultCard from '@/components/novel/NovelSearchResultCard.vue'

defineOptions({ name: 'NovelSearch' })

const HISTORY_KEY = '__novel_search_history__'
const HISTORY_MAX = 20

const router = useRouter()
const settingStore = useNovelSettingStore()

const keyword = shallowRef('')
const loading = shallowRef(false)
const searched = shallowRef(false)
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
  // 交接搜索已算出的跨源候选（各源自带 bookId）给详情页：换源列表零延迟上屏，
  // 换源兜底也优先试这些已知 bookId，免一进详情就全源重搜
  setBookHandoff(result.sources, result.title || '', result.author || '')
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

onMounted(() => {
  loadHistory()
  keyword.value = settingStore.lastSearchKeyword || ''
})
</script>

<template>
  <div class="search-page -no-drag">
    <PageHeader
      kicker="文库检索"
      title="小说搜索"
      description="聚合书源，同名结果自动合并"
      class="page-header"
    >
      <template #side>
        <span v-if="!loading && results.length" class="result-count">{{ results.length }} 本书</span>
      </template>
    </PageHeader>

    <section class="search-panel">
      <n-input
        v-model:value="keyword"
        class="search-input"
        placeholder="书名 / 作者"
        size="large"
        round
        clearable
        :disabled="loading"
        @keyup.enter="doSearch()"
      >
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
      <n-button type="primary" size="large" round :loading="loading" @click="doSearch()">
        <template #icon><n-icon><SearchOutline /></n-icon></template>
        搜索
      </n-button>
    </section>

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
  padding: 24px 28px 0;
}

.page-header {
  flex-shrink: 0;
}

.search-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  max-width: 720px;
  margin: 18px 0 14px;
  flex-shrink: 0;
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

.result-count {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

@media (max-width: 720px) {
  .search-page {
    padding: 18px 16px 0;
  }

  .search-panel {
    grid-template-columns: minmax(0, 1fr);
  }

  .skeleton-card {
    grid-template-columns: 78px minmax(0, 1fr);
    gap: 12px;
    padding: 10px;
  }
}
</style>
