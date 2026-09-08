<script setup lang="ts">
import type { LrtsBook, LrtsCategory } from '@zplayer/shared/audio'
/**
 * 节目库主页 —— 对齐桌面端 AudioHome.vue（apps/desktop/src/views/audio/AudioHome.vue）：
 * - 3 个 tab：精品（/boutique/list）/ 分类（getCategory + getResourceList 分页）/ 榜单（rankList 周/月/总）
 * - 卡片点击 → 节目详情页（不自动订阅，详情页内订阅，避免误触污染订阅列表）
 * - 已订阅节目显示角标
 * 数据层全走 @zplayer/shared/audio 的 useAudio（UniHttpClient 已在 main.ts 注入，
 * H5 端 /__proxy/ 中间件对 lrts.me 补 X-Requested-With/Referer/移动 UA 三件套）。
 */
import { useAudio, useAudioSubscriptionStore } from '@zplayer/shared/audio'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const { statusBarHeight } = useStatusBar()

type TabKey = 'boutique' | 'category' | 'rank'
const tabs: { key: TabKey, label: string }[] = [
  { key: 'boutique', label: '精品' },
  { key: 'category', label: '分类' },
  { key: 'rank', label: '榜单' },
]
const activeTab = shallowRef<TabKey>('boutique')
const swiperCurrent = ref(0)

// ── 精品 ──
const featuredBooks = ref<LrtsBook[]>([])
const featuredLoading = ref(false)
const featuredError = ref(false)

async function loadFeatured() {
  if (featuredLoading.value || featuredBooks.value.length) return
  featuredLoading.value = true
  featuredError.value = false
  try {
    const feed = await audio.loadHomeFeed()
    featuredBooks.value = feed?.featuredBooks || []
    if (!featuredBooks.value.length && audio.lastError.value) featuredError.value = true
  }
  catch {
    featuredError.value = true
  }
  finally {
    featuredLoading.value = false
  }
}

// ── 分类 ──
const categories = ref<LrtsCategory[]>([])
const categoriesLoading = ref(false)
const categoriesError = ref(false)
const activeCategoryKey = ref('')
const activeSubKey = ref('0')

const categoryTabs = computed(() => categories.value.map(c => ({ key: String(c.id), label: c.name })))
const currentCategory = computed(() =>
  categories.value.find(c => String(c.id) === activeCategoryKey.value),
)
const subTabs = computed(() => {
  const subs = currentCategory.value?.subList || []
  return [{ key: '0', label: '全部' }, ...subs.map(s => ({ key: String(s.id), label: s.name }))]
})
/** getResourceList 的实体 id：二级"全部"用一级 id，否则用二级 id（实测二级 id 直接可查） */
const categoryEntityId = computed(() => {
  const sub = Number(activeSubKey.value)
  if (activeSubKey.value !== '0' && Number.isFinite(sub) && sub > 0) return sub
  const first = Number(activeCategoryKey.value)
  return Number.isFinite(first) && first > 0 ? first : null
})

const categoryBooks = ref<LrtsBook[]>([])
const categoryLoading = ref(false)
const categoryLoadingMore = ref(false)
const categoryError = ref(false)
const categoryHasMore = ref(false)
const categoryPageNum = ref(1)

async function loadCategories() {
  if (categoriesLoading.value || categories.value.length) return
  categoriesLoading.value = true
  categoriesError.value = false
  try {
    const cats = await audio.loadCategories()
    categories.value = cats
    if (!cats.length && audio.lastError.value) {
      categoriesError.value = true
    }
    else if (cats.length) {
      activeCategoryKey.value = String(cats[0].id)
    }
  }
  catch {
    categoriesError.value = true
  }
  finally {
    categoriesLoading.value = false
  }
}

