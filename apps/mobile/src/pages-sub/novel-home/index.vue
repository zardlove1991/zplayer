<script setup lang="ts">
/**
 * 小说首页
 *
 * 三 Tab 布局：发现 / 书架 / 历史
 *
 * 发现：男女频 × 4 榜单（热搜 / 好评 / 新书 / 完结），数据源 biquge1（笔趣阁）
 *       每条 item 异步关联到可读源搜索结果，命中的可点击进入详情页
 * 书架：保存的书籍网格，支持长按删除
 * 历史：阅读历史
 *
 * biquge1 是当前唯一书源（榜单→详情→阅读一条龙同源）。
 */
import { proxyResourceUrl } from '@/api/http'
import {
  useNovelBookshelfStore, type BookshelfItem,
  useNovelHistoryStore,
  fetchRankingEntries,
  resolveRankingProgressive,
  RANK_TABS,
  type RankBook,
  type Gender, type RankKey,
} from '@zplayer/shared/novel'

import { uniResolveCache } from '@/utils/novel-resolve-cache'

definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const bookshelfStore = useNovelBookshelfStore()
const historyStore = useNovelHistoryStore()
const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0

// ─── Tab state ──────────────────────────────────────────────

const currentTab = ref<'discover' | 'shelf' | 'history'>('discover')

// ─── Search shortcut ────────────────────────────────────────

function goToSearch() {
  uni.navigateTo({ url: '/pages-sub/novel-search/index' })
}

function goBack() {
  uni.navigateBack()
}

// ═══════════════════════════════════════════════════════════
// DISCOVER TAB
// ═══════════════════════════════════════════════════════════

const gender = ref<Gender>('male')
const currentRankKey = ref<RankKey>('hot')
const rankingsLoading = ref(false)

/**
 * 榜单数据缓存：gender -> rank -> RankBook[]
 * 按 (gender, rank) 维度拉取一次后即缓存，切换 Tab 不重新请求。
 */
const rankingData = ref<Record<Gender, Record<RankKey, RankBook[]>>>({
  male: { hot: [], new: [], finish: [], good: [] },
  female: { hot: [], new: [], finish: [], good: [] },
})

/**
 * 加载指定 (gender, rank) 榜单
 *
 * 优化：
 *   - 已缓存的跳过
 *   - 并发拉取榜单 + 解析可读源
 *   - 解析过程中渐进式展示（rankedBooks 计算属性自动反映）
 */
async function loadOneRank(g: Gender, r: RankKey, force = false): Promise<void> {
  if (!force && rankingData.value[g][r].length) return
  rankingsLoading.value = true
  try {
    // 1. 拉榜单 (不解析), 立即展示未解析列表 → 用户 1-2s 看到内容
    const rawBooks = await fetchRankingEntries(g, r, { topN: 30 })
    rankingData.value[g][r] = rawBooks
    rankingsLoading.value = false  // 拉完立刻去掉 loading, 展示榜单

    // 2. 后台渐进解析, Vue 响应式自动逐条更新 resolvedSources (不阻塞 UI)
    await resolveRankingProgressive(rawBooks, { resolveConcurrency: 6, cache: uniResolveCache() })
  }
  catch (e: any) {
    // 单个榜单失败不影响其他榜单，只提示一次
    uni.showToast({ title: e?.message || '榜单加载失败', icon: 'none' })
  }
  finally {
    rankingsLoading.value = false
  }
}

/** 切换 Tab / 性别时按需加载 */
async function refreshCurrentRank(): Promise<void> {
  await loadOneRank(gender.value, currentRankKey.value)
}

/** 当前展示的榜单（响应式） */
const currentRankingBooks = computed<RankBook[]>(
  () => rankingData.value[gender.value]?.[currentRankKey.value] || [],
)

/**
 * 切到发现 Tab 时首次加载
 */
watch(currentTab, (tab) => {
  if (tab === 'discover') refreshCurrentRank()
})

/** 切换男女频 / 榜单时按需加载 */
watch([gender, currentRankKey], () => refreshCurrentRank())

/** 榜单 → 详情 透传用的临时 storage key（与 novel-detail 读取对齐） */
const RANK_ENTRY_STORAGE_KEY = '__novel_rank_entry__'

