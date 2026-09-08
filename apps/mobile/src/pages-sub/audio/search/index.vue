<script setup lang="ts">
import type { AudioShow, LrtsBook } from '@zplayer/shared/audio'
/**
 * 节目库搜索页 —— 对齐桌面端 AudioSearch.vue：
 * - 搜索历史（audio-search-history store 持久化；长按删除单条）
 * - 三段结果并发：本地订阅匹配（filterSubscribed）/ 懒人听书（searchLrtsBooks）/ Apple Podcasts（searchPodcasts）
 * - iTunes 结果点击：落 `rss:<feedUrl>` 订阅（itunes 发现层不持久化，单集/播放全走 rss adapter），
 *   已订阅直接跳详情，没订阅先订阅再跳
 */
import {
  useAudio,
  useAudioSearchHistoryStore,
  useAudioSubscriptionStore,
} from '@zplayer/shared/audio'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const searchHistory = useAudioSearchHistoryStore()
const { statusBarHeight } = useStatusBar()

const keyword = ref('')
const lrtsResults = ref<LrtsBook[]>([])
const itunesResults = ref<AudioShow[]>([])
const localMatches = ref<AudioShow[]>([])
const searchLoading = ref(false)
const searchError = ref('')
const hasSearched = ref(false)

const searchEmpty = computed(() =>
  hasSearched.value
  && !searchLoading.value
  && !lrtsResults.value.length
  && !itunesResults.value.length
  && !localMatches.value.length,
)

async function runSearch(kwOverride?: string) {
  const kw = String(kwOverride ?? keyword.value ?? '').trim()
  if (kwOverride) keyword.value = kw
  if (!kw) {
    lrtsResults.value = []
    itunesResults.value = []
    localMatches.value = []
    hasSearched.value = false
    return
  }
  hasSearched.value = true
  searchHistory.add(kw)
  localMatches.value = audio.filterSubscribed(kw)
  searchLoading.value = true
  searchError.value = ''
  try {
    const [lrts, itunes] = await Promise.all([
      audio.searchLrtsBooks(kw),
      audio.searchPodcasts(kw),
    ])
    lrtsResults.value = lrts
    itunesResults.value = itunes
    if (audio.lastError.value) searchError.value = audio.lastError.value
  }
  finally {
    searchLoading.value = false
  }
}

function onInput(e: { detail: { value: string } }) {
  keyword.value = e.detail.value
  if (!keyword.value) {
    lrtsResults.value = []
    itunesResults.value = []
    localMatches.value = []
    hasSearched.value = false
  }
}

function onConfirm() { void runSearch() }

function onClearKeyword() {
  keyword.value = ''
  lrtsResults.value = []
  itunesResults.value = []
  localMatches.value = []
  hasSearched.value = false
}

function onClearHistory() {
  uni.showModal({
    title: '确认',
    content: '清空全部搜索历史？',
    success: (r) => {
      if (r.confirm) searchHistory.clear()
    },
  })
}

function onLongPressHistory(kw: string) {
  uni.showActionSheet({
    itemList: ['删除'],
    success: (r) => {
      if (r.tapIndex === 0) searchHistory.remove(kw)
    },
  })
}

function goToLrtsShow(book: LrtsBook) {
  const id = audio.lrtsId(book.id)
  uni.navigateTo({ url: `/pages-sub/audio/show/index?id=${encodeURIComponent(id)}` })
}

function openSubscribedShow(show: AudioShow) {
  uni.navigateTo({ url: `/pages-sub/audio/show/index?id=${encodeURIComponent(show.id)}` })
}

async function onUnsubscribe(show: AudioShow) {
  uni.showModal({
    title: '取消订阅',
    content: `取消订阅「${show.title}」？`,
    success: async (r) => {
      if (!r.confirm) return
      await audio.unsubscribeShow(show.id)
      localMatches.value = audio.filterSubscribed(keyword.value)
      uni.showToast({ title: `已取消订阅：${show.title}`, icon: 'none' })
    },
  })
}

/**
 * iTunes 搜索结果的订阅 id：落 `rss:<feedUrl>`（itunes 发现层不持久化，
 * 单集列表/播放全走 rss adapter；直接订阅 itunes id 会因 adapter 无
 * fetchShow/fetchEpisodes 而失败）。
 */
