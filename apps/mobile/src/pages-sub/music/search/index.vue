<script setup lang="ts">
import type { MusicMvItem, MusicSong, MusicSuggestion } from '@zplayer/shared/music'
import { getMusicAdapter, resolveMusicSource, searchMvs, useMusicSearchHistoryStore, useSearchSuggest } from '@zplayer/shared/music'
import MvCard from '@/components/music/MvCard.vue'
import MvGridSkeleton from '@/components/music/MvGridSkeleton.vue'
import SongItem from '@/components/music/SongItem.vue'
import PlaylistPickSheet from '@/components/music/PlaylistPickSheet.vue'
import SongRowSkeleton from '@/components/music/SongRowSkeleton.vue'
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

// 加入歌单页面级弹层（SongItem 行内 fixed 弹层在部分上下文会偏出屏幕，统一由页面根承接）
const pickerSong = ref<MusicSong | null>(null)

const keyword = ref('')
const results = ref<MusicSong[]>([])
const loading = ref(false)

// ── 搜索联想（netease suggest/web；防抖/gen 守卫在 shared useSearchSuggest）──
const neteaseAdapter = getMusicAdapter('netease')
const { suggestions, loading: suggestLoading, onInput: onSuggestInput, dismiss: dismissSuggest } = useSearchSuggest(
  kw => neteaseAdapter?.searchSuggest ? neteaseAdapter.searchSuggest(kw) : Promise.resolve([]),
)

/** 输入态 = 有关键词但尚未提交搜索（默认态/结果态之外的第三态） */
const hasSearched = ref(false)
const suggesting = computed(() => !!keyword.value.trim() && !hasSearched.value)

const KIND_LABEL: Record<MusicSuggestion['kind'], string> = {
  song: '单曲',
  artist: '歌手',
  album: '专辑',
  playlist: '歌单',
}

/** 联想项点击：单曲→以歌名发起搜索；歌手/歌单→跳详情页；专辑→降级搜索 */
function onSuggestTap(s: MusicSuggestion) {
  dismissSuggest()
  if (s.kind === 'song') {
    doSearch(s.name)
    return
  }
  if (s.kind === 'artist') {
    uni.navigateTo({ url: `/pages-sub/music/artist/index?id=${s.id}` })
    return
  }
  if (s.kind === 'playlist') {
    uni.navigateTo({ url: `/pages-sub/music/playlist/index?id=${s.id}` })
    return
  }
  doSearch(s.name)
}
const hasMore = ref(false)
let currentPage = 1

// ── MV 结果视图（netease type=1004；与单曲共用关键词，切换时懒加载） ──
const resultView = ref<'songs' | 'mvs'>('songs')
const MV_PAGE_SIZE = 30
const mvResults = ref<MusicMvItem[]>([])
const mvLoading = ref(false)
const mvHasMore = ref(false)
let mvPage = 1

async function loadMvs(word: string, page: number) {
  if (page === 1) mvLoading.value = true
  try {
    const res = await searchMvs(resolveMusicSource('searchMvs'), word, (page - 1) * MV_PAGE_SIZE, MV_PAGE_SIZE)
    if (page === 1) mvResults.value = res.mvs
    else mvResults.value.push(...res.mvs)
    mvHasMore.value = res.hasMore
  }
  catch {
    if (page === 1) mvResults.value = []
    else mvHasMore.value = false
  }
  finally {
    mvLoading.value = false
  }
}

function switchResultView(view: 'songs' | 'mvs') {
  if (resultView.value === view) return
  resultView.value = view
  // 首次切到 MV 视图且尚无该关键词的结果时拉一次
  if (view === 'mvs' && keyword.value.trim() && !mvResults.value.length && !mvHasMore.value) {
    mvPage = 1
    void loadMvs(keyword.value.trim(), 1)
  }
}

function loadMoreMvs() {
  const word = keyword.value.trim()
  if (!word || mvLoading.value || !mvHasMore.value) return
  mvPage++
  void loadMvs(word, mvPage)
}

function onMvPlay(mv: MusicMvItem) {
  uni.navigateTo({
    url: `/pages-sub/music-mv/index?mvId=${encodeURIComponent(mv.id)}&title=${encodeURIComponent(mv.name)}&artist=${encodeURIComponent(mv.artist)}&cover=${encodeURIComponent(mv.cover)}&source=${encodeURIComponent(resolveMusicSource('searchMvs'))}`,
  })
}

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
  hasSearched.value = true
  dismissSuggest()
  loading.value = true
  currentPage = 1
  mvPage = 1
  try {
    const res = await loadMore(word, currentPage)
    results.value = res.songs
    hasMore.value = !res.isEnd
  }
  finally {
    loading.value = false
  }
  // MV 视图下新搜索同步刷新 MV 结果
  if (resultView.value === 'mvs') void loadMvs(word, 1)
}

