<script setup lang="ts">
// 漫画搜索页（redesign 收编顶栏）：标题与搜索上收顶栏（pageNav.search 缝注册 ComicSearchField，
// 状态经 useComicSearchTrigger 总线共享），页面只剩历史 + 结果网格。
import { ref, onActivated, onBeforeUnmount, onDeactivated, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NEmpty } from 'naive-ui'
import { searchComic, useComicSettingStore, type ComicListItem } from '@zplayer/shared/comic'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useComicSearchTrigger } from '@/composables/useComicSearchTrigger'
import ComicSearchField from '@/components/comic/ComicSearchField.vue'
import ComicCard from '../../components/comic/ComicCard.vue'

const route = useRoute()
const router = useRouter()
const settingStore = useComicSettingStore()

// ── 搜索触发上收顶栏（pageNav.search 缝）：keyword/searched 经总线与 ComicSearchField 共享 ──
const { keyword, searched, registerSearcher } = useComicSearchTrigger()

// ── 顶栏面包屑 + 搜索：KeepAlive 页 mounted/activated 双写 ──
function syncPageNav() {
  setPageNav({ title: '漫画搜索', midTitle: '漫画中心', midTarget: '/comic', search: ComicSearchField })
}
onMounted(syncPageNav)
onActivated(() => {
  syncPageNav()
  // KeepAlive 回切后 setup 期注册已过期，重挂本页编排（防跨模块 stale searcher）
  registerSearcher(doSearch)
})
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => {
  registerSearcher(null)
  clearPageNav()
})

const HISTORY_KEY = 'comic-search-history'
const history = ref<string[]>([])
const loading = ref(false)
const results = ref<ComicListItem[]>([])

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    history.value = raw ? JSON.parse(raw) : []
  }
  catch {
    history.value = []
  }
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
  searched.value = true
  results.value = []
  try {
    results.value = await searchComic(q)
  }
  catch (e) {
    console.error('[Comic] 搜索失败:', e)
  }
  finally {
    loading.value = false
  }
}

function openComic(item: ComicListItem) {
  router.push({
    path: '/comic/detail',
    query: {
      site: item.site,
      bookId: item.bookId,
      title: item.title || '',
      authors: item.authors?.join(' / ') || '',
    },
  })
}

// KeepAlive 缓存后 route.query.q 变化不会重新触发 setup/onMounted，需显式监听
watch(() => route.query.q, (q) => {
  const value = Array.isArray(q) ? q[0] : q
  if (value) {
    keyword.value = value
    doSearch(value)
  }
})

// 搜索触发（输入/回车）已上收顶栏字段组件；总线注册本页搜索编排
registerSearcher(doSearch)

onMounted(() => {
  loadHistory()
  if (route.query.q) doSearch(String(route.query.q))
  else if (settingStore.lastSearchKeyword && !keyword.value) {
    keyword.value = settingStore.lastSearchKeyword
  }
})
</script>

<template>
  <div class="page">
    <div v-if="history.length && !results.length && !loading" class="history">
      <div class="history-label">搜索历史</div>
      <div class="history-tags">
        <button v-for="h in history" :key="h" class="history-tag" @click="doSearch(h)">{{ h }}</button>
      </div>
    </div>

    <!-- Skeleton -->
    <div v-if="loading" class="comic-grid">
      <div v-for="i in 12" :key="'sk' + i" class="comic-skel" />
    </div>

    <n-empty v-else-if="searched && !results.length" description="没有找到相关漫画" class="empty" />
    <div v-else-if="results.length" class="comic-grid">
      <div v-for="b in results" :key="b.bookId" class="comic-item" @click="openComic(b)">
        <ComicCard :cover-url="b.coverUrl" :title="b.title" :authors="b.authors" :last-chapter="b.lastChapter" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.history-label { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px; }
.history-tag {
  padding: 4px 12px; border-radius: 999px; font-size: 12px;
  background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border); cursor: pointer;
}
.history-tag:hover { color: var(--accent); border-color: var(--accent); }
.empty { padding: 80px 0; }
.comic-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 18px; }
.comic-item { cursor: pointer; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
</style>