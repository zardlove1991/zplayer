<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NInfiniteScroll, NSelect } from 'naive-ui'
import {
  getAllComicAdapters,
  getComicRanking,
  useComicSourceStore,
  useComicSettingStore,
  type ComicListItem,
} from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'
import { openComicCardShare } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'
import { useInfiniteScrollGrid } from '../../composables/useInfiniteScrollGrid'

defineOptions({ name: 'ComicRanking' })

const RANK_TOP_COUNT = 3 // Top 3 排名号用强调色高亮

const router = useRouter()
const settingStore = useComicSettingStore()
const comicSourceStore = useComicSourceStore()
// 自定义规则 / 内置源开关变更时，rankAdapters 列表会刷新，触发 watch 重新初始化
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

const rankAdapters = computed(() => {
  void adapterRevision.value
  return getAllComicAdapters().filter(adapter => adapter.capabilities.rank)
})
const siteOptions = computed(() => rankAdapters.value.map(adapter => ({
  label: adapter.name,
  value: adapter.key,
})))
const rankUnavailable = computed(() => rankAdapters.value.length === 0)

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
    const list = await getComicRanking(page, settingStore.currentSite)
    return { list, hasMore: list.length > 0 }
  },
})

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

async function initialize() {
  if (rankUnavailable.value) return
  // 同族镜像切换：保留 currentSite 已被纳入候选源（不做变更）
  if (!rankAdapters.value.some(adapter => adapter.key === settingStore.currentSite)) {
    settingStore.currentSite = rankAdapters.value[0].key
    return
  }
  await reload()
}

watch(rankAdapters, async (adapters, previous) => {
  if (!adapters.length) return
  // 首次填充或源列表被裁剪到不含 currentSite：重新初始化
  if (previous?.length && adapters.some(adapter => adapter.key === settingStore.currentSite)) return
  await initialize()
})

// 切换漫画源：重新拉首屏
watch(() => settingStore.currentSite, async (site, previous) => {
  if (site === previous || rankUnavailable.value) return
  await reload()
})

// 首次进入页面：rankAdapters 可能已经在 store 初始化时填充（watcher 只在变化时触发，不会 fire），
// 这里兜底显式调一次 initialize()
onMounted(() => {
  void initialize()
})
</script>

<template>
  <div class="rank-page -no-drag">
    <header class="page-header">
      <div class="header-copy">
        <h1 class="page-title">漫画排行</h1>
        <span class="page-subtitle">按当前漫画源实时拉取，滚动加载更多</span>
      </div>
      <div class="header-actions">
        <n-select
          :value="settingStore.currentSite"
          :options="siteOptions"
          size="small"
          style="width: 160px"
          @update:value="(v: string | number) => settingStore.currentSite = String(v)"
        />
        <n-button size="small" :loading="loading" @click="reload">刷新</n-button>
      </div>
    </header>

    <n-empty v-if="rankUnavailable" description="当前没有支持排行榜的漫画源" class="empty" />

    <div v-else-if="loading" class="scroll-area">
      <div class="comic-grid">
        <div v-for="i in SKELETON_COUNT" :key="'sk' + i" class="comic-skel" />
      </div>
    </div>

    <template v-else>
      <n-empty v-if="!items.length" description="暂无排行数据" class="empty" />

      <n-infinite-scroll
        v-else
        ref="scrollAreaRef"
        class="scroll-area"
        :distance="300"
        @load="handleLoad"
      >
        <div ref="comicGridRef" class="comic-grid">
          <div
            v-for="(item, index) in items"
            :key="`${item.site}:${item.bookId}`"
            class="rank-item"
            @click="openComic(item)"
          >
            <span class="rank-no" :class="{ 'rank-no--top': index < RANK_TOP_COUNT }">
              {{ index + 1 }}
            </span>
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
  </div>
</template>

<style scoped>
.rank-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px;
}
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
  flex-shrink: 0;
}
.header-copy { min-width: 0; }
.page-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: var(--tracking-tighter);
  color: var(--text-primary);
}
.page-subtitle {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* n-infinite-scroll 内部自带滚动容器，只需撑满剩余高度 */
.scroll-area {
  flex: 1;
  min-height: 0;
}

.comic-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 14px;
}
.rank-item {
  position: relative;
  cursor: pointer;
}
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
.rank-item:hover .comic-share,
.rank-item:focus-within .comic-share {
  opacity: 1;
  transform: scale(1);
}
.comic-share:hover:not(:disabled) { background: var(--accent); }
.comic-share:disabled { opacity: 0.6; cursor: default; }
.rank-no {
  position: absolute;
  z-index: 1;
  top: 8px;
  left: 8px;
  min-width: 26px;
  height: 22px;
  padding: 0 7px;
  border-radius: var(--radius-sm);
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  line-height: 22px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
/* redesign：TOP3 徽标升级为渐变+辉光，与 4 名以后的深底拉开层级 */
.rank-no--top {
  background: var(--accent-gradient);
  color: #fff;
  box-shadow: 0 4px 12px var(--accent-glow);
}

.comic-skel {
  aspect-ratio: 2 / 3;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}
.empty { padding: 56px 0; }
.loading-more {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 14px;
  padding: 14px 0 4px;
}
</style>
