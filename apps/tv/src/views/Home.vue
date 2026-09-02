<script setup lang="ts">
import { ref, computed, watch, onMounted, onActivated, onBeforeUnmount, nextTick } from 'vue'
import { NEmpty, NSkeleton, NInfiniteScroll } from 'naive-ui'
import VideoCard from '../components/VideoCard.vue'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TvTabs from '@zplayer/app-core/components/TabBar.vue'
import { useSource } from '@zplayer/shared/video'
import { useFilm } from '@zplayer/shared/video'
import { useSiteStore } from '@zplayer/shared/video'

defineOptions({ name: 'Home' })

const REC_TAG = '__rec__'

const siteStore = useSiteStore()
const { currentAdapter } = useSource()
const { getCategories, getVideoList } = useFilm()

// 默认始终有"推荐" tab（对齐 H5 逻辑：推荐 tab 用空 tid 加载全部视频）
const categories = ref<{ id: string, name: string }[]>([{ id: REC_TAG, name: '推荐' }])
const activeCategory = ref(REC_TAG)
const videoList = ref<any[]>([])
const loadingCategories = ref(false)
const loadingList = ref(true)
const currentPage = ref(1)
const pageCount = ref(1)
const errorMsg = ref('')
const filling = ref(false)

// CMS 每页固定 20 条；TV 大屏下可能铺不满滚动容器，导致 infinite scroll 不触发。
const MAX_FILL_PAGES = 4
let fillToken = 0

const scrollShellRef = ref<HTMLElement | null>(null)
const posterGridRef = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | null = null

// 骨架屏占位：固定 12 个（auto-fill 网格按宽度自动排布，多出的在滚动容器内）
const SKELETON_COUNT = 12

const hasMore = computed(() => currentPage.value < pageCount.value)

const currentTid = computed(() => activeCategory.value === REC_TAG ? '' : activeCategory.value)
const categoryTabs = computed(() =>
  categories.value.map(c => ({ key: c.id, label: c.name })),
)

async function loadCategories() {
  if (!currentAdapter.value) { categories.value = [{ id: REC_TAG, name: '推荐' }]; activeCategory.value = REC_TAG; return }
  loadingCategories.value = true
  errorMsg.value = ''
  try {
    const cats = await getCategories() || []
    // 推荐 tab 始终在最前面，后面追加 API 返回的分类；默认保持推荐选中
    categories.value = [{ id: REC_TAG, name: '推荐' }, ...cats]
    activeCategory.value = REC_TAG
    console.log('[home] categories loaded:', cats.length, 'active:', activeCategory.value)
  } catch (e: any) {
    // 分类加载失败也保留推荐 tab
    categories.value = [{ id: REC_TAG, name: '推荐' }]
    activeCategory.value = REC_TAG
    console.error('[home] loadCategories error:', e)
  } finally { loadingCategories.value = false }
}

// 首次加载 / 切 tab：替换列表
async function loadFirstPage() {
  if (!currentAdapter.value || !activeCategory.value) { videoList.value = []; return }
  loadingList.value = true
  errorMsg.value = ''
  const myToken = ++fillToken
  try {
    const res = await getVideoList(currentTid.value, 1)
    if (myToken !== fillToken) return
    if (res) {
      videoList.value = res.list || []
      pageCount.value = res.pageCount || 1
      currentPage.value = res.page || 1
    }
  }
  catch (e: any) {
    if (myToken !== fillToken) return
    videoList.value = []
    errorMsg.value = `加载影片失败: ${e.message || '未知错误'}`
    console.error('[home] loadVideoList error:', e)
  }
  finally {
    if (myToken === fillToken) loadingList.value = false
  }

  await nextTick()
  fillViewportIfShort(myToken)
}

