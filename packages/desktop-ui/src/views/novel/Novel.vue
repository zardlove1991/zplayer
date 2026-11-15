<script setup lang="ts">
import { ref, computed, watch, onMounted, onActivated, onBeforeUnmount, onDeactivated, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NRadioGroup, NRadioButton, NPopover, NButton, NIcon, NInfiniteScroll } from 'naive-ui'
import { ShareSocialOutline } from '@vicons/ionicons5'
import {
  RANK_TABS, fetchRankingEntries, resolveRankingProgressive, type RankBook,
  useNovelSourceHealthStore, useNovelSourceHealth,
  novelDotClassFor, novelFormatRelativeTime, summarizeNovelHealth,
  getAllNovelAdapters, setBookHandoff, probeBookSources,
  loadCategoryBooks, getNovelCategories, type CategoryBook,
  useNovelSourceStore,
  normalizeNovelStatus,
} from '@zplayer/shared/novel'
import type { Gender, RankKey } from '@zplayer/shared/novel'
import TabBar from '@zplayer/app-core/components/TabBar.vue'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { useNovelSearchTrigger } from '@/composables/useNovelSearchTrigger'
import NovelSearchField from '@/components/novel/NovelSearchField.vue'
import NovelCard from '../../components/novel/NovelCard.vue'
import { useInfiniteScrollGrid } from '../../composables/useInfiniteScrollGrid'
import { openNovelBookShare } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'

const router = useRouter()
const novelSourceStore = useNovelSourceStore()

// ── 搜索上收顶栏（pageNav.search 缝）：本页带词跳搜索页（NovelSearch 路由 watcher 接力 doSearch）──
const { keyword, registerSearcher } = useNovelSearchTrigger()

/** 库页的搜索编排 = 带词跳搜索页（NovelSearch 的路由 watcher 接力 doSearch） */
function goSearch(kw?: string) {
  const q = (kw ?? keyword.value).trim()
  if (!q) return
  keyword.value = q
  router.push({ path: '/novel/search', query: { q } })
}

// ── 顶栏面包屑 + 搜索：KeepAlive 页 mounted/activated 双写（last-activated searcher wins）──
function syncPageNav() {
  setPageNav({ title: '小说', search: NovelSearchField })
}
onMounted(syncPageNav)
onActivated(() => {
  syncPageNav()
  // KeepAlive 回切后 setup 期注册已过期，重挂本页编排
  registerSearcher(goSearch)
})
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => {
  registerSearcher(null)
  clearPageNav()
})
registerSearcher(goSearch)

// ── 卡片悬浮分享（榜单/分类）：resolved（已关联）才有 site/bookId，未解析卡不给按钮 ──
// 章节目录与正文在点播时由 openNovelBookShare / resolver 按需拉取，卡片只交 site+bookId。
const canShare = getDesktopPlatform().capabilities.legacyServices
const sharingBookKey = ref('')

function shareNovelCard(key: string, b: { resolved: { site: string, bookId: string } | null, title?: string, coverUrl?: string }) {
  const r = b.resolved
  if (!r || sharingBookKey.value) return
  sharingBookKey.value = key
  void openNovelBookShare({ site: r.site, bookId: r.bookId, title: b.title, coverUrl: b.coverUrl })
    .finally(() => { sharingBookKey.value = '' })
}

const gender = ref<Gender>('male')
const activeRank = ref<RankKey>('hot')
const loading = ref(false)
const books = ref<RankBook[]>([])
const loadError = ref('')

const rankTabs = RANK_TABS

async function load() {
  loading.value = true
  books.value = []
  try {
    console.log('[Novel] loadRanking 开始:', gender.value, activeRank.value)
    const raw = await fetchRankingEntries(gender.value, activeRank.value, { topN: 30, rankAdapterKey: novelSourceStore.currentSourceKey || undefined })
    console.log('[Novel] loadRanking 结果:', raw.length, '条')
    books.value = raw
    resolveRankingProgressive(raw, { resolveConcurrency: 6 }).catch(() => {})
  }
  catch (e) {
    console.error('[Novel] 榜单加载失败:', e)
    loadError.value = (e as Error)?.message || '榜单加载失败'
  }
  finally {
    loading.value = false
  }
}