/**
* 点击榜单 item：
 *   - 有可读源候选：把榜单元数据 + 所有候选源写入临时 storage，
 *   - 有可读源候选：把榜单元数据 + 所有候选源写入临时 storage，
 *     跳详情页用默认（最优）源进入；详情页可"换源"
 *   - 无候选：跳搜索页用书名搜
 */
function onRankItemClick(book: RankBook): void {
  if (book.resolved && book.resolvedSources.length) {
   uni.setStorageSync(RANK_ENTRY_STORAGE_KEY, JSON.stringify({
     // 榜单元数据（保证详情页视觉与榜单一致）
     // 榜单元数据（保证详情页视觉与榜单一致）
        title: book.title,
        author: book.author,
        coverUrl: book.coverUrl,
        description: book.description,
        category: book.category,
        status: book.status,
        score: book.score,
        tags: book.tags,
      },
      // 所有可读源候选（按打分排序，第一项为默认源）
      sources: book.resolvedSources,
    }))
    const def = book.resolved // 默认 = resolvedSources[0]
    uni.navigateTo({
      url: `/pages-sub/novel-detail/index?site=${def.site}&bookId=${encodeURIComponent(def.bookId)}&title=${encodeURIComponent(book.title || '')}&author=${encodeURIComponent(book.author || '')}`,
    })
  }
  else {
    // 未收录，跳搜索页用书名搜
    const q = book.author ? `${book.title} ${book.author}` : book.title
    uni.navigateTo({ url: `/pages-sub/novel-search/index?keyword=${encodeURIComponent(q)}` })
  }
}

// ═══════════════════════════════════════════════════════════
// SHELF TAB
// ═══════════════════════════════════════════════════════════

const shelfList = computed(() => {
  return [...bookshelfStore.books].sort((a, b) => {
    // Pinned first, then by addedAt desc
    return b.addedAt - a.addedAt
  })
})

function goToBookDetail(item: BookshelfItem) {
  uni.navigateTo({
    url: `/pages-sub/novel-detail/index?site=${item.site}&bookId=${encodeURIComponent(item.bookId)}&title=${encodeURIComponent(item.title || '')}&author=${encodeURIComponent(item.author || '')}`,
  })
}

function removeBook(item: BookshelfItem) {
  uni.showModal({
    title: '提示',
    content: `确定将《${item.title}》从书架移除？`,
    success: (res) => {
      if (res.confirm) bookshelfStore.removeBook(item.site, item.bookId)
    },
  })
}

function importBookshelf() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const data = JSON.parse(text)
      if (Array.isArray(data)) {
        data.forEach((item: any) => {
          if (item.site && item.bookId && item.title) {
            bookshelfStore.addBook({
              site: item.site,
              bookId: item.bookId,
              title: item.title,
              author: item.author || '',
              description: item.description,
              coverUrl: item.coverUrl,
              latestChapter: item.latestChapter,
              sourceUrl: item.sourceUrl,
            })
          }
        })
        uni.showToast({ title: `导入 ${data.length} 本书`, icon: 'success' })
      }
    }
    catch {
      uni.showToast({ title: '导入失败', icon: 'none' })
    }
  }
  input.click()
  // #endif

  // #ifdef APP-PLUS
  uni.chooseFile({
    count: 1,
    extension: ['.json'],
    success: () => {
      // APP 端文件读取受限，展示占位
      uni.showToast({ title: 'APP端导入开发中', icon: 'none' })
    },
  })
  // #endif
}