async function loadMoreResults() {
  const word = keyword.value.trim()
  if (!word || loading.value || !hasMore.value) return
  loading.value = true
  currentPage++
  try {
    const res = await loadMore(word, currentPage)
    const seen = new Set(results.value.map(s => `${s.source  }:${  s.id}`))
    for (const s of res.songs) {
      const key = `${s.source  }:${  s.id}`
      if (!seen.has(key)) { seen.add(key); results.value.push(s) }
    }
    hasMore.value = !res.isEnd
  }
  finally { loading.value = false }
}

function onInput(e: { detail: { value: string } }) {
  keyword.value = e.detail.value
  // 再次输入即回到联想态（与 desktop 同语义，审查 F4：否则联想只对首次搜索生效）
  if (keyword.value.trim())
    hasSearched.value = false
  // 清空关键词：重置为默认态（历史 + 热门）
  if (!keyword.value) {
    results.value = []
    mvResults.value = []
    loading.value = false
    mvLoading.value = false
    resultView.value = 'songs'
    hasSearched.value = false
    dismissSuggest()
    return
  }
  onSuggestInput(e.detail.value)
}

function onConfirm() { doSearch() }

function onClearKeyword() {
  keyword.value = ''
  results.value = []
  hasSearched.value = false
  dismissSuggest()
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
          @input="onInput"
          @confirm="onConfirm"
        >
        <view v-if="keyword" class="clear-btn" @tap="onClearKeyword">
          <wd-icon name="close-fill" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

    <!-- 输入态：联想（对齐 mygo：第一项固定「搜索 'q'」，其后按网易权重序） -->
    <scroll-view v-if="suggesting" scroll-y class="suggest-panel">
      <view class="suggest-item" @tap="doSearch(keyword)">
        <text class="suggest-main">搜索“{{ keyword.trim() }}”</text>
      </view>
      <view v-if="suggestLoading" class="suggest-item suggest-muted">正在联想…</view>
      <view
        v-for="s in suggestions"
        :key="s.kind + s.id"
        class="suggest-item"
        @tap="onSuggestTap(s)"
      >
        <text class="suggest-main">{{ s.name }}</text>
        <text v-if="s.detail" class="suggest-sub">{{ s.detail }}</text>
        <text class="suggest-kind">{{ KIND_LABEL[s.kind] }}</text>
      </view>
      <view v-if="!suggestLoading && !suggestions.length" class="suggest-item suggest-muted">暂无联想</view>
    </scroll-view>

    <!-- 搜索结果 -->
    <scroll-view v-else-if="keyword && hasSearched" scroll-y class="results-scroll">
      <!-- 结果类型切换（单曲 / MV） -->
      <view v-if="!loading && (results.length || mvResults.length)" class="view-toggle">
        <view class="view-chip" :class="{ active: resultView === 'songs' }" @tap="switchResultView('songs')">
          <text class="view-chip-text">
            单曲
          </text>
        </view>
        <view class="view-chip" :class="{ active: resultView === 'mvs' }" @tap="switchResultView('mvs')">
          <text class="view-chip-text">
            MV
          </text>
        </view>
      </view>

      <!-- 加载骨架（仅首屏无结果时整屏骨架；分页时保留列表 + 行内提示。
           MV 首拉走 mvLoading——之前会误显示「没有找到相关 MV」空态文案） -->
      <template v-if="resultView === 'songs' && loading && !results.length">
        <view class="results-list">
          <SongRowSkeleton v-for="i in 8" :key="i" />
        </view>
      </template>
      <template v-else-if="resultView === 'mvs' && (loading || mvLoading) && !mvResults.length">
        <view class="mv-skel-wrap">
          <MvGridSkeleton />
        </view>
      </template>
      <view v-else-if="resultView === 'songs' && !results.length" class="state-text">
        没有匹配结果
      </view>
      <view v-else-if="resultView === 'mvs' && !mvResults.length" class="state-text">
        没有找到相关 MV
      </view>

      <!-- 单曲结果 -->
      <template v-else-if="resultView === 'songs'">
        <view class="results-list">
          <SongItem
            v-for="song in results"
            :key="`${song.source}-${song.id}`"
            :song="song"
            :playlist="results"
            @add="pickerSong = $event"
          />
        </view>
        <view v-if="loading" class="load-more">
          <text class="load-more-text">
            加载中…
          </text>
        </view>
        <view v-else-if="hasMore" class="load-more" @tap="loadMoreResults">
          <text class="load-more-text">
            加载更多
          </text>
        </view>
      </template>

      <!-- MV 结果网格 -->
      <template v-else>
        <view class="mv-grid">
          <MvCard v-for="mv in mvResults" :key="mv.id" :mv="mv" @play="onMvPlay" />
        </view>
        <view v-if="mvLoading" class="load-more">
          <text class="load-more-text">
            加载中…
          </text>
        </view>
        <view v-else-if="mvHasMore" class="load-more" @tap="loadMoreMvs">
          <text class="load-more-text">
            加载更多
          </text>
        </view>
      </template>
    </scroll-view>

    <!-- 默认态：历史 + 热门 -->
    <scroll-view v-else scroll-y class="default-scroll">
      <view v-if="historyStore.history.length" class="section">
        <view class="section-head">
          <text class="section-title">
            搜索历史
          </text>
          <view class="clear-link" @tap="onClearHistory">
            <wd-icon name="close-fill" size="14px" color="var(--zy-text-dim)" />
            <text class="clear-link-text">
              清空
            </text>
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
            <text class="chip-text">
              {{ kw }}
            </text>
          </view>
        </view>
      </view>

      <view class="section">
        <text class="section-title">
          热门搜索
        </text>
        <view class="chip-grid">
          <view
            v-for="kw in HOT_KEYWORDS"
            :key="kw"
            class="chip"
            @tap="doSearch(kw)"
          >
            <text class="chip-text">
              {{ kw }}
            </text>
          </view>
        </view>
      </view>
    </scroll-view>
  </view>

  <PlaylistPickSheet :song="pickerSong" @close="pickerSong = null" />
</template>

<style lang="scss" scoped>
.search-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  overflow: hidden;
}