async function loadFirstCategoryBooks() {
  const entityId = categoryEntityId.value
  if (!entityId) return
  categoryLoading.value = true
  categoryError.value = false
  categoryBooks.value = []
  categoryPageNum.value = 1
  categoryHasMore.value = false
  try {
    const result = await audio.loadCategoryBooks(entityId, 1)
    categoryBooks.value = result.books
    categoryHasMore.value = result.hasMore
  }
  catch {
    categoryError.value = true
  }
  finally {
    categoryLoading.value = false
  }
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

function onCategoryTabTap(key: string) {
  if (activeCategoryKey.value === key) return
  // 只改 key：watch(activeCategoryKey) 是唯一的加载触发点，这里再直接调会并发两次
  // loadFirstCategoryBooks，两个请求交叉写 categoryBooks / categoryError（竞态）。
  activeCategoryKey.value = key
  activeSubKey.value = '0'
}

function onSubTabTap(key: string) {
  if (activeSubKey.value === key) return
  activeSubKey.value = key
  void loadFirstCategoryBooks()
}

// ── 榜单 ──
const RANK_DEFAULT_ID = 75
const RANK_RANGE_TYPES = [
  { value: 1, label: '周榜' },
  { value: 2, label: '月榜' },
  { value: 3, label: '总榜' },
]
const rankBooks = ref<LrtsBook[]>([])
const rankLoading = ref(false)
const rankError = ref(false)
const rankRangeType = ref(1)

async function loadRank() {
  if (rankLoading.value) return
  rankLoading.value = true
  rankError.value = false
  try {
    const books = await audio.loadRankList(RANK_DEFAULT_ID, rankRangeType.value)
    rankBooks.value = books
    if (!books.length && audio.lastError.value) rankError.value = true
  }
  catch {
    rankError.value = true
  }
  finally {
    rankLoading.value = false
  }
}

function onRangeTap(value: number) {
  if (rankRangeType.value === value) return
  rankRangeType.value = value
  void loadRank()
}

// ── tab 联动（懒加载） ──
function loadTab(tab: TabKey) {
  if (tab === 'boutique') void loadFeatured()
  else if (tab === 'category') void loadCategories()
  else if (tab === 'rank') void loadRank()
}

function onSwiperChange(e: { detail: { current: number } }) {
  const idx = e.detail.current
  swiperCurrent.value = idx
  activeTab.value = tabs[idx].key
  loadTab(tabs[idx].key)
}

function onTabTap(tab: TabKey, idx: number) {
  if (activeTab.value === tab && swiperCurrent.value === idx) return
  activeTab.value = tab
  swiperCurrent.value = idx
  loadTab(tab)
}

// 一级分类选中后首次拉书籍
watch(activeCategoryKey, (key) => {
  if (!key) return
  void loadFirstCategoryBooks()
})

// ── 跳转 ──
function openBook(book: LrtsBook) {
  const id = audio.lrtsId(book.id)
  uni.navigateTo({ url: `/pages-sub/audio/show/index?id=${encodeURIComponent(id)}` })
}

function isSubscribedBook(bookId: number): boolean {
  return subStore.isSubscribed(audio.lrtsId(bookId))
}

function goBack() { uni.navigateBack({ delta: 1 }) }
function onGoSearch() { uni.navigateTo({ url: '/pages-sub/audio/search/index' }) }
function onGoSubscribed() { uni.navigateTo({ url: '/pages-sub/audio/subscribed/index' }) }

onMounted(() => { loadTab('boutique') })
</script>

<template>
  <view class="audio-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="audio-header">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <view class="tabs">
        <view
          v-for="(t, idx) in tabs"
          :key="t.key"
          class="tab"
          :class="{ active: activeTab === t.key }"
          @tap="onTabTap(t.key, idx)"
        >
          <text class="tab-text">
            {{ t.label }}
          </text>
          <view class="tab-indicator" />
        </view>
      </view>
      <view class="nav-btn" @tap="onGoSubscribed">
        <wd-icon name="star" size="20px" color="var(--zy-text)" />
      </view>
      <view class="nav-btn" @tap="onGoSearch">
        <wd-icon name="search" size="20px" color="var(--zy-text)" />
      </view>
    </view>

    <swiper class="swiper" :current="swiperCurrent" :duration="300" @change="onSwiperChange">
      <!-- 精品 -->
      <swiper-item>
        <scroll-view scroll-y class="tab-scroll">
          <view class="tab-content">
            <view v-if="featuredLoading && !featuredBooks.length" class="book-grid">
              <view v-for="i in 9" :key="i" class="skel-book-card">
                <view class="zy-skel skel-book-cover" />
                <view class="zy-skel skel-book-title" />
                <view class="zy-skel skel-book-meta" />
              </view>
            </view>
            <view v-else-if="featuredError" class="state-text state-retry" @tap="loadFeatured">
              加载失败，点击重试
            </view>
            <view v-else-if="!featuredBooks.length" class="state-text">
              暂无推荐
            </view>
            <template v-else>
              <view class="book-grid">
                <view v-for="book in featuredBooks" :key="book.id" class="book-card" @tap="openBook(book)">
                  <view class="book-cover-wrap">
                    <view class="book-cover" :style="book.cover ? { backgroundImage: `url(${book.cover})` } : {}">
                      <wd-icon v-if="!book.cover" name="sound" size="32px" color="var(--zy-text-dim)" />
                    </view>
                    <view v-if="isSubscribedBook(book.id)" class="sub-badge">
                      已订阅
                    </view>
                  </view>
                  <text class="book-title">
                    {{ book.name }}
                  </text>
                  <text class="book-meta">
                    {{ book.author }}{{ book.recReason ? ` · ${book.recReason}` : '' }}
                  </text>
                </view>
              </view>
            </template>
          </view>
        </scroll-view>
      </swiper-item>

      <!-- 分类 -->
      <swiper-item>
        <scroll-view scroll-y class="tab-scroll" :lower-threshold="120" @scrolltolower="loadMoreCategoryBooks">
          <view class="tab-content">
            <view v-if="categoriesLoading && !categories.length" class="skel-cats">
              <view class="skel-chip-row">
                <view v-for="i in 6" :key="i" class="zy-skel skel-chip" />
              </view>
              <view class="book-grid">
                <view v-for="i in 9" :key="i" class="skel-book-card">
                  <view class="zy-skel skel-book-cover" />
                  <view class="zy-skel skel-book-title" />
                  <view class="zy-skel skel-book-meta" />
                </view>
              </view>
            </view>
            <view v-else-if="categoriesError" class="state-text state-retry" @tap="loadCategories">
              加载失败，点击重试
            </view>
            <template v-else-if="categories.length">
              <!-- 一级分类：横滚 chips -->
              <scroll-view scroll-x class="chip-scroll" :show-scrollbar="false">
                <view class="chip-list">
                  <view
                    v-for="c in categoryTabs"
                    :key="c.key"
                    class="chip"
                    :class="{ active: activeCategoryKey === c.key }"
                    @tap="onCategoryTabTap(c.key)"
                  >
                    <text class="chip-text">
                      {{ c.label }}
                    </text>
                  </view>
                </view>
              </scroll-view>
              <!-- 二级分类 -->
              <scroll-view v-if="subTabs.length > 1" scroll-x class="chip-scroll chip-scroll--sub" :show-scrollbar="false">
                <view class="chip-list">
                  <view
                    v-for="s in subTabs"
                    :key="s.key"
                    class="chip chip--sub"
                    :class="{ active: activeSubKey === s.key }"
                    @tap="onSubTabTap(s.key)"
                  >
                    <text class="chip-text">
                      {{ s.label }}
                    </text>
                  </view>
                </view>
              </scroll-view>
              <!-- 分类书籍 -->
              <view v-if="categoryLoading" class="book-grid">
                <view v-for="i in 9" :key="i" class="skel-book-card">
                  <view class="zy-skel skel-book-cover" />
                  <view class="zy-skel skel-book-title" />
                  <view class="zy-skel skel-book-meta" />
                </view>
              </view>
              <view v-else-if="categoryError" class="state-text state-retry" @tap="loadFirstCategoryBooks">
                加载失败，点击重试
              </view>
              <template v-else-if="categoryBooks.length">
                <view class="book-grid">
                  <view v-for="book in categoryBooks" :key="book.id" class="book-card" @tap="openBook(book)">
                    <view class="book-cover-wrap">
                      <view class="book-cover" :style="book.cover ? { backgroundImage: `url(${book.cover})` } : {}">
                        <wd-icon v-if="!book.cover" name="sound" size="32px" color="var(--zy-text-dim)" />
                      </view>
                      <view v-if="isSubscribedBook(book.id)" class="sub-badge">
                        已订阅
                      </view>
                    </view>
                    <text class="book-title">
                      {{ book.name }}
                    </text>
                    <text class="book-meta">
                      {{ book.author }}
                    </text>
                  </view>
                </view>
                <view v-if="categoryLoadingMore" class="state-text state-inline">
                  加载中…
                </view>
                <view v-else-if="!categoryHasMore" class="state-end">
                  - 已加载全部 {{ categoryBooks.length }} 本 -
                </view>
              </template>
              <view v-else class="state-text">
                该分类暂无书籍
              </view>
            </template>
            <view v-else class="state-text">
              暂无分类
            </view>
          </view>
        </scroll-view>
      </swiper-item>

      <!-- 榜单 -->
      <swiper-item>
        <scroll-view scroll-y class="tab-scroll">
          <view class="tab-content">
            <view class="range-row">
              <scroll-view scroll-x class="chip-scroll" :show-scrollbar="false">
                <view class="chip-list">
                  <view
                    v-for="t in RANK_RANGE_TYPES"
                    :key="t.value"
                    class="chip"
                    :class="{ active: rankRangeType === t.value }"
                    @tap="onRangeTap(t.value)"
                  >
                    <text class="chip-text">
                      {{ t.label }}
                    </text>
                  </view>
                </view>
              </scroll-view>
            </view>
            <view v-if="rankLoading && !rankBooks.length" class="rank-list">
              <view v-for="i in 8" :key="i" class="skel-rank-row">
                <view class="zy-skel skel-rank-num" />
                <view class="zy-skel skel-rank-cover" />
                <view class="skel-rank-meta">
                  <view class="zy-skel skel-rank-title" />
                  <view class="zy-skel skel-rank-sub" />
                </view>
              </view>
            </view>
            <view v-else-if="rankError" class="state-text state-retry" @tap="loadRank">
              加载失败，点击重试
            </view>
            <view v-else-if="!rankBooks.length" class="state-text">
              暂无榜单数据
            </view>
            <template v-else>
              <view class="rank-list">
                <view
                  v-for="(book, idx) in rankBooks"
                  :key="book.id"
                  class="rank-row"
                  @tap="openBook(book)"
                >
                  <text class="rank-num" :class="{ 'rank-num--top': idx < 3 }">
                    {{ idx + 1 }}
                  </text>
                  <view class="rank-cover" :style="book.cover ? { backgroundImage: `url(${book.cover})` } : {}">
                    <wd-icon v-if="!book.cover" name="sound" size="22px" color="var(--zy-text-dim)" />
                  </view>
                  <view class="rank-meta">
                    <text class="rank-title">
                      {{ book.name }}
                    </text>
                    <text class="rank-sub">
                      {{ book.author }}{{ book.plays ? ` · ${book.plays} 播放` : '' }}
                    </text>
                  </view>
                  <view v-if="isSubscribedBook(book.id)" class="sub-badge sub-badge--inline">
                    已订阅
                  </view>
                </view>
              </view>
            </template>
          </view>
        </scroll-view>
      </swiper-item>
    </swiper>
  </view>
</template>

<style lang="scss" scoped>
.audio-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  overflow: hidden;
}