function exportBookshelf() {
  const data = JSON.stringify(bookshelfStore.books, null, 2)
  // #ifdef H5
  const blob = new Blob([data], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `novel-bookshelf-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  // #endif

  // #ifdef APP-PLUS
  uni.setClipboardData({
    data,
    success: () => uni.showToast({ title: '已复制到剪贴板', icon: 'success' }),
  })
  // #endif
}

// ═══════════════════════════════════════════════════════════
// HISTORY TAB
// ═══════════════════════════════════════════════════════════

function continueReading(item: any) {
  uni.navigateTo({
    url: `/pages-sub/novel-reader/index?site=${item.site}&bookId=${encodeURIComponent(item.bookId)}&chapter=${item.chapterIndex}&title=${encodeURIComponent(item.title || '')}&author=${encodeURIComponent(item.author || '')}`,
  })
}

function deleteHistory(index: number) {
  const item = historyStore.history[index]
  if (item) {
    historyStore.removeHistory(item.site, item.bookId)
  }
}

function clearAllHistory() {
  uni.showModal({
    title: '提示',
    content: '确定清空所有阅读历史？',
    success: (res) => {
      if (res.confirm) historyStore.clearHistory()
    },
  })
}

// ─── Lifecycle ──────────────────────────────────────────────

onLoad(() => {
  // 默认加载男频热搜榜（其他榜单按需懒加载）
  refreshCurrentRank()
})
</script>

<template>
  <view class="home-page">
    <!-- Header -->
    <view class="home-header" :style="{ paddingTop: statusBarHeight + 'px' }">
      <view class="header-row">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="20px" color="var(--zy-text)" />
        </view>
        <view class="search-trigger" @tap="goToSearch">
          <wd-icon name="search" size="16px" color="var(--zy-text-dim)" />
          <text class="search-placeholder">搜索小说...</text>
        </view>
      </view>

      <!-- Tab bar -->
      <view class="home-tabs">
        <view
          v-for="tab in ([
            { key: 'discover', label: '发现' },
            { key: 'shelf', label: '书架' },
            { key: 'history', label: '历史' },
          ] as const)"
          :key="tab.key"
          class="home-tab"
          :class="{ active: currentTab === tab.key }"
          @tap="currentTab = tab.key"
        >
          <text>{{ tab.label }}</text>
          <text v-if="tab.key === 'shelf' && bookshelfStore.bookCount" class="tab-badge">
            {{ bookshelfStore.bookCount }}
          </text>
        </view>
      </view>
    </view>

    <!-- ═══ DISCOVER TAB ═══ -->
    <scroll-view v-show="currentTab === 'discover'" scroll-y class="tab-content">
      <!-- Gender switch -->
      <view class="gender-bar">
        <view
          class="gender-btn"
          :class="{ active: gender === 'male' }"
          @tap="gender = 'male'"
        >男生</view>
        <view
          class="gender-btn"
          :class="{ active: gender === 'female' }"
          @tap="gender = 'female'"
        >女生</view>
      </view>

      <!-- Ranking tabs -->
      <view class="ranking-tabs">
        <view
          v-for="rt in RANK_TABS"
          :key="rt.key"
          class="ranking-tab"
          :class="{ active: currentRankKey === rt.key }"
          @tap="currentRankKey = rt.key"
        >{{ rt.name }}</view>
      </view>

      <!-- Loading -->
      <view v-if="rankingsLoading" class="loading-area">
        <wd-loading />
      </view>

      <!-- Ranking books -->
      <view v-else class="ranking-books">
        <view
          v-for="(book, bi) in currentRankingBooks"
          :key="book.title + book.author"
          class="ranking-item"
          :class="{ 'ranking-item-unresolved': !book.resolved }"
          @tap="onRankItemClick(book)"
        >
          <view
            v-if="book.coverUrl"
            class="rank-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(book.coverUrl)})` }"
          />
          <view v-else class="rank-cover rank-cover-empty">
            <text class="rank-index">{{ book.rankIndex || bi + 1 }}</text>
          </view>
          <view class="rank-info">
            <view class="rank-title-row">
              <text class="rank-title">{{ book.title }}</text>
              <text v-if="book.status" class="rank-status">{{ book.status }}</text>
              <text v-if="book.score && book.score !== '0'" class="rank-score">{{ book.score }}分</text>
            </view>
            <text class="rank-author">{{ book.author }} · {{ book.category }}</text>
            <text v-if="book.description" class="rank-desc">{{ book.description }}</text>
            <text v-if="!book.resolved" class="rank-unresolved-hint">暂无在线源 · 点击搜索</text>
          </view>
        </view>
        <view v-if="!currentRankingBooks.length && !rankingsLoading" class="empty-area">
          <text class="empty-text">暂无排行榜数据</text>
        </view>
      </view>
    </scroll-view>

    <!-- ═══ SHELF TAB ═══ -->
    <scroll-view v-show="currentTab === 'shelf'" scroll-y class="tab-content">
      <!-- Shelf actions -->
      <view class="shelf-actions">
        <view class="shelf-action-btn" @tap="importBookshelf">
          <wd-icon name="upload" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">导入</text>
        </view>
        <view class="shelf-action-btn" @tap="exportBookshelf">
          <wd-icon name="download" size="16px" color="var(--zy-accent)" />
          <text class="shelf-action-text">导出</text>
        </view>
      </view>

      <!-- Book grid -->
      <view v-if="shelfList.length" class="shelf-grid">
        <view
          v-for="item in shelfList"
          :key="item.id"
          class="shelf-item"
          @tap="goToBookDetail(item)"
          @longpress="removeBook(item)"
        >
          <view
            v-if="item.coverUrl"
            class="shelf-cover"
            :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
          />
          <view v-else class="shelf-cover shelf-cover-empty">
            <wd-icon name="read" size="32px" color="var(--zy-text-dim)" />
          </view>
          <text class="shelf-title">{{ item.title }}</text>
          <text v-if="item.latestChapter" class="shelf-latest">{{ item.latestChapter }}</text>
        </view>
      </view>

      <!-- Empty -->
      <view v-else class="empty-area" style="padding-top: 120rpx;">
        <wd-icon name="star" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">书架空空如也</text>
        <text class="empty-hint">去发现页添加喜欢的小说吧</text>
      </view>
    </scroll-view>

    <!-- ═══ HISTORY TAB ═══ -->
    <scroll-view v-show="currentTab === 'history'" scroll-y class="tab-content">
      <!-- Clear all -->
      <view v-if="historyStore.history.length" class="history-header">
        <text class="history-count">{{ historyStore.historyCount }} 条记录</text>
        <view class="clear-btn" @tap="clearAllHistory">
          <text class="clear-text">清空</text>
        </view>
      </view>

      <view v-if="historyStore.history.length" class="history-list">
        <wd-swipe-action v-for="(item, i) in historyStore.history" :key="item.id">
          <view class="history-item" @tap="continueReading(item)">
            <view
              v-if="item.coverUrl"
              class="history-cover"
              :style="{ backgroundImage: `url(${proxyResourceUrl(item.coverUrl)})` }"
            />
            <view v-else class="history-cover history-cover-empty">
              <wd-icon name="read" size="24px" color="var(--zy-text-dim)" />
            </view>
            <view class="history-info">
              <text class="history-title">{{ item.title }}</text>
              <text class="history-chapter">读到：{{ item.chapterTitle }}</text>
              <text class="history-time">{{ new Date(item.updatedAt).toLocaleDateString() }}</text>
            </view>
          </view>
          <template #right>
            <view class="swipe-del" @tap="deleteHistory(i)">
              <text class="swipe-del-text">删除</text>
            </view>
          </template>
        </wd-swipe-action>
      </view>

      <!-- Empty -->
      <view v-else class="empty-area" style="padding-top: 120rpx;">
        <wd-icon name="time" size="48px" color="var(--zy-text-dim)" />
        <text class="empty-text">暂无阅读历史</text>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.home-page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* Header */
.home-header {
  flex-shrink: 0;
  background: var(--zy-bg);
  border-bottom: 1rpx solid var(--zy-border);
}

.header-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 12rpx 24rpx;
}