async function fillViewportIfShort(token: number) {
  if (token !== fillToken || filling.value) return
  filling.value = true
  try {
    for (let i = 0; i < MAX_FILL_PAGES; i++) {
      if (token !== fillToken) return
      if (currentPage.value >= pageCount.value) return

      await nextTick()
      const shell = scrollShellRef.value
      const grid = posterGridRef.value
      if (!shell || !grid) return
      if (grid.scrollHeight > shell.clientHeight) return

      const next = currentPage.value + 1
      try {
        const res = await getVideoList(currentTid.value, next)
        if (token !== fillToken) return
        if (!res?.list?.length) {
          pageCount.value = currentPage.value
          return
        }
        videoList.value = [...videoList.value, ...res.list]
        currentPage.value = res.page || next
        pageCount.value = res.pageCount || pageCount.value
      }
      catch (e) {
        console.warn('[home] fill viewport page', next, 'error:', e)
        return
      }
    }
  }
  finally {
    filling.value = false
  }
}

// 无限滚动加载下一页（naive-ui NInfiniteScroll 的 @load 需返回 Promise）
async function handleLoad() {
  if (!hasMore.value) return Promise.reject()
  if (loadingList.value || filling.value) return Promise.resolve()
  const myToken = fillToken
  try {
    const next = currentPage.value + 1
    const res = await getVideoList(currentTid.value, next)
    if (myToken !== fillToken) return Promise.resolve()
    if (res) {
      videoList.value = [...videoList.value, ...(res.list || [])]
      pageCount.value = res.pageCount || 1
      currentPage.value = res.page || next
    }
    return Promise.resolve()
  } catch (e) {
    console.error('[home] loadMore error:', e)
    return Promise.reject()
  }
}

watch(activeCategory, () => loadFirstPage())
// 换源：强制重载分类 + 刷新首页列表（activeCategory 可能仍是 REC_TAG，watch 不触发，需显式 loadFirstPage）
watch(currentAdapter, () => {
  loadCategories()
  loadFirstPage()
  nextTick(bindCategoryWheel)
})
onMounted(() => {
  loadCategories()
  loadFirstPage()
  nextTick(bindCategoryWheel)
  nextTick(() => {
    if (scrollShellRef.value && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => fillViewportIfShort(fillToken))
      resizeObserver.observe(scrollShellRef.value)
    }
  })
})

onActivated(() => {
  nextTick(() => fillViewportIfShort(fillToken))
})

// Desktop: translate vertical wheel to horizontal scroll while hovering the category tab bar
const categoryBarRef = ref<HTMLElement | null>(null)
let tabsScroller: HTMLElement | null = null

function onCategoryWheel(e: WheelEvent) {
  // Keep ctrl/meta + wheel (browser zoom) intact
  if (e.ctrlKey || e.metaKey) return
  const el = tabsScroller
  if (!el) return
  // While hovering the tab bar: block page vertical scroll, use the wheel for horizontal scrolling only
  e.preventDefault()
  const maxLeft = el.scrollWidth - el.clientWidth
  if (maxLeft <= 0) return
  const delta = e.deltaY || e.deltaX
  if (!delta) return
  const nextLeft = Math.min(Math.max(el.scrollLeft + delta, 0), maxLeft)
  if (nextLeft === el.scrollLeft) return
  el.scrollLeft = nextLeft
}

function bindCategoryWheel() {
  const bar = categoryBarRef.value
  if (!bar) return
  unbindCategoryWheel()
  tabsScroller = bar.querySelector<HTMLElement>('[role="tablist"]')
  if (tabsScroller) {
    bar.addEventListener('wheel', onCategoryWheel, { passive: false })
  }
}

function unbindCategoryWheel() {
  categoryBarRef.value?.removeEventListener('wheel', onCategoryWheel)
  tabsScroller = null
}

onBeforeUnmount(() => {
  unbindCategoryWheel()
  resizeObserver?.disconnect()
  resizeObserver = null
})

function goSources() {
  window.dispatchEvent(new CustomEvent('zplayer-nav', { detail: '/sources' }))
}
</script>