function itunesSubId(show: AudioShow): string | null {
  return show.feedUrl ? audio.rssId(show.feedUrl) : null
}

function itunesSubscribed(show: AudioShow): boolean {
  const subId = itunesSubId(show)
  return !!subId && subStore.isSubscribed(subId)
}

/** iTunes 结果点击：已订阅跳详情，没订阅先订阅再跳 */
async function openItunesShow(show: AudioShow) {
  const subId = itunesSubId(show)
  if (!subId) {
    uni.showToast({ title: '该节目缺少 RSS feed，无法订阅', icon: 'none' })
    return
  }
  if (subStore.getShow(subId)) {
    openSubscribedShow({ ...show, id: subId })
    return
  }
  const subscribed = await audio.subscribeShow(subId)
  if (subscribed) {
    uni.navigateTo({ url: `/pages-sub/audio/show/index?id=${encodeURIComponent(subscribed.id)}` })
  }
  else if (audio.lastError.value) {
    uni.showToast({ title: audio.lastError.value, icon: 'none' })
  }
}

function goBack() { uni.navigateBack({ delta: 1 }) }
</script>

<template>
  <view class="search-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="search-header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <view class="search-input-wrap">
        <wd-icon name="search" size="16px" color="var(--zy-text-dim)" />
        <input
          v-model="keyword"
          class="search-input"
          confirm-type="search"
          placeholder="搜索听书、播客或你的订阅"
          placeholder-class="search-placeholder"
          @confirm="onConfirm"
        >
        <view v-if="keyword" class="clear-btn" @tap="onClearKeyword">
          <wd-icon name="close-fill" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
      <view class="search-go" @tap="onConfirm">
        <text class="search-go-text">
          搜索
        </text>
      </view>
    </view>

    <scroll-view scroll-y class="results-scroll">
      <!-- 默认态：搜索历史 -->
      <view v-if="!hasSearched" class="hero-area">
        <template v-if="searchHistory.history.length">
          <view class="history-header">
            <text class="history-title">
              搜索历史
            </text>
            <text class="history-clear" @tap="onClearHistory">
              清空
            </text>
          </view>
          <view class="history-tags">
            <view
              v-for="h in searchHistory.history"
              :key="h"
              class="history-tag"
              @tap="runSearch(h)"
              @longpress="onLongPressHistory(h)"
            >
              <text class="history-tag-text">
                {{ h }}
              </text>
            </view>
          </view>
        </template>
        <view v-else class="hero-hint">
          输入关键词搜索有声书（懒人听书 + Apple Podcasts + 本地订阅）
        </view>
      </view>

      <!-- 结果态 -->
      <template v-else>
        <view v-if="searchLoading && !lrtsResults.length && !itunesResults.length && !localMatches.length" class="state-text">
          搜索中…
        </view>
        <view v-else-if="searchError" class="state-text state-retry" @tap="runSearch()">
          {{ searchError }}，点击重试
        </view>

        <!-- 本地订阅匹配 -->
        <view v-if="localMatches.length" class="section">
          <view class="section-title-row">
            <text class="section-title">
              你的订阅里
            </text>
            <text class="section-count">
              {{ localMatches.length }}
            </text>
          </view>
          <view class="show-list">
            <view v-for="show in localMatches" :key="show.id" class="show-row" @tap="openSubscribedShow(show)">
              <view class="show-cover" :style="show.cover ? { backgroundImage: `url(${show.cover})` } : {}">
                <wd-icon v-if="!show.cover" name="sound" size="22px" color="var(--zy-text-dim)" />
              </view>
              <view class="show-meta">
                <text class="show-name">
                  {{ show.title }}
                </text>
                <text class="show-sub">
                  {{ show.author || '未知主播' }}
                </text>
              </view>
              <view class="unsub-btn" @tap.stop="onUnsubscribe(show)">
                <wd-icon name="close" size="13px" color="var(--zy-text-dim)" />
              </view>
            </view>
          </view>
        </view>

        <!-- 懒人听书 -->
        <view v-if="lrtsResults.length" class="section">
          <view class="section-title-row">
            <text class="section-title">
              懒人听书
            </text>
            <text class="section-count">
              {{ lrtsResults.length }}
            </text>
          </view>
          <view class="book-grid">
            <view v-for="book in lrtsResults" :key="book.id" class="book-card" @tap="goToLrtsShow(book)">
              <view class="book-cover" :style="book.cover ? { backgroundImage: `url(${book.cover})` } : {}">
                <wd-icon v-if="!book.cover" name="sound" size="30px" color="var(--zy-text-dim)" />
              </view>
              <text class="book-title">
                {{ book.name }}
              </text>
              <text class="book-meta">
                {{ book.author }}{{ book.announcer ? ` · ${book.announcer}` : '' }}
              </text>
            </view>
          </view>
        </view>

        <!-- Apple Podcasts -->
        <view class="section">
          <view class="section-title-row">
            <text class="section-title">
              Apple Podcasts
            </text>
            <text class="section-count">
              {{ itunesResults.length }}
            </text>
          </view>
          <view v-if="itunesResults.length" class="book-grid">
            <view v-for="show in itunesResults" :key="show.id" class="book-card" @tap="openItunesShow(show)">
              <view class="book-cover-wrap">
                <view class="book-cover" :style="show.cover ? { backgroundImage: `url(${show.cover})` } : {}">
                  <wd-icon v-if="!show.cover" name="sound" size="30px" color="var(--zy-text-dim)" />
                </view>
                <view v-if="itunesSubscribed(show)" class="sub-badge">
                  已订阅
                </view>
              </view>
              <text class="book-title">
                {{ show.title }}
              </text>
              <text class="book-meta">
                {{ show.author }}
              </text>
            </view>
          </view>
          <view v-else-if="!searchLoading" class="state-text state-inline">
            未在 Apple Podcasts 找到结果
          </view>
        </view>

        <view v-if="searchEmpty && !searchError" class="state-text">
          未找到结果
        </view>
      </template>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.search-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  overflow: hidden;
}