.back-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.search-trigger {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 16rpx 24rpx;
  background: var(--zy-bg-card);
  border-radius: 36rpx;
  border: 1rpx solid var(--zy-border);
}

.search-placeholder {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* Tabs */
.home-tabs {
  display: flex;
  padding: 0 24rpx;
  gap: 40rpx;
}

.home-tab {
  position: relative;
  padding: 20rpx 0;
  font-size: 30rpx;
  color: var(--zy-text-secondary);
  display: flex;
  align-items: center;
  gap: 8rpx;

  &.active {
    color: var(--zy-text);
    font-weight: 600;

    &::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 20%;
      width: 60%;
      height: 4rpx;
      background: var(--zy-accent);
      border-radius: 2rpx;
    }
  }
}

.tab-badge {
  font-size: 20rpx;
  color: var(--zy-accent);
  background: rgba(var(--wot-color-theme-rgb), 0.1);
  padding: 2rpx 10rpx;
  border-radius: 16rpx;
  font-weight: 400;
}

/* Tab content */
.tab-content {
  flex: 1;
  overflow: hidden;
}

/* Gender switch */
.gender-bar {
  display: flex;
  padding: 24rpx 36rpx 12rpx;
  gap: 32rpx;
}

.gender-btn {
  font-size: 28rpx;
  color: var(--zy-text-secondary);
  padding: 4rpx 0;

  &.active {
    color: var(--zy-text);
    font-weight: 600;
    font-size: 32rpx;
  }
}

