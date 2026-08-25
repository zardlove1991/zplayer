<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NRadioGroup, NRadioButton, NPopover, NButton, NInfiniteScroll } from 'naive-ui'
import {
  RANK_TABS, fetchRankingEntries, resolveRankingProgressive, type RankBook,
  useNovelSourceHealthStore, useNovelSourceHealth,
  novelDotClassFor, novelFormatRelativeTime, summarizeNovelHealth,
  getAllNovelAdapters,
  loadCategoryBooks, getNovelCategories, type CategoryBook,
  useNovelSourceStore,
} from '@zplayer/shared/novel'
import type { Gender, RankKey } from '@zplayer/shared/novel'
import NovelCard from '../../components/novel/NovelCard.vue'

const router = useRouter()
const novelSourceStore = useNovelSourceStore()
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
    router.push({ path: '/novel/detail', query: { site: r.site, bookId: r.bookId, title: book.title || '', author: book.author || '' } })
  }
}

// ─── 分类模式 ──────────────────────────────────────────────
const mode = ref<'rank' | 'category'>('rank')
/** 动态分类：优先取具备 category 能力 adapter 的分类；空壳无源时为 [] */
const NOVEL_CATEGORIES = computed(() => getNovelCategories(novelSourceStore.currentSourceKey || undefined))
const activeCategory = ref(NOVEL_CATEGORIES.value[0]?.id ?? '')

// 导入聚合插件后分类列表变化时自动选中第一个分类
watch(NOVEL_CATEGORIES, (list) => {
  if (!activeCategory.value && list.length) {
    activeCategory.value = list[0].id
  }
})
// 源管理手动切换书源后：分类列表随新源变化，重置到新源第一个分类；分类模式下列表已加载则自动刷新
watch(() => novelSourceStore.currentSourceKey, () => {
  activeCategory.value = NOVEL_CATEGORIES.value[0]?.id ?? ''
  if (mode.value === 'category' && catBooks.value.length) {
    catPage.value = 1
    catAllLoaded.value = false
    loadCategory()
  }
})
const catPage = ref(1)
const catTotalPages = ref(1)
const catBooks = ref<CategoryBook[]>([])
const catLoading = ref(false)
const catAllLoaded = ref(false)

async function loadCategory(append = false): Promise<boolean> {
  catLoading.value = true
  if (!append) catBooks.value = []
  loadError.value = ''
  try {
    if (!NOVEL_CATEGORIES.value.length) {
      loadError.value = '没有支持分类浏览的书源，请先在「设置 → 聚合插件」导入'
      return false
    }
    if (!activeCategory.value) activeCategory.value = NOVEL_CATEGORIES.value[0].id
    const { books, totalPages } = await loadCategoryBooks(activeCategory.value, catPage.value, { topN: 20, categoryAdapterKey: novelSourceStore.currentSourceKey || undefined })
    catTotalPages.value = totalPages
    if (append) {
      catBooks.value.push(...books)
    } else {
      catBooks.value = books
    }
    catAllLoaded.value = catPage.value >= totalPages
    return true
  }
  catch (e) {
    console.error('[Novel] 分类加载失败:', e)
    loadError.value = (e as Error)?.message || '分类加载失败'
    return false
  }
  finally {
    catLoading.value = false
  }
}

function selectCategory(catId: string) {
  if (catId === activeCategory.value && mode.value === 'category') return
  activeCategory.value = catId
  mode.value = 'category'
  catPage.value = 1
  catAllLoaded.value = false
  loadCategory()
}

function switchMode(m: 'rank' | 'category') {
  mode.value = m
  if (m === 'category' && !catBooks.value.length) loadCategory()
}

// 无限滚动加载下一页（与视频首页一致）：n-infinite-scroll 的 @load 需返回 Promise
// resolve = 加载完成可继续；reject = 无更多或失败
async function handleCategoryLoad() {
  if (catAllLoaded.value) return Promise.reject()
  if (catLoading.value) return Promise.resolve()
  const next = catPage.value + 1
  catPage.value = next
  const ok = await loadCategory(true)
  // 失败回退页码，滚动再次触发时可重试同一页
  if (!ok) {
    catPage.value = next - 1
    return Promise.reject()
  }
  return Promise.resolve()
}

