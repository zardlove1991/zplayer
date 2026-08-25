<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NInfiniteScroll, NSelect } from 'naive-ui'
import {
  getCategoryComicAdapters,
  getComicCategories,
  getComicCategoryComics,
  useComicSourceStore,
  useComicSettingStore,
  type ComicCategoryOrder,
  type ComicListItem,
} from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'

defineOptions({ name: 'ComicCategory' })

const router = useRouter()
const settingStore = useComicSettingStore()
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
const categoryAdapters = computed(() => {
  void adapterRevision.value
  return getCategoryComicAdapters()
})
const siteOptions = computed(() => categoryAdapters.value.map(adapter => ({
  label: adapter.name,
  value: adapter.key,
})))

const categories = ref<Array<{ id: string, name: string }>>([])
const activeCategory = ref('all')
const ordering = shallowRef<ComicCategoryOrder>('popular')
const items = ref<ComicListItem[]>([])
const page = shallowRef(1)
const hasMore = shallowRef(true)
const loading = shallowRef(false)
const loadingMore = shallowRef(false)
let loadSeq = 0

const orderingOptions = [
  { label: '人气优先', value: 'popular' },
  { label: '更新优先', value: 'updated' },
]

const categoryUnavailable = computed(() => categoryAdapters.length === 0)

async function loadCategories() {
  categories.value = await getComicCategories(settingStore.currentSite)
  if (!categories.value.some(category => category.id === activeCategory.value)) {
    activeCategory.value = 'all'
  }
}

/** 重置加载第一页（切分类/排序/源/刷新时调用） */
async function load() {
  const seq = ++loadSeq
  loading.value = true
  hasMore.value = true
  try {
    const list = await getComicCategoryComics(
      { category: activeCategory.value, ordering: ordering.value },
      1,
      settingStore.currentSite,
    )
    if (seq !== loadSeq) return
    items.value = list
    page.value = 1
    hasMore.value = list.length > 0
  }
  finally {
    if (seq === loadSeq) loading.value = false
  }
}

// 无限滚动加载下一页（与首页/小说库一致）：resolve=加载完成可继续，reject=无更多或失败。
// 失败不推进页码，滚动再次触发时重试同一页；reset 打断时丢弃本次结果。
async function handleLoadMore(): Promise<void> {
  if (!hasMore.value) return Promise.reject()
  if (loading.value || loadingMore.value) return Promise.resolve()
  const seq = ++loadSeq
  const nextPage = page.value + 1
  loadingMore.value = true
  try {
    const list = await getComicCategoryComics(
      { category: activeCategory.value, ordering: ordering.value },
      nextPage,
      settingStore.currentSite,
    )
    if (seq === loadSeq) {
      items.value = [...items.value, ...list]
      page.value = nextPage
      hasMore.value = list.length > 0
    }
    return Promise.resolve()
  }
  catch {
    return Promise.reject()
  }
  finally {
    if (seq === loadSeq) loadingMore.value = false
  }
}

function selectCategory(id: string) {
  if (id === activeCategory.value || loading.value) return
  activeCategory.value = id
  void load()
}

function changeOrdering(value: string | number) {
  const next = value === 'updated' ? 'updated' : 'popular'
  if (next === ordering.value) return
  ordering.value = next
  void load()
}

function changeSite(value: string | number) {
  const site = String(value)
  if (!site || site === settingStore.currentSite) return
  settingStore.currentSite = site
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

watch(() => settingStore.currentSite, async (site, previous) => {
  if (site === previous || categoryUnavailable.value) return
  items.value = []
  await loadCategories()
  void load()
})

async function initialize() {
  if (!categoryAdapters.value.some(adapter => adapter.key === settingStore.currentSite)) {
    settingStore.currentSite = categoryAdapters.value[0].key
    return
  }
  await loadCategories()
  await load()
}

watch(categoryAdapters, async (adapters, previous) => {
  if (!adapters.length) return
  if (previous?.length && adapters.some(adapter => adapter.key === settingStore.currentSite)) return
  await initialize()
})

onMounted(() => {
  if (categoryUnavailable.value) return
  void initialize()
})
</script>

<template>
  <div class="category-page">
    <header class="page-header">
      <div class="header-copy">
        <h1 class="page-title">漫画分类</h1>
        <span class="page-subtitle">按题材浏览当前源</span>
      </div>
      <div class="header-actions">
        <n-select
          :value="settingStore.currentSite"
          :options="siteOptions"
          size="small"
          style="width: 160px"
          @update:value="changeSite"
        />
        <n-select
          :value="ordering"
          :options="orderingOptions"
          size="small"
          style="width: 128px"
          @update:value="changeOrdering"
        />
        <n-button size="small" :loading="loading" @click="load">刷新</n-button>
      </div>
    </header>

    <n-empty v-if="categoryUnavailable" description="当前没有支持分类浏览的漫画源" class="empty" />

    <template v-else>
      <div class="category-bar">
        <button
          v-for="category in categories"
          :key="category.id"
          class="category-pill"
          :class="{ active: category.id === activeCategory }"
          type="button"
          @click="selectCategory(category.id)"
        >{{ category.name }}</button>
      </div>

      <div v-if="loading" class="scroll-area">
        <div class="comic-grid">
          <div v-for="i in 12" :key="'sk' + i" class="comic-skel" />
        </div>
      </div>

      <template v-else>
        <n-empty v-if="!items.length" description="该分类暂无内容" class="empty" />

        <!-- 无限滚动加载更多（与首页/小说库一致） -->
        <n-infinite-scroll v-else class="scroll-area" :distance="300" @load="handleLoadMore">
          <div class="comic-grid">
            <div
              v-for="item in items"
              :key="`${item.site}:${item.bookId}`"
              class="comic-item"
              @click="openComic(item)"
            >
              <ComicCard
                :cover-url="item.coverUrl"
                :title="item.title"
                :authors="item.authors"
                :last-chapter="item.lastChapter"
              />
            </div>
          </div>
          <template #loading>
            <div class="loading-more">
              <div v-for="i in 12" :key="'lm' + i" class="comic-skel" />
            </div>
          </template>
        </n-infinite-scroll>
      </template>
    </template>
  </div>
</template>

<style scoped>
.category-page { height: 100%; display: flex; flex-direction: column; overflow: hidden; padding: 18px 24px; }
.page-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 14px; flex-shrink: 0; }
.header-copy { min-width: 0; }
.page-title { margin: 0; font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); }
.page-subtitle { display: block; margin-top: 4px; font-size: 12px; color: var(--text-muted); }
.header-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.category-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; flex-shrink: 0; }
.category-pill {
  height: 30px;
  padding: 0 13px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}
.category-pill:hover { border-color: var(--border-hover); color: var(--text-primary); }
.category-pill.active { border-color: var(--accent); background: var(--accent-bg); color: var(--accent); font-weight: 600; }
.comic-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px; }
.comic-item { cursor: pointer; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
.empty { padding: 56px 0; }
/* n-infinite-scroll 内部自带滚动容器，只需撑满剩余高度 */
.scroll-area { flex: 1; min-height: 0; }
.loading-more { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px; padding: 14px 0 4px; }
</style>
