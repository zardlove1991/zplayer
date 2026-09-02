<script setup lang="ts">
/**
 * AudioHome —— 音频节目首页（懒人听书原站体验）。
 *
 * 重构（2026-08-27）：搜索 / 订阅已拆成独立页面（AudioSearch.vue / AudioSubscribed.vue），
 * 与视频模块（Search.vue + Home.vue）对齐。本页面只承载懒人听书原站体验：
 * - 3 个子 chips：精品 / 分类 / 榜单（默认精品）
 *   - 精品：/boutique/list → featuredBooks（一次性返 ~20 本）
 *   - 分类：/category 4 池合并去重 + subList 树（导航入口，不展示该分类下的书）
 *   - 榜单：/rankList?id=<rankId>&rangeType=<1|2|3>（一次性返 100 本）
 *
 * 滚动加载：
 * - 精品 / 榜单接口一次性返完所有数据，没有分页语义，不做无限滚动
 *
 * 路由：/audio 指向本组件
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NSpin, NTag } from 'naive-ui'
import { HeadsetOutline } from '@vicons/ionicons5'
import {
  useAudio,
  useAudioSubscriptionStore,
  type LrtsBook,
  type LrtsCategory,
  type LrtsHomeFeed,
} from '@zplayer/shared/audio'
import { resolveImageSrc } from '@/composables/useFetchImage'
import MusicTabs from '@zplayer/app-core/components/TabBar.vue'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

defineOptions({ name: 'AudioHome' })

const router = useRouter()
const audio = useAudio()
const subStore = useAudioSubscriptionStore()

// ─────────── 懒人听书子 tab ───────────
type LrtsTab = 'boutique' | 'category' | 'rank'
const activeLrtsTab = ref<LrtsTab>('boutique')

// 懒人听书 · 精品（/boutique/list）
const homeFeed = ref<LrtsHomeFeed | null>(null)
const homeLoading = ref(false)
const homeError = ref<string | null>(null)

// 懒人听书 · 分类（/category）
// 交互对齐视频模块 Home.vue 分类 bar：一级分类单行 sticky tabs（滚轮横滚），
// 选中一级后第二行 tabs 展示 subList 二级分类（"0" = 全部，直接作 getResourceList 的 entityId）。
const categories = ref<LrtsCategory[]>([])
const categoriesLoading = ref(false)
const categoriesError = ref<string | null>(null)
const activeCategoryKey = ref('')
const activeSubKey = ref('0')
const selectedCategoryId = ref<number | null>(null)
const categoryBarRef = ref<HTMLElement | null>(null)
const subCategoryBarRef = ref<HTMLElement | null>(null)
const categoryBooks = ref<LrtsBook[]>([])
const categoryLoading = ref(false)
const categoryLoadingMore = ref(false)
const categoryError = ref<string | null>(null)
const categoryHasMore = ref(false)
const categoryPageNum = ref(1)
let pendingCategoryScrollHandler: (() => void) | null = null

const categoryTabs = computed(() =>
  categories.value.map(c => ({ key: String(c.id), label: c.name })),
)
const currentCategory = computed(() =>
  categories.value.find(c => String(c.id) === activeCategoryKey.value),
)
const subTabs = computed(() => {
  const subs = currentCategory.value?.subList || []
  return [{ key: '0', label: '全部' }, ...subs.map(s => ({ key: String(s.id), label: s.name }))]
})
/** getResourceList 的实体 id：二级"全部"用一级 id，否则用二级 id（实测二级 id 直接可查）。 */
const categoryEntityId = computed(() => {
  const sub = Number(activeSubKey.value)
  if (activeSubKey.value !== '0' && Number.isFinite(sub) && sub > 0) return sub
  return selectedCategoryId.value
})

// 懒人听书 · 榜单（/rankList）
const RANK_DEFAULT_ID = 75
const RANK_RANGE_TYPES = [
  { value: 1, label: '周榜' },
  { value: 2, label: '月榜' },
  { value: 3, label: '总榜' },
]
const rankBooks = ref<LrtsBook[]>([])
const rankLoading = ref(false)
const rankError = ref<string | null>(null)
const rankRangeType = ref('1')

// ─────────── 计算属性 ───────────
const lrtsTabs = computed(() => [
  { key: 'boutique' as LrtsTab, label: '精品', count: homeFeed.value?.featuredBooks.length ?? 0 },
  { key: 'category' as LrtsTab, label: '分类', count: categories.value.length },
  { key: 'rank' as LrtsTab, label: '榜单', count: rankBooks.value.length },
])
const rangeTabs = computed(() =>
  RANK_RANGE_TYPES.map(t => ({ key: String(t.value), label: t.label })),
)

