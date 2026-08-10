<script setup lang="ts">
import { ref, computed } from 'vue'
import { NInput, NIcon, NTag, NEmpty, NSkeleton, NInfiniteScroll } from 'naive-ui'
import { SearchOutline, CloseOutline } from '@vicons/ionicons5'
import {
  crossSourceSearchPage, useMusicFavoriteStore, useMusicSearchHistoryStore,
  getMusicAdapter, type MusicSong,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import PageHeader from '@/components/PageHeader.vue'
import MusicSongList from '@/components/music/MusicSongList.vue'

defineOptions({ name: 'MusicSearch' })

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const searchHistory = useMusicSearchHistoryStore()
const keyword = ref('')
const results = ref<MusicSong[]>([])
const loading = ref(false)
const hasMore = ref(false)
let currentPage = 1
let debounceTimer: ReturnType<typeof setTimeout> | null = null

// P1-2: 筛选
const activeSourceFilter = ref<string>('all')
const hideVip = ref(false)
const sourceFilters = computed(() => {
  const sources = new Set(results.value.map(s => s.source))
  const list = [{ key: 'all', label: '全部', count: results.value.length }]
  for (const src of sources) {
    list.push({ key: src, label: getMusicAdapter(src)?.getDisplayName() || src, count: results.value.filter(s => s.source === src).length })
  }
  return list
})
const filteredResults = computed(() => {
  let list = results.value
  if (activeSourceFilter.value !== 'all')
    list = list.filter(s => s.source === activeSourceFilter.value)
  if (hideVip.value)
    list = list.filter(s => !s.vip)
  return list
})
const emptyText = computed(() => keyword.value.trim() ? '未找到结果？' : '输入关键词开始搜索')

async function doSearch(kwOverride?: string) {
  const kw = (kwOverride ?? keyword.value).trim()
  if (kwOverride) keyword.value = kwOverride
  if (!kw) { results.value = []; hasMore.value = false; loading.value = false; return }

  loading.value = true
  currentPage = 1
  activeSourceFilter.value = 'all'
  hideVip.value = false
  try {
    const res = await crossSourceSearchPage(kw, currentPage)
    results.value = res.songs
    hasMore.value = !res.isEnd
  }
  catch { results.value = []; hasMore.value = false }
  finally { loading.value = false }

  // P0-1: 记录搜索历史
  if (results.value.length) searchHistory.add(kw)
}

// 无限滚动加载下一页（naive-ui NInfiniteScroll 的 @load 需返回 Promise，与首页 Home.vue 一致）
async function handleLoad() {
  if (!hasMore.value) return Promise.reject()
  if (loading.value) return Promise.resolve()
  const kw = keyword.value.trim()
  if (!kw) return Promise.reject()
  const next = currentPage + 1
  try {
    const res = await crossSourceSearchPage(kw, next)
    const seen = new Set(results.value.map(s => `${s.source}:${s.id}`))
    let added = 0
    for (const s of res.songs) {
      const key = `${s.source}:${s.id}`
      if (!seen.has(key)) { seen.add(key); results.value.push(s); added++ }
    }
    hasMore.value = !res.isEnd
    // 防呆：翻页 0 新增且源未声明结束 → 视为已到底，避免滚动空转
    if (added === 0) hasMore.value = false
    currentPage = next
    return Promise.resolve()
  }
  catch { return Promise.reject() }
}

function onInput() {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => doSearch(), 400)
}

function searchHistoryItem(kw: string) {
  keyword.value = kw
  doSearch(kw)
}

function removeHistoryItem(kw: string) {
  searchHistory.remove(kw)
}