function openBook(book: RankBook) {
  const r = book.resolved
  if (r) {
    // 榜单解析已算出全源候选：整本书对象交接给详情页，换源列表零延迟上屏（与搜索页同语义）
    setBookHandoff(book)
    router.push({ path: '/novel/detail', query: { site: r.site, bookId: r.bookId, title: book.title || '', author: book.author || '' } })
  }
}

/** 卡片悬停预热跨源候选：详情页进页时 memo 命中即秒出全量换源列表（失败静默） */
function prefetchSources(title?: string, author?: string) {
  if (title) void probeBookSources(title, author || '').catch(() => {})
}

// ─── 分类模式 ──────────────────────────────────────────────
const mode = ref<'rank' | 'category'>('rank')
/** 动态分类：优先取具备 category 能力 adapter 的分类；空壳无源时为 [] */
const NOVEL_CATEGORIES = computed(() => getNovelCategories(novelSourceStore.currentSourceKey || undefined))
const activeCategory = ref(NOVEL_CATEGORIES.value[0]?.id ?? '')

// 分类模式无限滚动（与首页 / ComicRanking 一致：viewport-fill + token 守卫 + ResizeObserver + onActivated）
const {
  items: catBooks,
  loading: catLoading,
  hasMore: catHasMore,
  scrollAreaRef,
  gridRef: bookGridRef,
  reload: reloadCategory,
  handleLoad: handleCategoryLoad,
} = useInfiniteScrollGrid<CategoryBook>({
  fetchPage: async (page: number) => {
    if (!NOVEL_CATEGORIES.value.length) {
      loadError.value = '没有支持分类浏览的书源，请先在「设置 → 聚合插件」导入'
      return { list: [], hasMore: false }
    }
    if (!activeCategory.value) activeCategory.value = NOVEL_CATEGORIES.value[0].id
    loadError.value = ''
    const { books, totalPages } = await loadCategoryBooks(
      activeCategory.value,
      page,
      { topN: 20, categoryAdapterKey: novelSourceStore.currentSourceKey || undefined },
    )
    return { list: books, hasMore: page < totalPages }
  },
})

// 导入聚合插件后分类列表变化时自动选中第一个分类
watch(NOVEL_CATEGORIES, (list) => {
  if (!activeCategory.value && list.length) {
    activeCategory.value = list[0].id
  }
})

// 源管理手动切换书源后：分类列表随新源变化，重置到新源第一个分类；分类模式下列表已加载则自动刷新
watch(() => novelSourceStore.currentSourceKey, async () => {
  activeCategory.value = NOVEL_CATEGORIES.value[0]?.id ?? ''
  if (mode.value === 'category' && catBooks.value.length) {
    await reloadCategory()
  }
})

function selectCategory(catId: string) {
  if (catId === activeCategory.value && mode.value === 'category') return
  activeCategory.value = catId
  mode.value = 'category'
  void reloadCategory()
}

function switchMode(m: 'rank' | 'category') {
  mode.value = m
  if (m === 'category' && !catBooks.value.length) void reloadCategory()
}

// ─── tab 条（与首页分类条同款 TabBar：单行横向滚动 + 悬停滚轮横滚） ───
const rankTabItems = computed(() => rankTabs.map(t => ({ key: t.key, label: t.name })))
const categoryTabItems = computed(() => NOVEL_CATEGORIES.value.map(c => ({ key: c.id, label: c.name })))

function onRankTabSelect(key: string) {
  activeRank.value = key as RankKey
  load()
}

const categoryBarRef = ref<HTMLElement | null>(null)
let tabsScroller: HTMLElement | null = null

function onCategoryWheel(e: WheelEvent) {
  // Ctrl/⌘ + 滚轮是浏览器缩放，放行
  if (e.ctrlKey || e.metaKey) return
  const el = tabsScroller
  if (!el) return
  // 悬停在 tab 条上时阻断纵向滚动，滚轮只做横向滚动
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
  if (!tabsScroller) return
  bar.addEventListener('wheel', onCategoryWheel, { passive: false })
}

