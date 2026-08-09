<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NInput, NButton, NEmpty } from 'naive-ui'
import { aggregatedSearch, useNovelSettingStore, type MergedSearchResult } from '@zplayer/shared/novel'

const router = useRouter()
const settingStore = useNovelSettingStore()
const keyword = ref('')
const loading = ref(false)
const results = ref<MergedSearchResult[]>([])
const history = ref<string[]>([])

const HISTORY_KEY = '__novel_search_history__'

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    history.value = raw ? JSON.parse(raw) : []
  }
  catch { history.value = [] }
}
function saveHistory(kw: string) {
  const list = [kw, ...history.value.filter(h => h !== kw)].slice(0, 20)
  history.value = list
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list))
}

async function doSearch(kw?: string) {
  const q = (kw ?? keyword.value).trim()
  if (!q) return
  keyword.value = q
  saveHistory(q)
  settingStore.lastSearchKeyword = q
  loading.value = true
  results.value = []
  try {
    const { results: r } = await aggregatedSearch(q)
    results.value = r
  }
  finally {
    loading.value = false
  }
}

function openBook(r: MergedSearchResult) {
  const site = r.preferredSite
  const bookId = r.primary.bookId
  router.push({ path: '/novel/detail', query: { site, bookId, title: r.title || '', author: r.author || '' } })
}

onMounted(() => {
  loadHistory()
  if (settingStore.lastSearchKeyword) {
    keyword.value = settingStore.lastSearchKeyword
  }
})
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">小说搜索</h1>
      <div class="search-box">
        <n-input v-model:value="keyword" placeholder="书名 / 作者" clearable @keyup.enter="doSearch()" />
        <n-button type="primary" :loading="loading" @click="doSearch()">搜索</n-button>
      </div>
    </header>

   <div v-if="history.length && !results.length" class="history">
     <div class="history-label">搜索历史</div>
     <div class="history-tags">
       <button v-for="h in history" :key="h" class="history-tag" @click="doSearch(h)">{{ h }}</button>
     </div>
   </div>

    <!-- Skeleton -->
    <div v-if="loading" class="result-list">
      <div v-for="i in 5" :key="'sk' + i" class="result-item" style="cursor: default;">
        <div class="nv-skel result-cover" />
        <div class="result-info">
          <div class="nv-skel nv-skel-title" style="width: 40%; margin-bottom: 8px;" />
          <div class="nv-skel nv-skel-text" style="width: 25%; margin-bottom: 12px;" />
          <div class="nv-skel nv-skel-text" style="width: 100%; margin-bottom: 4px;" />
          <div class="nv-skel nv-skel-text" style="width: 80%;" />
        </div>
      </div>
    </div>

    <n-empty v-else-if="!results.length" description="搜索小说以开始" class="empty" />
    <div v-else class="result-list">
      <div v-for="r in results" :key="r.key" class="result-item" @click="openBook(r)">
        <img v-if="r.coverUrl" :src="r.coverUrl" class="result-cover" />
        <div class="result-info">
          <div class="result-title">{{ r.title }}</div>
          <div class="result-author">{{ r.author }}</div>
          <div class="result-desc">{{ r.description }}</div>
          <div class="result-meta">
            <span class="result-count">{{ r.sourceCount }} 源</span>
            <span v-for="s in r.sources" :key="s.site" class="result-site">{{ s.site }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
.page-title { font-family: var(--font-display); font-size: 18px; font-weight: 800; color: var(--text-primary); margin: 0; flex-shrink: 0; }
.search-box { display: flex; gap: 8px; max-width: 560px; flex-shrink: 0; }
.history-label { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }
.history-tag {
  padding: 4px 12px; border-radius: 999px; font-size: 12px;
  background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); cursor: pointer;
}
.history-tag:hover { color: var(--accent); border-color: var(--accent); }
.empty { padding: 80px 0; }
.result-list { display: flex; flex-direction: column; gap: 12px; }
.result-item {
  display: flex; gap: 14px; padding: 12px; border-radius: var(--radius-md);
  background: var(--bg-elevated); border: 1px solid var(--border); cursor: pointer; transition: border-color 0.15s;
}
.result-item:hover { border-color: var(--accent); }
.result-cover { width: 64px; height: 88px; object-fit: cover; border-radius: 6px; flex-shrink: 0; }
.result-info { min-width: 0; flex: 1; }
.result-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
.result-author { font-size: 13px; color: var(--text-muted); margin: 2px 0 4px; }
.result-desc {
  font-size: 13px; color: var(--text-secondary);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.result-meta { display: flex; align-items: center; gap: 8px; margin-top: 6px; flex-wrap: wrap; }
.result-count { font-size: 12px; color: var(--accent); }
.result-site { font-size: 12px; padding: 2px 8px; border-radius: 4px; background: var(--accent-bg); color: var(--accent); }
</style>