.search-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 12rpx 24rpx 0;
}

.back-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.search-input-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12rpx;
  height: 68rpx;
  padding: 0 24rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;
}

.search-input {
  flex: 1;
  min-width: 0;
  font-size: 26rpx;
  color: var(--zy-text);
}

.search-placeholder {
  color: var(--zy-text-dim);
}

.clear-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8rpx;
}

.search-go {
  flex-shrink: 0;
  padding: 0 28rpx;
  height: 68rpx;
  display: flex;
  align-items: center;
  background: var(--zy-accent);
  border-radius: 999rpx;

  &:active { opacity: 0.85; }
}

.search-go-text {
  font-size: 26rpx;
  font-weight: 600;
  color: #fff;
}

.results-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}

/* 搜索历史 */
.hero-area {
  padding: 32rpx;
}

.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.history-title {
  font-size: 28rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.history-clear {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 4rpx 8rpx;

  &:active { opacity: 0.6; }
}

.history-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
}

.history-tag {
  padding: 10rpx 26rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;

  &:active { opacity: 0.7; }
}

.history-tag-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.hero-hint {
  padding: 120rpx 32rpx;
  color: var(--zy-text-dim);
  font-size: 25rpx;
  text-align: center;
  line-height: 1.6;
}

/* 结果 section */
.section {
  padding: 28rpx 32rpx 0;
}

.section-title-row {
  display: flex;
  align-items: baseline;
  gap: 12rpx;
  margin-bottom: 20rpx;
}

.section-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.section-count {
  font-size: 21rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  padding: 2rpx 16rpx;
  background: var(--zy-bg-card);
  border-radius: 999rpx;
}

/* 订阅匹配行 */
.show-list {
  display: flex;
  flex-direction: column;
}

.show-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 14rpx 0;

  &:active { opacity: 0.75; }
}

.show-cover {
  width: 88rpx;
  height: 88rpx;
  border-radius: 12rpx;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.show-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.show-name {
  font-size: 27rpx;
  font-weight: 500;
  color: var(--zy-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.show-sub {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.unsub-btn {
  flex-shrink: 0;
  width: 52rpx;
  height: 52rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

/* 书籍网格：auto-fill 列数随屏宽自适应（手机 3 列不变） */
.book-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200rpx, 1fr));
  gap: 28rpx 16rpx;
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

/* 状态 */
.state-inline {
  padding: 24rpx 0;
}

.state-text {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 100rpx 0;
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}

.state-retry {
  &:active { opacity: 0.6; }
}
</style>