/* ── 搜索联想面板（输入态） ── */
.suggest-panel {
  flex: 1;
  min-height: 0;
  padding: 8rpx 0;
}

.suggest-item {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 20rpx 24rpx;

  &:active { opacity: 0.6; }
}

.suggest-main {
  flex: 1;
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggest-sub {
  flex-shrink: 1;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggest-kind {
  flex-shrink: 0;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  border: 1rpx solid var(--zy-border);
  border-radius: 6rpx;
  padding: 2rpx 8rpx;
}

.suggest-muted {
  color: var(--zy-text-dim);
  font-size: 26rpx;
}

.search-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 12rpx 24rpx 16rpx;
  background: var(--zy-bg);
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

.search-input {
  flex: 1;
  font-size: 28rpx;
  color: var(--zy-text);
  background: transparent;
  height: 100%;
}

.search-placeholder {
  color: var(--zy-text-dim);
  font-size: 28rpx;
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

/* 滚动区域 */
.results-scroll,
.default-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}

.results-list {
  padding: 8rpx 0 32rpx;
}

/* 结果类型切换 */
.view-toggle {
  display: flex;
  gap: 16rpx;
  padding: 16rpx 32rpx 8rpx;
}

.view-chip {
  padding: 10rpx 32rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;

  &.active {
    background: var(--zy-accent);
    border-color: var(--zy-accent);
  }

  &:active { opacity: 0.7; }
}

.view-chip-text {
  font-size: 26rpx;
  color: var(--zy-text);

  .view-chip.active & { color: #fff; font-weight: 600; }
}

/* MV 网格：auto-fill 列数随屏宽自适应（手机 2 列不变） */
.mv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300rpx, 1fr));
  gap: 24rpx 16rpx;
  padding: 16rpx 32rpx 32rpx;
}

/* Section：统一水平 padding，让标题/清空/chip 都在同一对齐线上 */
.section {
  padding: 32rpx 32rpx 16rpx;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.section-title {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 0.5rpx;
  display: block;
}

.clear-link {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 12rpx;
  border-radius: 24rpx;

  &:active { opacity: 0.6; }
}

.clear-link-text {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

/* Chip 网格：换行布局 */
.chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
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

.chip-text {
  font-size: 26rpx;
  color: var(--zy-text);
  white-space: nowrap;
  max-width: 320rpx;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* MV 骨架上下留白（对齐真实 mv-grid 的 padding） */
.mv-skel-wrap {
  padding: 16rpx 0 32rpx;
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
