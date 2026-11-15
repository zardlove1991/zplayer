<script setup lang="ts">
// 漫画库「分类」tab：分类 pills + 人气/更新排序 + 无限滚动网格（原漫画分类页降级搬入）。
// 源下拉已上提容器；分类列表随 currentSite 变化重载；数据拉取经 getComicCategoryComics
// 内建跨源兜底（当前源无能力时自动落到具备能力的源），列表恒可拉。
import { ref, shallowRef, watch, onMounted } from 'vue'
import { NInfiniteScroll, NSelect } from 'naive-ui'
import {
  getComicCategories,
  getComicCategoryComics,
  useComicSettingStore,
  type ComicCategoryOrder,
  type ComicListItem,
} from '@zplayer/shared/comic'
import ComicCardGrid from '@/components/comic/ComicCardGrid.vue'
import { useInfiniteScrollGrid } from '@/composables/useInfiniteScrollGrid'

const props = defineProps<{ revision: number }>()

const settingStore = useComicSettingStore()
const categories = ref<Array<{ id: string, name: string }>>([])
const activeCategory = ref('all')
const ordering = shallowRef<ComicCategoryOrder>('popular')

const orderingOptions = [
  { label: '人气优先', value: 'popular' },
  { label: '更新优先', value: 'updated' },
]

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
    )
    return { list, hasMore: list.length > 0 }
  },
})

async function loadCategories() {
  categories.value = await getComicCategories()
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

// 源切换 / 源列表 revision 变化 / 首次挂载 → 分类列表 + 列表重载
async function initialize() {
  await loadCategories()
  await reload()
}
watch(() => settingStore.currentSite, () => { void initialize() })
watch(() => props.revision, () => { void initialize() })
onMounted(() => { void initialize() })
</script>

<template>
  <div class="category-tab">
    <div class="filter-row">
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
      <n-select
        :value="ordering"
        :options="orderingOptions"
        size="tiny"
        style="width: 110px"
        @update:value="changeOrdering"
      />
    </div>

    <div v-if="loading" class="scroll-area">
      <ComicCardGrid :items="[]" loading />
    </div>

    <template v-else>
      <ComicCardGrid v-if="!items.length" :items="[]" empty-text="该分类暂无内容" />

      <n-infinite-scroll
        v-else
        ref="scrollAreaRef"
        class="scroll-area"
        :distance="300"
        @load="handleLoad"
      >
        <div ref="comicGridRef">
          <ComicCardGrid :items="items" />
        </div>
        <template #loading>
          <div class="loading-more">
            <div v-for="i in SKELETON_COUNT" :key="'lm' + i" class="comic-skel" />
          </div>
        </template>
      </n-infinite-scroll>
    </template>
  </div>
</template>

<style scoped>
.category-tab {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.filter-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
  margin-bottom: 14px;
}
.category-bar { display: flex; gap: 8px; flex-wrap: wrap; min-width: 0; flex: 1; }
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
/* n-infinite-scroll 内部自带滚动容器，只需撑满剩余高度 */
.scroll-area { flex: 1; min-height: 0; }
.loading-more { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px; padding: 14px 0 4px; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
</style>