function openCategoryBook(book: CategoryBook) {
  const r = book.resolved
  if (r) {
    router.push({ path: '/novel/detail', query: { site: r.site, bookId: r.bookId, title: book.title || '', author: book.author || '' } })
  }
}

onMounted(load)

// 书源健康检测
const healthStore = useNovelSourceHealthStore()
const { checkOne } = useNovelSourceHealth()
const allAdapters = getAllNovelAdapters()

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

    <!-- 榜单模式 tabs -->
    <div v-if="mode === 'rank'" class="rank-tabs">
      <button
        v-for="t in rankTabs"
        :key="t.key"
        class="rank-tab"
        :class="{ 'rank-tab--active': t.key === activeRank }"
        @click="activeRank = t.key; load()"
      >
        {{ t.name }}
      </button>
    </div>

    <!-- 分类模式 tabs -->
    <div v-else class="rank-tabs">
      <button
        v-for="c in NOVEL_CATEGORIES"
        :key="c.id"
        class="rank-tab"
        :class="{ 'rank-tab--active': c.id === activeCategory }"
        @click="selectCategory(c.id)"
      >
        {{ c.name }}
      </button>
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
              :loading="healthStore.isSiteChecking(adapter.key)"
              @click="checkOne(adapter.key)"
            >重新检测</n-button>
          </div>
        </n-popover>
   </div>

    <!-- 榜单模式 -->
    <template v-if="mode === 'rank'">
      <div v-if="loading" class="scroll-area">
        <div class="book-grid">
          <div v-for="i in 12" :key="'sk' + i" class="book-item">
            <span class="book-rank">{{ i }}</span>
            <div class="nv-card-skel">
              <div class="nv-skel nv-card-skel__cover" />
              <div class="nv-skel nv-skel-text nv-card-skel__line" />
              <div class="nv-skel nv-skel-text nv-card-skel__line nv-card-skel__line--short" />
              <div class="nv-skel nv-skel-text nv-card-skel__line nv-card-skel__line--short" />
            </div>
            <span class="book-status">&nbsp;</span>
          </div>
        </div>
      </div>
      <template v-else>
        <div class="scroll-area">
          <div v-if="!books.length" class="empty">
            <n-empty :description="loadError || '暂无榜单数据'">
              <template #extra>
                <span class="empty-hint">没有可用的排行榜书源时，请先在「设置 → 聚合插件」导入支持榜单的书源</span>
              </template>
            </n-empty>
          </div>
          <div v-else class="book-grid">
            <div v-for="(b, i) in books" :key="i" class="book-item" @click="openBook(b)">
              <span class="book-rank">{{ b.rankIndex }}</span>
              <NovelCard
                :cover-url="b.coverUrl"
                :title="b.title"
                :author="b.author"
                :latest-chapter="b.resolved?.latestChapter"
              />
              <span class="book-status">{{ b.resolved ? '已关联' : '解析中…' }}</span>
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
        <!-- 无限滚动加载更多（与视频首页一致） -->
        <n-infinite-scroll v-else class="nv-scroll-area" :distance="300" @load="handleCategoryLoad">
          <div class="book-grid">
            <div v-for="(b, i) in catBooks" :key="'cat' + i" class="book-item" @click="openCategoryBook(b)">
              <NovelCard
                :cover-url="b.coverUrl"
                :title="b.title"
                :author="b.author"
                :latest-chapter="b.latestChapter"
              />
              <span class="book-status">{{ b.status }}</span>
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
.rank-tabs { display: flex; gap: 6px; margin-bottom: 12px; flex-shrink: 0; }
.rank-tab {
  padding: 6px 16px; border-radius: 999px; font-size: 13px;
  background: var(--bg-elevated); color: var(--text-secondary);
  border: 1px solid var(--border); cursor: pointer; transition: all 0.15s;
}
.rank-tab:hover { color: var(--text-primary); border-color: var(--accent); }
.rank-tab--active { background: var(--accent-bg); color: var(--accent); border-color: var(--accent); }
.book-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 12px; }
.book-item { position: relative; }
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