// ─────────── 数据加载 ───────────
async function loadHomeFeed() {
  homeLoading.value = true
  homeError.value = null
  try {
    const feed = await audio.loadHomeFeed()
    if (feed) homeFeed.value = feed
    else if (audio.lastError.value) homeError.value = audio.lastError.value
  }
  finally {
    homeLoading.value = false
  }
}
async function loadCategories() {
  categoriesLoading.value = true
  categoriesError.value = null
  try {
    const cats = await audio.loadCategories()
    categories.value = cats
    if (!cats.length && audio.lastError.value) categoriesError.value = audio.lastError.value
    // 默认选中第一个一级分类，进 tab 即有内容（无需先点分类）
    if (cats.length && !activeCategoryKey.value) activeCategoryKey.value = String(cats[0].id)
    await nextTick()
    bindCategoryWheel()
  }
  finally {
    categoriesLoading.value = false
  }
}

// ─────────── 分类书籍（getResourceList） ───────────
// 一级分类切换：重置二级为"全部"并重新加载
watch(activeCategoryKey, (key) => {
  const id = Number(key)
  if (!Number.isFinite(id) || id <= 0) return
  selectedCategoryId.value = id
  activeSubKey.value = '0'
  void loadFirstCategoryBooks()
  // 二级行随 subList 条件渲染（可能刚出现/消失），DOM 更新后重绑滚轮
  nextTick(bindCategoryWheel)
})

// 二级分类切换：同一级 id 下换实体 id 重新加载
watch(activeSubKey, () => {
  if (!selectedCategoryId.value) return
  void loadFirstCategoryBooks()
})

// Desktop：悬停分类 bar（一级/二级）时滚轮纵向转横向滚动（与视频模块 Home.vue 同款）
function onCategoryWheel(e: WheelEvent) {
  if (e.ctrlKey || e.metaKey) return
  const bar = e.currentTarget as HTMLElement | null
  const el = bar?.querySelector<HTMLElement>('[role="tablist"]')
  if (!el) return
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
  for (const bar of [categoryBarRef.value, subCategoryBarRef.value]) {
    if (!bar) continue
    bar.removeEventListener('wheel', onCategoryWheel)
    bar.addEventListener('wheel', onCategoryWheel, { passive: false })
  }
}
function unbindCategoryWheel() {
  categoryBarRef.value?.removeEventListener('wheel', onCategoryWheel)
  subCategoryBarRef.value?.removeEventListener('wheel', onCategoryWheel)
}
onBeforeUnmount(unbindCategoryWheel)

async function loadFirstCategoryBooks() {
  const entityId = categoryEntityId.value
  if (!entityId) return
  categoryLoading.value = true
  categoryError.value = null
  categoryBooks.value = []
  categoryPageNum.value = 1
  categoryHasMore.value = false
  try {
    const result = await audio.loadCategoryBooks(entityId, 1)
    categoryBooks.value = result.books
    categoryHasMore.value = result.hasMore
    categoryPageNum.value = 1
  }
  catch (e: any) {
    categoryError.value = e?.message || '加载失败'
  }
  finally {
    categoryLoading.value = false
  }
}

function reloadCategoryBooks() {
  return categoryPageNum.value <= 1 ? loadFirstCategoryBooks() : void loadMoreCategoryBooks()
}

async function loadMoreCategoryBooks() {
  const entityId = categoryEntityId.value
  if (!entityId || categoryLoadingMore.value || !categoryHasMore.value) return
  categoryLoadingMore.value = true
  try {
    const nextPage = categoryPageNum.value + 1
    const result = await audio.loadCategoryBooks(entityId, nextPage)
    categoryBooks.value = categoryBooks.value.concat(result.books)
    categoryHasMore.value = result.hasMore
    categoryPageNum.value = nextPage
  }
  catch {
    categoryHasMore.value = false
  }
  finally {
    categoryLoadingMore.value = false
  }
}

/** 滚动到底加载更多（无限滚动手动实现）。 */
function setupCategoryScrollHandler() {
  if (pendingCategoryScrollHandler) return
  const handler = () => {
    if (!selectedCategoryId.value || !categoryHasMore.value || categoryLoadingMore.value) return
    const scrollEl = document.querySelector('.audio-home') as HTMLElement | null
    if (!scrollEl) return
    const { scrollTop, clientHeight, scrollHeight } = scrollEl
    if (scrollTop + clientHeight >= scrollHeight - 200) {
      void loadMoreCategoryBooks()
    }
  }
  pendingCategoryScrollHandler = handler
  window.addEventListener('scroll', handler, { passive: true })
}
async function loadRank() {
  rankLoading.value = true
  rankError.value = null
  try {
    const books = await audio.loadRankList(RANK_DEFAULT_ID, Number(rankRangeType.value))
    rankBooks.value = books
    if (!books.length && audio.lastError.value) rankError.value = audio.lastError.value
  }
  finally {
    rankLoading.value = false
  }
}