.audio-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 12rpx 24rpx 0;
  background: var(--zy-bg);
}

.nav-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.tabs {
  flex: 1;
  display: flex;
  align-items: stretch;
  height: 80rpx;
  position: relative;
}

.tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  position: relative;
  transition: color 0.2s ease;

  &:active { opacity: 0.7; }
}

.tab-text {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text-secondary);
  transition: all 0.2s ease;
  line-height: 1;
}

.tab.active .tab-text {
  font-size: 38rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 1rpx;
}

.tab-indicator {
  position: absolute;
  bottom: 4rpx;
  left: 50%;
  width: 44rpx;
  height: 6rpx;
  border-radius: 3rpx;
  background: var(--zy-accent);
  transform: translateX(-50%) scaleX(0);
  transform-origin: center;
  transition: transform 0.28s cubic-bezier(0.4, 0, 0.2, 1);
}

.tab.active .tab-indicator {
  transform: translateX(-50%) scaleX(1);
}

.swiper {
  flex: 1;
  min-height: 0;
}

.tab-scroll {
  height: 100%;
  width: 100%;
}

.tab-content {
  padding: 8rpx 0 64rpx;
}

/* 书籍网格：auto-fill 列数随屏宽自适应（手机 3 列不变） */
.book-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 28rpx 16rpx;
  padding: 16rpx 32rpx 0;
}