function unbindCategoryWheel() {
  categoryBarRef.value?.removeEventListener('wheel', onCategoryWheel)
  tabsScroller = null
}

// TabBar 实例随模式切换 / 分类列表变化重建，重建后重新绑定滚轮
watch([mode, NOVEL_CATEGORIES], () => nextTick(bindCategoryWheel))
onMounted(() => nextTick(bindCategoryWheel))
onBeforeUnmount(unbindCategoryWheel)

function openCategoryBook(book: CategoryBook) {
  const r = book.resolved
  if (r) {
    // 分类解析已算出全源候选：整本书对象交接给详情页（与榜单/搜索同语义）
    setBookHandoff(book)
    router.push({ path: '/novel/detail', query: { site: r.site, bookId: r.bookId, title: book.title || '', author: book.author || '' } })
  }
}

/** 连载状态角标配色：连载中=绿色，已完结/未知=弱化灰 */
function statusPillClass(status?: string): string {
  return normalizeNovelStatus(status) === 'ongoing' ? 'book-status--ongoing' : 'book-status--finished'
}

onMounted(load)

// 书源健康检测
const healthStore = useNovelSourceHealthStore()
const { checkOne } = useNovelSourceHealth()
// KeepAlive 下 setup 只跑一次，裸快照不会刷新：改 computed 并显式依赖 customRules，
// 拉取插件导入/删除规则书源后无需重启即刷新（getAllNovelAdapters 内部会先同步注册表）
const allAdapters = computed(() => {
  void novelSourceStore.customRules
  return getAllNovelAdapters()
})