/* Ranking tabs */
.ranking-tabs {
  display: flex;
  padding: 0 36rpx 16rpx;
  gap: 24rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.ranking-tab {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  padding: 8rpx 0;
  position: relative;

  &.active {
    color: var(--zy-accent);
    font-weight: 500;
  }
}

.loading-area {
  padding: 80rpx 0;
  display: flex;
  justify-content: center;
}

/* Ranking items */
.ranking-books {
  padding: 16rpx 24rpx;
}

.ranking-item {
  display: flex;
  gap: 20rpx;
  padding: 16rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:active { background: rgba(var(--wot-color-theme-rgb), 0.04); }

  /* 未收录的 item —— 整体降透明度，提示用户点进去会跳搜索 */
  &.ranking-item-unresolved {
    opacity: 0.7;
  }
}

.rank-cover {
  width: 100rpx;
  height: 140rpx;
  border-radius: 10rpx;
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.rank-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}

.rank-index {
  font-size: 28rpx;
  font-weight: 700;
  color: var(--zy-accent);
}

.rank-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-around;
  min-width: 0;
}

.rank-title-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
  overflow: hidden;
}

.rank-title {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.rank-status {
  font-size: 20rpx;
  color: var(--zy-text-secondary);
  padding: 2rpx 8rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
  flex-shrink: 0;
}

.rank-score {
  font-size: 22rpx;
  color: var(--zy-accent);
  flex-shrink: 0;
}

.rank-author {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.rank-desc {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rank-unresolved-hint {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-style: italic;
}

/* Shelf */
.shelf-actions {
  display: flex;
  gap: 24rpx;
  padding: 20rpx 36rpx;
  justify-content: flex-end;
}

.shelf-action-btn {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 20rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
}

.shelf-action-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.shelf-grid {
  display: flex;
  flex-wrap: wrap;
  padding: 0 20rpx 32rpx;
  gap: 20rpx;
}

.shelf-item {
  width: calc(25% - 15rpx);
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}

.shelf-cover {
  width: 100%;
  height: 0;
  padding-bottom: 140%;
  border-radius: 12rpx;
  background-size: cover;
  background-position: center;
  position: relative;
}

.shelf-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
}

.shelf-title {
  font-size: 22rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shelf-latest {
  font-size: 18rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* History */
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 36rpx;
}

.history-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.clear-btn {
  padding: 8rpx 16rpx;
}

.clear-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}

.history-list {
  padding: 0 24rpx;
}

.history-item {
  display: flex;
  gap: 20rpx;
  padding: 20rpx 12rpx;
  border-bottom: 1rpx solid var(--zy-border);
}

.history-cover {
  width: 80rpx;
  height: 112rpx;
  border-radius: 8rpx;
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.history-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}

.history-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  justify-content: center;
}

.history-title {
  font-size: 28rpx;
  color: var(--zy-text);
  font-weight: 500;
}

.history-chapter {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.history-time {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}

.swipe-del {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #e74c3c;
  padding: 0 32rpx;
  border-radius: 0 12rpx 12rpx 0;
}

.swipe-del-text {
  color: #fff;
  font-size: 26rpx;
}

/* Common */
.empty-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 60rpx 0;
}

.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
}

.empty-hint {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  opacity: 0.6;
}
</style>