.book-card {
  display: flex;
  flex-direction: column;
  min-width: 0;

  &:active { opacity: 0.75; }
}

.book-cover-wrap {
  position: relative;
}

.book-cover {
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 12rpx;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
}

.sub-badge {
  position: absolute;
  top: 8rpx;
  left: 8rpx;
  padding: 2rpx 12rpx;
  font-size: 18rpx;
  font-weight: 600;
  color: #fff;
  background: var(--zy-accent);
  border-radius: 999rpx;
}

.sub-badge--inline {
  position: static;
  flex-shrink: 0;
}

.book-title {
  margin-top: 12rpx;
  font-size: 24rpx;
  font-weight: 500;
  color: var(--zy-text);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.book-meta {
  margin-top: 4rpx;
  font-size: 20rpx;
  color: var(--zy-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 分类 chips */
.chip-scroll {
  white-space: nowrap;
  padding: 8rpx 24rpx 0;
}

.chip-scroll--sub {
  padding-top: 12rpx;
}

.chip-list {
  display: inline-flex;
  gap: 16rpx;
  padding: 8rpx 0;
}

.chip {
  padding: 12rpx 28rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 32rpx;
  transition: all 0.2s;

  &:active { opacity: 0.7; }

  &.active {
    background: var(--zy-accent);
    border-color: var(--zy-accent);

    .chip-text {
      color: #fff;
      font-weight: 600;
    }
  }
}

.chip--sub {
  padding: 8rpx 22rpx;

  &.active {
    background: var(--zy-bg-card);
    border-color: var(--zy-accent);

    .chip-text { color: var(--zy-accent); }
  }
}

.chip-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  white-space: nowrap;
}

/* 榜单 */
.range-row {
  padding-top: 8rpx;
}

.rank-list {
  display: flex;
  flex-direction: column;
  padding: 8rpx 32rpx 0;
}

.rank-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 0;

  &:active { opacity: 0.75; }
}

.rank-num {
  width: 48rpx;
  text-align: center;
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;

  &.rank-num--top { color: var(--zy-accent); }
}

.rank-cover {
  width: 88rpx;
  height: 88rpx;
  border-radius: 10rpx;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.rank-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.rank-title {
  font-size: 27rpx;
  font-weight: 500;
  color: var(--zy-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rank-sub {
  font-size: 21rpx;
  color: var(--zy-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ─── 骨架屏（加载中占位，尺寸对齐 book-card / chip / rank-row）─── */
.skel-book-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* padding-bottom 撑 1:1（对齐 book-cover 的 aspect-ratio，老 WebView 兼容） */
.skel-book-cover {
  width: 100%;
  height: 0;
  padding-bottom: 100%;
  border-radius: 12rpx;
}

.skel-book-title {
  width: 90%;
  height: 24rpx;
  margin-top: 12rpx;
}

.skel-book-meta {
  width: 55%;
  height: 20rpx;
  margin-top: 8rpx;
}

.skel-cats {
  padding-top: 8rpx;
}

.skel-chip-row {
  display: flex;
  gap: 16rpx;
  padding: 8rpx 24rpx 0;
  overflow: hidden;
}

.skel-chip {
  width: 128rpx;
  height: 54rpx;
  border-radius: 32rpx;
  flex-shrink: 0;

  &:nth-child(2n) { width: 100rpx; }
  &:nth-child(3n) { width: 148rpx; }
}

.skel-rank-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 0;
}

.skel-rank-num {
  width: 48rpx;
  height: 36rpx;
  flex-shrink: 0;
}

.skel-rank-cover {
  width: 88rpx;
  height: 88rpx;
  border-radius: 10rpx;
  flex-shrink: 0;
}

.skel-rank-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}

.skel-rank-title {
  width: 65%;
  height: 26rpx;
}

.skel-rank-sub {
  width: 45%;
  height: 20rpx;
}

/* 滚动加载 / 状态 */
.state-inline {
  padding: 32rpx 0;
}

.state-end {
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 32rpx 0 0;
  letter-spacing: 1rpx;
}

.state-text {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 160rpx 0;
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}

.state-retry {
  cursor: pointer;
  transition: opacity 0.2s;

  &:active { opacity: 0.6; }
}
</style>