function onHealthDotClick(siteId: string) {
  checkOne(siteId)
}
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">小说</h1>
      <div class="page-actions">
        <n-radio-group v-model:value="mode" size="small" @update:value="switchMode">
          <n-radio-button value="rank">榜单</n-radio-button>
          <n-radio-button value="category">分类</n-radio-button>
        </n-radio-group>
        <n-radio-group v-if="mode === 'rank'" v-model:value="gender" size="small" @update:value="load">
          <n-radio-button value="male">男频</n-radio-button>
          <n-radio-button value="female">女频</n-radio-button>
        </n-radio-group>
      </div>
    </header>

    <!-- 榜单/分类 tabs（与首页分类条同款：单行横向滚动 + 悬停滚轮横滚） -->
    <div ref="categoryBarRef" class="category-bar">
      <TabBar
        v-if="mode === 'rank'"
        :tabs="rankTabItems"
        :model-value="activeRank"
        @update:model-value="onRankTabSelect"
      />
      <TabBar
        v-else-if="NOVEL_CATEGORIES.length"
        :tabs="categoryTabItems"
        :model-value="activeCategory"
        @update:model-value="selectCategory"
      />
    </div>

    <!-- 书源健康状态 -->
    <div class="source-health-bar">
        <n-popover
          v-for="adapter in allAdapters"
          :key="adapter.key"
          trigger="hover"
          placement="bottom"
        >
          <template #trigger>
            <div class="source-health-pill" @click="onHealthDotClick(adapter.key)">
              <span class="health-dot" :class="novelDotClassFor(adapter.key, healthStore.results)" />
              <span class="source-health-name">{{ adapter.name }}</span>
            </div>
          </template>
          <div class="health-tooltip">
            <template v-if="healthStore.results[adapter.key]">
              <div class="tt-status">{{ summarizeNovelHealth(healthStore.results[adapter.key]) }}</div>
              <div class="tt-time">检测于 {{ novelFormatRelativeTime(healthStore.results[adapter.key].checkedAt) }}</div>
            </template>
            <div v-else class="tt-unknown">未检测</div>
            <n-button
              size="tiny"
              :loading="healthStore.isCheckingId(adapter.key)"
              @click="checkOne(adapter.key)"
            >重新检测</n-button>
          </div>
        </n-popover>
    </div>

    <!-- 榜单模式 -->
    <template v-if="mode === 'rank'">
      <div v-if="loading" class="scroll-area">
        <div class="book-grid">
          <div v-for="i in 12" :key="'rsk' + i" class="book-item">
            <div class="nv-card-skel">
              <div class="nv-skel nv-card-skel__cover" />
              <div class="nv-skel nv-skel-text nv-card-skel__line" />
              <div class="nv-skel nv-skel-text nv-card-skel__line nv-card-skel__line--short" />
            </div>
          </div>
        </div>
      </div>
      <template v-else>
        <n-empty v-if="!books.length" :description="loadError || '暂无榜单数据'" class="empty" />
        <div v-else class="scroll-area">
          <div class="book-grid">
            <div v-for="(b, i) in books" :key="i" class="book-item" @click="openBook(b)" @mouseenter="prefetchSources(b.title, b.author)">
              <span class="book-rank">{{ b.rankIndex }}</span>
              <NovelCard
                :cover-url="b.coverUrl"
                :title="b.title"
                :author="b.author"
                :latest-chapter="b.resolved?.latestChapter"
              />
              <span v-if="b.status" class="book-status" :class="statusPillClass(b.status)">{{ b.status }}</span>
              <span class="book-status book-status--resolve">{{ b.resolved ? '已关联' : '解析中…' }}</span>
              <button
                v-if="canShare && b.resolved"
                class="book-share"
                title="分享小说，手机扫码选章阅读"
                :disabled="sharingBookKey === `rank:${i}`"
                @click.stop="shareNovelCard(`rank:${i}`, b)"
              >
                <n-icon size="14"><ShareSocialOutline /></n-icon>
              </button>
            </div>
          </div>
        </div>
      </template>
    </template>

    <!-- 分类模式 -->
    <template v-else>
      <div v-if="catLoading && !catBooks.length" class="scroll-area">
        <div class="book-grid">
          <div v-for="i in 12" :key="'csk' + i" class="book-item">
            <div class="nv-card-skel">
              <div class="nv-skel nv-card-skel__cover" />
              <div class="nv-skel nv-skel-text nv-card-skel__line" />
              <div class="nv-skel nv-skel-text nv-card-skel__line nv-card-skel__line--short" />
            </div>
          </div>
        </div>
      </div>
      <template v-else>
        <div v-if="!catBooks.length" class="empty">
          <n-empty :description="loadError || (NOVEL_CATEGORIES.length ? '该分类暂无书籍' : '暂无可用分类')">
            <template #extra>
              <span v-if="!NOVEL_CATEGORIES.length" class="empty-hint">没有支持分类浏览的书源时，请先在「设置 → 聚合插件」导入书源</span>
            </template>
          </n-empty>
        </div>
        <!-- 无限滚动加载更多（与首页 / ComicRanking 一致：viewport-fill + ResizeObserver + onActivated） -->
        <n-infinite-scroll
          v-else
          ref="scrollAreaRef"
          class="nv-scroll-area"
          :distance="300"
          @load="handleCategoryLoad"
        >
          <div ref="bookGridRef" class="book-grid">
            <div v-for="(b, i) in catBooks" :key="'cat' + i" class="book-item" @click="openCategoryBook(b)" @mouseenter="prefetchSources(b.title, b.author)">
              <NovelCard
                :cover-url="b.coverUrl"
                :title="b.title"
                :author="b.author"
                :latest-chapter="b.latestChapter"
              />
              <span v-if="b.status" class="book-status" :class="statusPillClass(b.status)">{{ b.status }}</span>
              <button
                v-if="canShare && b.resolved"
                class="book-share"
                title="分享小说，手机扫码选章阅读"
                :disabled="sharingBookKey === `cat:${i}`"
                @click.stop="shareNovelCard(`cat:${i}`, b)"
              >
                <n-icon size="14"><ShareSocialOutline /></n-icon>
              </button>
            </div>
          </div>
          <!-- 加载更多骨架 -->
          <template #loading>
            <div class="loading-more">
              <div v-for="i in 12" :key="'clm' + i" class="book-item">
                <div class="nv-card-skel">
                  <div class="nv-skel nv-card-skel__cover" />
                  <div class="nv-skel nv-skel-text nv-card-skel__line" />
                  <div class="nv-skel nv-skel-text nv-card-skel__line nv-card-skel__line--short" />
                </div>
              </div>
            </div>
          </template>
        </n-infinite-scroll>
      </template>
    </template>
  </div>