function playSong(song: MusicSong) {
  player.playSong(song, filteredResults.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}
</script>

<template>
  <div class="search-page -no-drag">
    <!-- 头部固定：与首页一致使用 PageHeader，不参与滚动 -->
    <PageHeader kicker="跨平台搜索" title="音乐搜索" description="一次搜索，聚合多个音乐平台" class="flex-shrink-0">
      <template #side>
        <span v-if="!loading && results.length" class="result-count">{{ results.length }} 个结果</span>
      </template>
    </PageHeader>

    <n-input
      v-model:value="keyword"
      placeholder="搜索歌曲、歌手、专辑"
      size="large"
      round
      clearable
      class="search-input flex-shrink-0"
      @input="onInput"
      @keyup.enter="doSearch()"
    >
      <template #prefix><n-icon><SearchOutline /></n-icon></template>
    </n-input>

    <!-- P0-1: 搜索历史 -->
    <div v-if="!loading && !results.length && searchHistory.history.length" class="search-history flex-shrink-0">
      <span class="history-label">搜索历史</span>
      <div class="history-tags">
        <n-tag
          v-for="kw in searchHistory.history"
          :key="kw"
          size="small"
          round
          checkable
          class="history-tag"
          @click="searchHistoryItem(kw)"
        >
          {{ kw }}
          <n-icon size="12" class="history-close" @click.stop="removeHistoryItem(kw)"><CloseOutline /></n-icon>
        </n-tag>
      </div>
    </div>

    <!-- P1-2: 筛选 chip -->
    <div v-if="!loading && results.length" class="filter-bar flex-shrink-0">
      <div class="source-filters">
        <button
          v-for="f in sourceFilters"
          :key="f.key"
          class="filter-chip"
          :class="{ active: activeSourceFilter === f.key }"
          @click="activeSourceFilter = f.key"
        >{{ f.label }} <span class="filter-count">{{ f.count }}</span></button>
      </div>
      <button class="filter-chip" :class="{ active: hideVip }" @click="hideVip = !hideVip">
        隐藏 VIP
      </button>
    </div>

    <!-- 首屏骨架屏 -->
    <div v-if="loading" class="scroll-area">
      <MusicSongList :songs="[]" :loading="true" :empty-text="emptyText" />
    </div>

    <!-- 空结果 -->
    <n-empty v-else-if="!results.length" :description="emptyText" class="empty-area" />

    <!-- 筛选后为空（结果非空但被过滤掉） -->
    <div v-else-if="!filteredResults.length" class="scroll-area empty-area">
      <n-empty description="当前筛选条件下没有歌曲" />
    </div>

    <!-- 无限滚动结果列表（n-infinite-scroll 内部自带滚动容器，滚动到底自动加载，与首页一致） -->
    <n-infinite-scroll v-else class="scroll-area" :distance="300" @load="handleLoad">
      <MusicSongList
        :songs="filteredResults"
        :empty-text="emptyText"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
      />
      <div v-if="!hasMore" class="no-more">没有更多了</div>

      <!-- 加载更多骨架屏 -->
      <template #loading>
        <div class="loading-more">
          <n-skeleton v-for="i in 4" :key="i" animated height="44" :sharp="false" />
        </div>
      </template>
    </n-infinite-scroll>
  </div>
</template>

<style scoped>
.search-page {
  /* 纯 CSS 固定头部：不依赖 Tailwind（仓库未接入 Tailwind，工具类不会生成） */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 24px 28px 0;
}

.search-input { max-width: 640px; margin-bottom: 16px; flex-shrink: 0; }

/* 搜索历史 */
.search-history { max-width: 640px; margin-bottom: 20px; flex-shrink: 0; }
.history-label { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; display: block; }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.history-tag { cursor: pointer; }
.history-close { margin-left: 4px; opacity: 0.4; transition: opacity 0.12s; }
.history-close:hover { opacity: 1; }

/* 筛选 chip */
.filter-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; flex-shrink: 0; }
.source-filters { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-chip {
  background: none; border: 1px solid var(--border); cursor: pointer;
  padding: 4px 10px; border-radius: 999px; font-size: 12px;
  color: var(--text-muted); transition: all 0.12s; white-space: nowrap;
}
.filter-chip:hover { border-color: var(--border-hover); color: var(--text-primary); }
.filter-chip.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); }
.filter-count { opacity: 0.6; font-variant-numeric: tabular-nums; }

/* 滚动区（n-infinite-scroll 内部自带 NxScrollbar，只需撑满剩余高度，与 Home.vue 一致） */
.scroll-area {
  flex: 1;
  min-height: 0;
}

/* 空态居中 */
.empty-area {
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 底部状态 */
.no-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px 0 20px;
  font-size: 12px;
  color: var(--text-muted);
}

/* 加载更多骨架屏 */
.loading-more {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 16px 20px;
}
.loading-more :deep(.n-skeleton) {
  background: rgba(255, 255, 255, 0.05);
}

.result-count {
  flex-shrink: 0;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
</style>