// ─────────── 事件处理 ───────────
function openLrtsBook(book: LrtsBook) {
  const showId = audio.lrtsId(book.id)
  void audio.subscribeShow(showId).then((show) => {
    if (show) router.push({ name: 'AudioShow', query: { id: show.id } })
    else if (audio.lastError.value) showToast({ title: audio.lastError.value, icon: 'error' })
  })
}
function isLrtsSubscribed(bookId: number): boolean {
  return subStore.isSubscribed(audio.lrtsId(bookId))
}

// ─────────── 生命周期 + 子 tab 联动 ───────────
onMounted(() => {
  void loadHomeFeed()
  setupCategoryScrollHandler()
})

watch(activeLrtsTab, (tab) => {
  if (tab === 'boutique' && !homeFeed.value && !homeLoading.value) void loadHomeFeed()
  else if (tab === 'category' && !categories.value.length && !categoriesLoading.value) void loadCategories()
  else if (tab === 'rank' && !rankBooks.value.length && !rankLoading.value) void loadRank()
})
watch(rankRangeType, () => {
  if (activeLrtsTab.value === 'rank') void loadRank()
})
</script>

<template>
  <div class="audio-home main-content">
    <PageHeader kicker="听" title="懒人听书" description="精品 · 分类 · 榜单">
      <template #side>
        <n-button size="small" @click="router.push('/audio/subscribed')">已订阅</n-button>
      </template>
    </PageHeader>

    <!-- 子 chips：精品 / 分类 / 榜单 -->
    <MusicTabs :tabs="lrtsTabs" v-model="activeLrtsTab" class="sub-tabs" />

    <!-- 精品 -->
    <section v-show="activeLrtsTab === 'boutique'" class="lrts-pane">
      <div v-if="homeLoading && !homeFeed" class="lrts-loading">
        <n-spin size="small" />
        <span>加载推荐中...</span>
      </div>
      <div v-else-if="homeError" class="lrts-error">
        {{ homeError }}<n-button text type="primary" size="tiny" @click="loadHomeFeed">重试</n-button>
      </div>
      <template v-else-if="homeFeed">
        <div v-if="homeFeed.featuredBooks.length" class="grid">
          <div v-for="book in homeFeed.featuredBooks" :key="book.id" class="card-wrap">
            <div class="lrts-card" @click="openLrtsBook(book)" role="button" tabindex="0">
              <div class="lrts-cover">
                <img v-if="book.cover" :src="resolveImageSrc(book.cover)" :alt="book.name" loading="lazy" />
                <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
              </div>
              <div class="lrts-title">{{ book.name }}</div>
              <div class="lrts-meta">
                {{ book.author }}
                <span v-if="book.recReason"> · {{ book.recReason }}</span>
              </div>
            </div>
            <n-tag v-if="isLrtsSubscribed(book.id)" size="small" type="success" class="sub-badge">已订阅</n-tag>
          </div>
        </div>
        <n-empty v-else description="暂无推荐" class="lrts-empty" />
      </template>
    </section>

    <!-- 分类 -->
    <section v-show="activeLrtsTab === 'category'" class="lrts-pane">
      <div v-if="categoriesLoading && !categories.length" class="lrts-loading">
        <n-spin size="small" />
        <span>加载分类中...</span>
      </div>
      <div v-else-if="categoriesError" class="lrts-error">
        {{ categoriesError }}<n-button text type="primary" size="tiny" @click="loadCategories">重试</n-button>
      </div>
      <template v-else-if="categories.length">
        <!-- 一级分类：单行 sticky tabs（对齐视频模块分类 bar，悬停滚轮横滚） -->
        <div ref="categoryBarRef" class="category-bar">
          <MusicTabs :tabs="categoryTabs" v-model="activeCategoryKey" />
        </div>

        <!-- 二级分类：选中一级的 subList（无 subList 的分类不显示该行） -->
        <div v-if="subTabs.length > 1" ref="subCategoryBarRef" class="sub-category-bar">
          <MusicTabs :tabs="subTabs" v-model="activeSubKey" class="sub-tabs-row" />
        </div>

        <!-- 选中分类下的书籍列表 -->
        <div class="category-books">
          <div v-if="categoryLoading" class="lrts-loading">
            <n-spin size="small" />
            <span>加载书籍中...</span>
          </div>
          <div v-else-if="categoryError" class="lrts-error">
            {{ categoryError }}<n-button text type="primary" size="tiny" @click="reloadCategoryBooks">重试</n-button>
          </div>
          <template v-else>
            <div v-if="categoryBooks.length" class="grid">
              <div v-for="book in categoryBooks" :key="book.id" class="card-wrap">
                <div class="lrts-card" @click="openLrtsBook(book)" role="button" tabindex="0">
                  <div class="lrts-cover">
                    <img v-if="book.cover" :src="resolveImageSrc(book.cover)" :alt="book.name" loading="lazy" />
                    <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
                  </div>
                  <div class="lrts-title">{{ book.name }}</div>
                  <div class="lrts-meta">{{ book.author }}</div>
                </div>
                <n-tag v-if="isLrtsSubscribed(book.id)" size="small" type="success" class="sub-badge">已订阅</n-tag>
              </div>
            </div>
            <div v-if="categoryLoadingMore" class="loading-more">
              <n-spin size="small" />
              <span>加载更多...</span>
            </div>
            <p v-else-if="!categoryHasMore && categoryBooks.length" class="no-more">已加载全部 {{ categoryBooks.length }} 本</p>
            <p v-else-if="!categoryBooks.length" class="footnote">该分类暂无书籍。</p>
          </template>
        </div>
      </template>
      <n-empty v-else description="暂无分类" class="lrts-empty" />
    </section>

    <!-- 榜单 -->
    <section v-show="activeLrtsTab === 'rank'" class="lrts-pane">
      <div class="toolbar">
        <MusicTabs :tabs="rangeTabs" v-model="rankRangeType" class="range-tabs" />
        <span class="hint">数据来源：懒人听书排行榜</span>
      </div>
      <div v-if="rankLoading && !rankBooks.length" class="lrts-loading">
        <n-spin size="small" />
        <span>加载榜单中...</span>
      </div>
      <div v-else-if="rankError" class="lrts-error">
        {{ rankError }}<n-button text type="primary" size="tiny" @click="loadRank">重试</n-button>
      </div>
      <template v-else-if="rankBooks.length">
        <div class="grid">
          <div v-for="(book, idx) in rankBooks" :key="book.id" class="card-wrap">
            <div class="lrts-card rank-card" @click="openLrtsBook(book)" role="button" tabindex="0">
              <span class="rank-num">{{ idx + 1 }}</span>
              <div class="lrts-cover">
                <img v-if="book.cover" :src="resolveImageSrc(book.cover)" :alt="book.name" loading="lazy" />
                <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
              </div>
              <div class="lrts-title">{{ book.name }}</div>
              <div class="lrts-meta">{{ book.author }}</div>
            </div>
            <n-tag v-if="isLrtsSubscribed(book.id)" size="small" type="success" class="sub-badge">已订阅</n-tag>
          </div>
        </div>
      </template>
      <n-empty v-else description="暂无榜单数据" class="lrts-empty" />
    </section>
  </div>
