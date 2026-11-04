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
import { openComicCardShare } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'
import { useInfiniteScrollGrid } from '../../composables/useInfiniteScrollGrid'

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

const orderingOptions = [
  { label: '人气优先', value: 'popular' },
  { label: '更新优先', value: 'updated' },
]

const categoryUnavailable = computed(() => categoryAdapters.value.length === 0)

// 无限滚动通用逻辑（viewport-fill + token 守卫 + ResizeObserver + onActivated）
const {
  items,
  loading,
  hasMore,
  scrollAreaRef,
  gridRef: comicGridRef,
  skeletonCount: SKELETON_COUNT,
  reload,
  handleLoad,
} = useInfiniteScrollGrid<ComicListItem>({
  fetchPage: async (page: number) => {
    const list = await getComicCategoryComics(
      { category: activeCategory.value, ordering: ordering.value },
      page,
      settingStore.currentSite,
    )
    return { list, hasMore: list.length > 0 }
  },
})

async function loadCategories() {
  categories.value = await getComicCategories(settingStore.currentSite)
  if (!categories.value.some(category => category.id === activeCategory.value)) {
    activeCategory.value = 'all'
  }
}

function selectCategory(id: string) {
  if (id === activeCategory.value || loading.value) return
  activeCategory.value = id
  void reload()
}

function changeOrdering(value: string | number) {
  const next = value === 'updated' ? 'updated' : 'popular'
  if (next === ordering.value) return
  ordering.value = next
  void reload()
}

function changeSite(value: string | number) {
  const site = String(value)
  if (!site || site === settingStore.currentSite) return
  settingStore.currentSite = site
}

// ── 卡片悬浮分享（desktop 专属）：拉章节目录 → 海报，手机扫码选话看图 ──
const canShare = getDesktopPlatform().capabilities.legacyServices
const sharingComicKey = ref('')
function shareComic(item: ComicListItem, key: string) {
  if (sharingComicKey.value) return
  sharingComicKey.value = key
  void openComicCardShare(item).finally(() => { sharingComicKey.value = '' })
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
  await loadCategories()
  void reload()
})

async function initialize() {
  if (!categoryAdapters.value.some(adapter => adapter.key === settingStore.currentSite)) {
    settingStore.currentSite = categoryAdapters.value[0].key
    return
  }
  await loadCategories()
  await reload()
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
        <span class="page-subtitle">按题材浏览当前源，滚动加载更多</span>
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
        <n-button size="small" :loading="loading" @click="reload">刷新</n-button>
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
          <div v-for="i in SKELETON_COUNT" :key="'sk' + i" class="comic-skel" />
        </div>
      </div>

      <template v-else>
        <n-empty v-if="!items.length" description="该分类暂无内容" class="empty" />

        <!-- 无限滚动加载更多（与首页/排行一致） -->
        <n-infinite-scroll
          v-else
          ref="scrollAreaRef"
          class="scroll-area"
          :distance="300"
          @load="handleLoad"
        >
          <div ref="comicGridRef" class="comic-grid">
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
              <button
                v-if="canShare"
                class="comic-share"
                title="分享漫画，手机扫码选话阅读"
                :disabled="sharingComicKey === `${item.site}:${item.bookId}`"
                @click.stop="shareComic(item, `${item.site}:${item.bookId}`)"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="#fff"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/></svg>
              </button>
            </div>
          </div>
          <template #loading>
            <div class="loading-more">
              <div v-for="i in SKELETON_COUNT" :key="'lm' + i" class="comic-skel" />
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
.comic-item { cursor: pointer; position: relative; }
/* 悬浮分享入口（desktop 专属 canShare 才渲染）：右上角，hover 浮现 */
.comic-share {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.8);
  transition: opacity 0.18s, transform 0.18s, background 0.15s;
}
.comic-item:hover .comic-share,
.comic-item:focus-within .comic-share {
  opacity: 1;
  transform: scale(1);
}
.comic-share:hover:not(:disabled) { background: var(--accent); }
.comic-share:disabled { opacity: 0.6; cursor: default; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
.empty { padding: 56px 0; }
/* n-infinite-scroll 内部自带滚动容器，只需撑满剩余高度 */
.scroll-area { flex: 1; min-height: 0; }
.loading-more { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px; padding: 14px 0 4px; }
</style>
