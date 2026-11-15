<script setup lang="ts">
// 漫画库「排行」tab：无限滚动排行网格（原漫画排行页降级搬入）。
// getComicRanking 无跨源兜底（不像分类/首页），当前源无 rank 能力时
// 本 tab 显式回退到第一个具备 rank 能力的源拉取，不改写全局 currentSite。
import { computed, watch, onMounted } from 'vue'
import { NInfiniteScroll } from 'naive-ui'
import {
  getAllComicAdapters,
  getComicRanking,
  useComicSettingStore,
  type ComicListItem,
} from '@zplayer/shared/comic'
import ComicCardGrid from '@/components/comic/ComicCardGrid.vue'
import { useInfiniteScrollGrid } from '@/composables/useInfiniteScrollGrid'

const props = defineProps<{ revision: number }>()

const settingStore = useComicSettingStore()

// getComicRanking 无兜底：显式解析有效拉取源（当前源有 rank 用之，否则第一个 rank 源）
const rankAdapters = computed(() => getAllComicAdapters().filter(adapter => adapter.capabilities.rank))
const effectiveSite = computed(() => {
  const site = settingStore.currentSite
  if (rankAdapters.value.some(adapter => adapter.capabilities.rank && adapter.key === site)) return site
  return rankAdapters.value[0]?.key ?? site
})

const {
  items,
  loading,
  scrollAreaRef,
  gridRef: comicGridRef,
  skeletonCount: SKELETON_COUNT,
  reload,
  handleLoad,
} = useInfiniteScrollGrid<ComicListItem>({
  fetchPage: async (page: number) => {
    const list = await getComicRanking(page, effectiveSite.value)
    return { list, hasMore: list.length > 0 }
  },
})

// 源切换 / 源列表 revision 变化 → 重拉
watch(() => settingStore.currentSite, () => { void reload() })
watch(() => props.revision, () => { void reload() })
onMounted(() => { void reload() })
</script>

<template>
  <div class="ranking-tab">
    <div v-if="loading" class="scroll-area">
      <ComicCardGrid :items="[]" loading />
    </div>

    <template v-else>
      <ComicCardGrid v-if="!items.length" :items="[]" ranked empty-text="暂无排行数据" />

      <n-infinite-scroll
        v-else
        ref="scrollAreaRef"
        class="scroll-area"
        :distance="300"
        @load="handleLoad"
      >
        <div ref="comicGridRef">
          <ComicCardGrid :items="items" ranked />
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
.ranking-tab {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
/* n-infinite-scroll 内部自带滚动容器，只需撑满剩余高度 */
.scroll-area { flex: 1; min-height: 0; }
.loading-more { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 14px; padding: 14px 0 4px; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-md); background: var(--bg-elevated); }
</style>