</template>

<style scoped>
.audio-home { padding: 18px 24px 32px; max-width: 1200px; margin: 0 auto; }

/* ─── 子 chips ─── */
.sub-tabs { margin-bottom: 14px; }

/* ─── 通用 loading / error ─── */
.lrts-loading, .lrts-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px;
  color: var(--text-muted);
  font-size: 13px;
}
.lrts-empty { padding: 36px 0; }

/* ─── toolbar / chip 排版 ─── */
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  gap: 8px;
}
.range-tabs { background: transparent; border: none; padding: 0; }
.hint { font-size: 12px; color: var(--text-secondary); }

/* ─── 分类 tab ─── */
/* 一级分类 bar：sticky 钉住 + 滚轮横滚（对齐视频模块 Home.vue） */
.category-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  margin-bottom: 10px;
  padding: 2px 0;
  background: var(--bg-base);
}
.sub-category-bar { margin-bottom: 6px; }
.sub-tabs-row {
  background: transparent;
  border: none;
  padding: 0 3px;
}
.category-books { min-height: 200px; }
.loading-more { display: flex; align-items: center; gap: 8px; padding: 16px; color: var(--text-muted); font-size: 13px; }
.no-more { text-align: center; padding: 16px; font-size: 12px; color: var(--text-muted); }
.footnote { margin-top: 14px; font-size: 11px; color: var(--text-muted); line-height: 1.6; }

/* ─── grid ─── */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 14px;
  margin-bottom: 24px;
}

.lrts-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: border-color 0.12s, transform 0.12s;
  outline: none;
}
.lrts-card:hover { border-color: var(--accent); }
.lrts-card:focus-visible { border-color: var(--accent); }
.rank-card { position: relative; padding-left: 30px; }
.rank-num {
  position: absolute;
  left: 4px; top: 8px;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 700;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  min-width: 22px;
  text-align: center;
}
.lrts-cover {
  aspect-ratio: 1 / 1;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-elevated);
  display: flex; align-items: center; justify-content: center;
}
.lrts-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cover-fallback { color: var(--text-muted); }
.lrts-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lrts-meta {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-wrap { position: relative; }

.sub-badge {
  position: absolute;
  top: 8px; left: 8px;
  z-index: 2;
}
</style>
