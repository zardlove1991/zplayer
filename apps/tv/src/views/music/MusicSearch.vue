<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { NInput, NIcon, NTag, NEmpty } from 'naive-ui'
import { SearchOutline, CloseOutline } from '@vicons/ionicons5'
import {
  crossSourceSearchPage, useMusicSearchHistoryStore,
  getMusicAdapter, type MusicSong,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import PageHeader from '@/components/PageHeader.vue'
import SongList from '@/components/music/SongList.vue'

// 从 desktop MusicSearch.vue 移植 TV 版：跨源搜索 + 历史 + 源筛选/隐藏VIP。
// NInfiniteScroll 改「加载更多」按钮（TV 无滚轮）；全部控件焦点化。
defineOptions({ name: 'MusicSearch' })

const player = useMusicPlayer()
const router = useRouter()
const searchHistory = useMusicSearchHistoryStore()
const keyword = ref('')
const results = ref<MusicSong[]>([])
const loading = ref(false)
const hasMore = ref(false)
const loadingMore = ref(false)
let currentPage = 1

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
const emptyText = computed(() => keyword.value.trim() ? '未找到结果？换个关键词试试' : '输入关键词开始搜索')

async function doSearch() {
  const kw = keyword.value.trim()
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

  if (results.value.length) searchHistory.add(kw)
}

async function loadMore() {
  if (!hasMore.value || loadingMore.value || loading.value) return
  const kw = keyword.value.trim()
  if (!kw) return
  loadingMore.value = true
  try {
    const next = currentPage + 1
    const res = await crossSourceSearchPage(kw, next)
    const seen = new Set(results.value.map(s => `${s.source}:${s.id}`))
    let added = 0
    for (const s of res.songs) {
      const key = `${s.source}:${s.id}`
      if (!seen.has(key)) { seen.add(key); results.value.push(s); added++ }
    }
    hasMore.value = !res.isEnd
    if (added === 0) hasMore.value = false
    currentPage = next
  }
  catch { /* 失败静默，可重试 */ }
  finally { loadingMore.value = false }
}

function searchHistoryItem(kw: string) {
  keyword.value = kw
  doSearch()
}

function removeHistoryItem(kw: string) {
  searchHistory.remove(kw)
}

function playSong(song: MusicSong) {
  player.playSong(song, filteredResults.value)
}

function openCollection(song: MusicSong) {
  router.push({
    path: '/music/collection',
    query: {
      bvid: song.id,
      title: song.title,
      artist: song.artist,
      cover: song.cover,
    },
  })
}
</script>

<template>
  <div class="search-page">
    <PageHeader kicker="跨平台搜索" title="音乐搜索" description="一次搜索，聚合多个音乐平台">
      <template #side>
        <span v-if="!loading && results.length" class="result-count">{{ results.length }} 个结果</span>
      </template>
    </PageHeader>

    <n-input
      v-model:value="keyword"
      v-tv-focus
      placeholder="搜索歌曲、歌手、专辑"
      size="large"
      round
      clearable
      class="search-input"
      @keyup.enter="doSearch()"
    >
      <template #prefix><n-icon><SearchOutline /></n-icon></template>
    </n-input>

    <!-- 搜索历史 -->
    <div v-if="!loading && !results.length && searchHistory.history.length" class="search-history">
      <span class="history-label">搜索历史</span>
      <div class="history-tags">
        <n-tag
          v-for="kw in searchHistory.history"
          :key="kw"
          size="small"
          round
          checkable
          class="history-tag"
          v-tv-focus
          @click="searchHistoryItem(kw)"
        >
          {{ kw }}
          <n-icon size="12" class="history-close" v-tv-focus @click.stop="removeHistoryItem(kw)"><CloseOutline /></n-icon>
        </n-tag>
      </div>
    </div>

    <!-- 筛选 chip -->
    <div v-if="!loading && results.length" class="filter-bar">
      <div class="source-filters">
        <button
          v-for="f in sourceFilters"
          :key="f.key"
          class="filter-chip"
          v-tv-focus
          :class="{ active: activeSourceFilter === f.key }"
          @click="activeSourceFilter = f.key"
        >{{ f.label }} <span class="filter-count">{{ f.count }}</span></button>
      </div>
      <button class="filter-chip" v-tv-focus :class="{ active: hideVip }" @click="hideVip = !hideVip">
        隐藏 VIP
      </button>
    </div>

    <!-- 骨架屏 / 空态 / 结果 -->
    <div class="scroll-area">
      <SongList v-if="loading" :songs="[]" :loading="true" />
      <n-empty v-else-if="!results.length" :description="emptyText" class="empty-area" />
      <n-empty v-else-if="!filteredResults.length" description="当前筛选条件下没有歌曲" class="empty-area" />
      <template v-else>
        <SongList :songs="filteredResults" @play="playSong" @open-collection="openCollection" />
        <div v-if="hasMore" class="load-more-wrap">
          <button class="load-more" v-tv-focus :disabled="loadingMore" @click="loadMore">
            {{ loadingMore ? '加载中…' : '加载更多' }}
          </button>
        </div>
        <div v-else class="no-more">没有更多了</div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.search-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px 26px;
  box-sizing: border-box;
}
.search-input { max-width: 640px; margin: 4px 0 16px; flex-shrink: 0; }

.search-history { max-width: 640px; margin-bottom: 20px; flex-shrink: 0; }
.history-label { font-size: 12px; color: var(--text-muted); margin-bottom: 8px; display: block; }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.history-tag { cursor: pointer; }

.filter-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; flex-shrink: 0; }
.source-filters { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-chip {
  background: none; border: 1px solid var(--border); cursor: pointer;
  padding: 5px 12px; border-radius: 999px; font-size: 12px;
  color: var(--text-muted); transition: all 0.12s; white-space: nowrap;
}
.filter-chip:hover, .filter-chip.tv-focused { border-color: var(--border-hover); color: var(--text-primary); }
.filter-chip.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); }
.filter-count { opacity: 0.6; font-variant-numeric: tabular-nums; }

.scroll-area {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.empty-area {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 64px 0;
}
.load-more-wrap { display: flex; justify-content: center; padding: 14px 0; }
.load-more {
  padding: 10px 32px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--accent);
  font-size: 13px;
  cursor: pointer;
}
.load-more:hover, .load-more.tv-focused { border-color: var(--accent); }
.load-more:disabled { opacity: 0.6; cursor: default; }
.no-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px 0 20px;
  font-size: 12px;
  color: var(--text-muted);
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