<template>
  <div class="home h-full flex flex-col overflow-hidden">
    <PageHeader kicker="影视中心" title="首页" description="聚合多源影片，按分类快速浏览">
      <template #side>
        <span class="source-badge">
          <span class="source-dot"></span>
          {{ siteStore.currentSite?.name || '未选择源' }}
        </span>
      </template>
    </PageHeader>

    <!-- 未配置源 -->
    <div v-if="!currentAdapter" class="empty-wrap">
      <n-empty description="暂无 CMS 源，请先添加">
        <template #extra>
          <button class="btn-primary" v-tv-focus @click="goSources">前往源管理</button>
        </template>
      </n-empty>
    </div>

    <template v-else>
      <!-- 分类 tabs -->
      <div ref="categoryBarRef" class="category-bar flex-shrink-0">
        <TvTabs :tabs="categoryTabs" v-model="activeCategory" />
      </div>

      <!-- 错误提示 -->
      <div v-if="errorMsg" class="error-banner flex-shrink-0">{{ errorMsg }}</div>

      <!-- 首屏骨架屏 -->
      <div v-if="loadingList" class="scroll-area">
        <div class="skeleton-grid">
          <div v-for="i in SKELETON_COUNT" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" style="padding-bottom: 150%;" class="skeleton-img" />
            <n-skeleton animated text :repeat="2" class="skeleton-text" />
          </div>
        </div>
      </div>

      <!-- 空结果 -->
      <n-empty v-else-if="!videoList.length" description="暂无内容" />

      <!-- 无限滚动海报网格（n-infinite-scroll 内部自带滚动容器） -->
      <div v-else ref="scrollShellRef" class="scroll-shell">
        <n-infinite-scroll
          class="scroll-area"
          :distance="300"
          @load="handleLoad"
        >
          <div ref="posterGridRef" class="poster-grid">
            <VideoCard v-for="film in videoList" :key="film.id" :film="film" />
          </div>

          <!-- 加载更多骨架屏 -->
          <template #loading>
            <div class="loading-more">
              <n-skeleton v-for="i in SKELETON_COUNT" :key="i" animated height="0" :sharp="false" style="padding-bottom: 150%; border-radius: 12px;" />
            </div>
          </template>
        </n-infinite-scroll>
      </div>
    </template>
  </div>
</template>

<style scoped>
.home {
  padding: 18px 24px 26px;
}

/* === 当前源 badge === */
.source-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  max-width: 260px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.source-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
  flex-shrink: 0;
}

.empty-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* === 分类 bar（sticky 钉在顶部，滚动时内容从下方穿过） === */
.category-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  margin-bottom: 10px;
  padding: 2px 0;
  background: var(--bg-base);
  flex-shrink: 0;
}

/* === 滚动区（n-infinite-scroll 内部自带 NxScrollbar，只需撑满剩余高度） === */
.scroll-shell {
  flex: 1;
  min-height: 0;
  display: flex;
}

.scroll-area {
  flex: 1;
  min-height: 0;
}

/* === 海报网格（auto-fill 自适应：列宽 ≥170px，窗口多宽铺几列，充分利用宽度） === */
.poster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}

/* === 骨架屏 === */
.skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}
.skeleton-card {
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
}
.skeleton-img {
  display: block;
  width: 100%;
  background: var(--skeleton-bg);
}
.skeleton-text {
  padding: 10px 12px 12px;
}
.skeleton-card :deep(.n-skeleton) {
  background: var(--skeleton-bg);
}
.loading-more {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
  margin-top: 12px;
  padding-bottom: 8px;
}
.loading-more :deep(.n-skeleton) {
  background: var(--skeleton-bg);
}

.error-banner {
  padding: 10px 16px;
  margin-bottom: 12px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.25);
  border-radius: var(--radius-sm);
  color: var(--danger);
  font-size: 12px;
}
</style>
