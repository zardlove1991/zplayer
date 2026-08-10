<script setup lang="ts">
import SongItem from '@/components/music/SongItem.vue'
import { useMusicSearchHistoryStore } from '@zplayer/shared/music'
import type { MusicSong } from '@zplayer/shared/music'
import { scheduleDataSync } from '@/utils/webdav'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const historyStore = useMusicSearchHistoryStore()
const { loadMore } = useMusic()
const { statusBarHeight } = useStatusBar()

const keyword = ref('')
const results = ref<MusicSong[]>([])
const loading = ref(false)
const hasMore = ref(false)
let currentPage = 1

/** 兜底热门词：与项目目标用户（华语听众）匹配，命中搜索无结果时引导用户 */
const HOT_KEYWORDS = [
  '周杰伦', '林俊杰', '陈奕迅', '薛之谦',
  '邓紫棋', '华语金曲', '民谣', '治愈系',
  '健身', '助眠', '古风', '日韩',
]

function goBack() { uni.navigateBack({ delta: 1 }) }

async function doSearch(kw?: string) {
  const word = (kw ?? keyword.value).trim()
  if (!word) return
  keyword.value = word
  historyStore.add(word)
  scheduleDataSync()
  loading.value = true
  currentPage = 1
  try {
    const res = await loadMore(word, currentPage)
    results.value = res.songs
    hasMore.value = !res.isEnd
  }
  finally {
    loading.value = false
  }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}


async function loadMoreResults() {
  const word = keyword.value.trim()
  if (!word || loading.value || !hasMore.value) return
  loading.value = true
  currentPage++
  try {
    const res = await loadMore(word, currentPage)
    const seen = new Set(results.value.map(s => s.source + ':' + s.id))
    for (const s of res.songs) {
      const key = s.source + ':' + s.id
      if (!seen.has(key)) { seen.add(key); results.value.push(s) }
    }
    hasMore.value = !res.isEnd
  }
  finally { loading.value = false }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

function onInput(e: { detail: { value: string } }) {
  keyword.value = e.detail.value
  // 清空关键词：重置为默认态（历史 + 热门）
  if (!keyword.value) {
    results.value = []
    loading.value = false
  }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

function onConfirm() { doSearch() }

function onClearKeyword() {
  keyword.value = ''
  results.value = []
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

function onClearHistory() {
  uni.showModal({
    title: '确认',
    content: '清空全部搜索历史？',
    success: (r) => {
      if (r.confirm) {
        historyStore.clear()
        scheduleDataSync()
      }
    },
  })
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

function onLongPressHistory(kw: string) {
  uni.showActionSheet({
    itemList: ['删除'],
    success: (r) => {
      if (r.tapIndex === 0) {
        historyStore.remove(kw)
        scheduleDataSync()
      }
    },
  })
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}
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
          placeholder="搜索歌曲、歌手"
          placeholder-class="search-placeholder"
          @confirm="onConfirm"
        />
        <view v-if="keyword" class="clear-btn" @tap="onClearKeyword">
          <wd-icon name="close-fill" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <!-- 搜索结果 -->
    <scroll-view v-if="keyword" scroll-y class="results-scroll">
      <view v-if="loading" class="state-text">搜索中…</view>
      <view v-else-if="!results.length" class="state-text">没有匹配结果</view>
      <view v-else class="results-list">
        <SongItem
          v-for="song in results"
          :key="`${song.source}-${song.id}`"
          :song="song"
          :playlist="results"
        />
      </view>
      <view v-if="hasMore && results.length && !loading" class="load-more" @tap="loadMoreResults">
        <text class="load-more-text">加载更多</text>
      </view>
    </scroll-view>

    <!-- 默认态：历史 + 热门 -->
    <scroll-view v-else scroll-y class="default-scroll">
      <view v-if="historyStore.history.length" class="section">
        <view class="section-head">
          <text class="section-title">搜索历史</text>
          <view class="clear-link" @tap="onClearHistory">
            <wd-icon name="close-fill" size="14px" color="var(--zy-text-dim)" />
            <text class="clear-link-text">清空</text>
          </view>
        </view>
        <view class="chip-grid">
          <view
            v-for="kw in historyStore.history"
            :key="kw"
            class="chip"
            @tap="doSearch(kw)"
            @longpress="onLongPressHistory(kw)"
          >
            <text class="chip-text">{{ kw }}</text>
          </view>
        </view>
      </view>

      <view class="section">
        <text class="section-title">热门搜索</text>
        <view class="chip-grid">
          <view
            v-for="kw in HOT_KEYWORDS"
            :key="kw"
            class="chip"
            @tap="doSearch(kw)"
          >
            <text class="chip-text">{{ kw }}</text>
          </view>
        </view>
      </view>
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
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.search-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 12rpx 24rpx 16rpx;
  background: var(--zy-bg);
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.back-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;

  &:active { opacity: 0.6; }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.search-input-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12rpx;
  height: 72rpx;
  padding: 0 24rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 40rpx;
  transition: border-color 0.2s;

  &:focus-within {
    border-color: var(--zy-accent);
  }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.search-input {
  flex: 1;
  font-size: 28rpx;
  color: var(--zy-text);
  background: transparent;
  height: 100%;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.search-placeholder {
  color: var(--zy-text-dim);
  font-size: 28rpx;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.clear-btn {
  width: 40rpx;
  height: 40rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  flex-shrink: 0;

  &:active { opacity: 0.6; }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

/* 滚动区域 */
.results-scroll,
.default-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.results-list {
  padding: 8rpx 0 32rpx;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

/* Section：统一水平 padding，让标题/清空/chip 都在同一对齐线上 */
.section {
  padding: 32rpx 32rpx 16rpx;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.section-title {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 0.5rpx;
  display: block;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.clear-link {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 12rpx;
  border-radius: 24rpx;

  &:active { opacity: 0.6; }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.clear-link-text {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

/* Chip 网格：换行布局 */
.chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.chip {
  display: inline-flex;
  align-items: center;
  padding: 14rpx 28rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 32rpx;
  transition: all 0.2s;

  &:active {
    background: var(--zy-bg-card-hover);
    transform: scale(0.97);
  }
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

.chip-text {
  font-size: 26rpx;
  color: var(--zy-text);
  white-space: nowrap;
  max-width: 320rpx;
  overflow: hidden;
  text-overflow: ellipsis;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}

/* 状态文本 */
.state-text {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 200rpx 0;
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}
.load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 30rpx 0;
}
.load-more-text {
  font-size: 26rpx;
  color: var(--zy-accent);
}
</style>