</template>

<style scoped>
.page { height: 100%; display: flex; flex-direction: column; overflow: hidden; padding: 18px 24px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; flex-shrink: 0; }
.page-title { font-family: var(--font-display); font-size: 20px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); }
.category-bar { margin-bottom: 12px; flex-shrink: 0; }
.book-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 12px; }
.book-item { position: relative; }
/* 悬浮分享入口（榜单/分类卡片，desktop 专属 canShare 才渲染）：resolved（已关联）才有
   site/bookId 所以按钮随 b.resolved 条件出现；与榜单角标（左上）对角落右上 */
.book-share {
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
.book-item:hover .book-share,
.book-item:focus-within .book-share {
  opacity: 1;
  transform: scale(1);
}
.book-share:hover:not(:disabled) { background: var(--accent); }
.book-share:disabled { opacity: 0.6; cursor: default; }
.book-rank {
  position: absolute; top: -6px; left: -6px; z-index: 1;
  width: 24px; height: 24px; border-radius: 8px;
  background: var(--accent); color: #fff; font-size: 12px; font-weight: 700;
  display: flex; align-items: center; justify-content: center;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 25%, transparent),
    0 2px 6px color-mix(in oklab, var(--accent) 22%, transparent);
}
.book-status {
  position: absolute; bottom: 6px; right: 6px; z-index: 1;
  font-size: 11px; padding: 2px 8px; border-radius: 999px;
  background: rgba(0,0,0,0.55); color: #fff;
}
/* 榜单行的解析状态角标挪到左下，右下留给书籍连载状态 */
.book-status--resolve { right: auto; left: 6px; }
.book-status--ongoing { color: #6ee7a0; }
.book-status--finished { color: rgba(255,255,255,0.72); }
.empty { padding: 80px 0; }
.empty-hint { font-size: 12px; color: var(--text-muted); }
.page-actions { display: flex; align-items: center; gap: 12px; }
.scroll-area { flex: 1; min-height: 0; overflow-y: auto; }
.nv-scroll-area { flex: 1; min-height: 0; }
.loading-more { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 12px; padding: 12px 0 8px; }
</style>

<style scoped>
.source-health-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; flex-shrink: 0; }
.source-health-pill {
  display: flex; align-items: center; gap: 6px;
  padding: 4px 12px; border-radius: 999px;
  background: var(--bg-elevated); border: 1px solid var(--border);
  cursor: pointer; transition: all 0.15s;
}
.source-health-pill:hover { border-color: var(--border-hover); }
.health-dot { width: 8px; height: 8px; border-radius: 50%; background: #ccc; flex-shrink: 0; }
.source-health-name { font-size: 12px; color: var(--text-secondary); }
.health-tooltip { display: flex; flex-direction: column; gap: 6px; max-width: 220px; }
.tt-status { font-size: 13px; color: var(--text-primary); }
.tt-time { font-size: 12px; color: var(--text-muted); }
.tt-unknown { font-size: 13px; color: var(--text-muted); }

/* 色点状态 */
:deep(.dot-healthy) { background: var(--health-ok) !important; }
:deep(.dot-degraded) { background: var(--health-warn) !important; }
:deep(.dot-unhealthy) { background: var(--health-bad) !important; }
:deep(.dot-unknown) { background: #ccc !important; }

/* Skeleton card */
.nv-card-skel {
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  padding-bottom: 8px;
}
.nv-card-skel__cover { aspect-ratio: 3 / 4; border-radius: 0; }
.nv-card-skel__line { margin: 6px 10px 0; }
.nv-card-skel__line--short { width: 50%; }
</style>
