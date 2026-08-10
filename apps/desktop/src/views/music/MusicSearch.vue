<script setup lang="ts">
import { ref, computed } from 'vue'
import { NInput, NIcon, NButton, NTag } from 'naive-ui'
import { SearchOutline, CloseOutline } from '@vicons/ionicons5'
import {
  crossSourceSearchPage, useMusicFavoriteStore, useMusicSearchHistoryStore,
  getMusicAdapter, type MusicSong,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import MusicSongList from '@/components/music/MusicSongList.vue'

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

async function doSearch(kwOverride?: string) {
  const kw = (kwOverride ?? keyword.value).trim()
  if (kwOverride) keyword.value = kwOverride
  if (!kw) { results.value = []; hasMore.value = false; return }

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

async function loadMore() {
  const kw = keyword.value.trim()
  if (!kw || loading.value || !hasMore.value) return
  loading.value = true
  currentPage++
  try {
    const res = await crossSourceSearchPage(kw, currentPage)
    const seen = new Set(results.value.map(s => `${s.source}:${s.id}`))
    for (const s of res.songs) {
      const key = `${s.source}:${s.id}`
      if (!seen.has(key)) { seen.add(key); results.value.push(s) }
    }
    hasMore.value = !res.isEnd
  }
  catch { /* 保留已有结果 */ }
  finally { loading.value = false }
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
  <div class="search-page">
    <header class="search-header">
      <div class="search-header-copy">
        <span class="search-kicker">跨平台搜索</span>
        <span class="search-sep">/</span>
        <h1 class="page-title">音乐搜索</h1>
        <span class="search-sep search-sep-dot">·</span>
        <p class="search-desc">一次搜索，聚合多个音乐平台</p>
      </div>
      <span v-if="results.length" class="result-count">{{ results.length }} 个结果</span>
    </header>
    <n-input
      v-model:value="keyword"
      placeholder="搜索歌曲、歌手、专辑"
      size="large"
      round
      clearable
      class="search-input"
      @input="onInput"
      @keyup.enter="doSearch()"
    >
      <template #prefix><n-icon><SearchOutline /></n-icon></template>
    </n-input>

    <!-- P0-1: 搜索历史 -->
    <div v-if="!results.length && searchHistory.history.length" class="search-history">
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
    <div v-if="results.length" class="filter-bar">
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

    <MusicSongList
      :songs="filteredResults"
      :loading="loading"
      :empty-text="keyword.trim() ? '未找到结果' : '输入关键词开始搜索'"
      @play="playSong"
      @toggle-favorite="toggleFavorite"
    />
    <div v-if="hasMore && results.length" class="load-more-row">
      <n-button :loading="loading" @click="loadMore" secondary>
        加载更多
      </n-button>
    </div>
  </div>
</template>

<style scoped>
.search-page { padding: 24px 28px 32px; }
.search-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}
.search-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.search-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.search-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0;
}
.search-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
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
.search-input { max-width: 640px; margin-bottom: 16px; }

/* 搜索历史 */
.search-history { max-width: 640px; margin-bottom: 20px; }
.history-label { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; display: block; }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.history-tag { cursor: pointer; }
.history-close { margin-left: 4px; opacity: 0.4; transition: opacity 0.12s; }
.history-close:hover { opacity: 1; }

/* 筛选 chip */
.filter-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.source-filters { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-chip {
  background: none; border: 1px solid var(--border); cursor: pointer;
  padding: 4px 10px; border-radius: 999px; font-size: 12px;
  color: var(--text-muted); transition: all 0.12s; white-space: nowrap;
}
.filter-chip:hover { border-color: var(--border-hover); color: var(--text-primary); }
.filter-chip.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); }
.filter-count { opacity: 0.6; font-variant-numeric: tabular-nums; }

.load-more-row { display: flex; justify-content: center; padding: 20px 0; }
</style>
