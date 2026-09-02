<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { NInput, NIcon, NTag, NEmpty, NSkeleton } from 'naive-ui'
import { SearchOutline, CloseOutline } from '@vicons/ionicons5'
import {
  crossSourceSearchPage, useMusicSearchHistoryStore,
  getMusicAdapter, resolveMusicSource, searchMvs,
  type MusicSong, type MusicMvItem,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import SongList from '@/components/music/SongList.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'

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
const hasSearched = ref(false)
const resultView = ref<'songs' | 'mvs'>('songs')
const MV_PAGE_SIZE = 30
const mvSource = resolveMusicSource('searchMvs')
const mvResults = ref<MusicMvItem[]>([])
const mvLoading = ref(false)
const mvError = ref(false)
const mvHasMore = ref(false)
const mvLoadingMore = ref(false)
let mvPage = 0
let lastMvKeyword = ''
let songRequestSeq = 0
let mvRequestSeq = 0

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
const mvEmptyText = computed(() => mvError.value ? 'MV 加载失败，请稍后重试' : '未找到相关 MV')

async function doSearch() {
  const request = ++songRequestSeq
  mvRequestSeq++
  const kw = keyword.value.trim()
  if (!kw) {
    results.value = []
    hasMore.value = false
    loading.value = false
    hasSearched.value = false
    mvResults.value = []
    mvError.value = false
    mvHasMore.value = false
    mvLoading.value = false
    lastMvKeyword = ''
    return
  }

  hasSearched.value = true
  loading.value = true
  currentPage = 1
  activeSourceFilter.value = 'all'
  hideVip.value = false
  mvResults.value = []
  mvError.value = false
  mvHasMore.value = false
  mvLoadingMore.value = false
  lastMvKeyword = ''
  try {
    const res = await crossSourceSearchPage(kw, currentPage)
    if (request !== songRequestSeq) return
    results.value = res.songs
    hasMore.value = !res.isEnd
  }
  catch {
    if (request !== songRequestSeq) return
    results.value = []
    hasMore.value = false
  }
  finally {
    if (request === songRequestSeq) loading.value = false
  }

  if (request !== songRequestSeq) return

  if (results.value.length) searchHistory.add(kw)
  if (resultView.value === 'mvs') await loadMvs(true)
}

async function switchResultView(view: 'songs' | 'mvs') {
  if (resultView.value === view) return
  resultView.value = view
  // 主搜索未结束时由 doSearch 统一触发 MV 搜索，避免同一关键词请求两次。
  if (view === 'mvs' && !loading.value) await loadMvs()
}

async function loadMvs(reset = false) {
  const kw = keyword.value.trim()
  if (!kw) return
  if (!reset && mvLoading.value) return
  const request = ++mvRequestSeq
  if (reset || lastMvKeyword !== kw) {
    mvResults.value = []
    mvError.value = false
    mvHasMore.value = false
    mvPage = 0
    lastMvKeyword = kw
  }
  mvLoading.value = true
  try {
    const page = await searchMvs(mvSource, kw, mvPage * MV_PAGE_SIZE, MV_PAGE_SIZE)
    if (request !== mvRequestSeq) return
    mvError.value = false
    if (reset || mvPage === 0) mvResults.value = page.mvs
    else mvResults.value.push(...page.mvs)
    mvHasMore.value = page.hasMore
    mvPage++
    if (page.mvs.length) searchHistory.add(kw)
  }
  catch {
    if (request !== mvRequestSeq) return
    mvError.value = true
    if (!mvResults.value.length) mvHasMore.value = false
    if (!mvResults.value.length) lastMvKeyword = ''
  }
  finally {
    if (request === mvRequestSeq) mvLoading.value = false
  }
}

async function loadMoreMvs() {
  if (!mvHasMore.value || mvLoading.value || mvLoadingMore.value) return
  const kw = keyword.value.trim()
  if (!kw || lastMvKeyword !== kw) return
  const request = ++mvRequestSeq
  mvLoadingMore.value = true
  try {
    const page = await searchMvs(mvSource, kw, mvPage * MV_PAGE_SIZE, MV_PAGE_SIZE)
    if (request !== mvRequestSeq) return
    if (page.mvs.length) {
      mvResults.value.push(...page.mvs)
      mvHasMore.value = page.hasMore
      mvPage++
    }
    else mvHasMore.value = false
  }
  catch { /* 保留结果，可重试 */ }
  finally {
    if (request === mvRequestSeq) mvLoadingMore.value = false
  }
}

async function loadMore() {
  if (!hasMore.value || loadingMore.value || loading.value) return
  const kw = keyword.value.trim()
  if (!kw) return
  const request = ++songRequestSeq
  loadingMore.value = true
  try {
    const next = currentPage + 1
    const res = await crossSourceSearchPage(kw, next)
    if (request !== songRequestSeq) return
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
  finally {
    if (request === songRequestSeq) loadingMore.value = false
  }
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

const showMv = ref(false)
const currentMvSong = ref<MusicSong | null>(null)

function playMv(mv: MusicMvItem) {
  currentMvSong.value = {
    id: mv.id,
    title: mv.name,
    artist: mv.artist,
    album: '',
    cover: mv.cover,
    duration: mv.duration,
    source: mvSource,
    mvId: mv.id,
  }
  showMv.value = true
}
</script>

<template>
  <div class="search-page">
    <PageHeader kicker="跨平台搜索" title="音乐搜索" description="一次搜索，聚合多个音乐平台">
      <template #side>
        <span v-if="hasSearched && !loading && !mvLoading" class="result-count">
          {{ resultView === 'songs' ? results.length : mvResults.length }} 个结果
        </span>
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
    <div v-if="!hasSearched && searchHistory.history.length" class="search-history">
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
    <div v-if="hasSearched && keyword" class="filter-bar">
      <div class="source-filters">
        <button
          class="filter-chip"
          :class="['result-view-chip', 'result-view-chip--songs', { active: resultView === 'songs' }]"
          v-tv-focus
          @click="switchResultView('songs')"
        >单曲 <span class="filter-count">{{ results.length }}</span></button>
        <button
          class="filter-chip"
          :class="['result-view-chip', 'result-view-chip--mvs', { active: resultView === 'mvs' }]"
          v-tv-focus
          @click="switchResultView('mvs')"
        >MV <span class="filter-count">{{ mvResults.length }}</span></button>
      </div>
      <div v-if="resultView === 'songs'" class="song-filters">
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
    </div>

    <!-- 骨架屏 / 空态 / 结果 -->
    <div class="scroll-area">
      <SongList v-if="loading && resultView === 'songs'" :songs="[]" :loading="true" />
      <div v-else-if="(loading || mvLoading) && resultView === 'mvs'" class="card-grid card-grid--mv">
        <div v-for="i in 8" :key="i" class="skeleton-card">
          <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
          <n-skeleton animated text class="sk-line" />
        </div>
      </div>
      <n-empty v-else-if="resultView === 'songs' && !results.length" :description="emptyText" class="empty-area" />
      <div v-else-if="resultView === 'mvs' && !mvResults.length" class="empty-area mv-empty">
        <n-empty :description="mvEmptyText" />
        <button v-if="mvError" class="load-more" v-tv-focus @click="loadMvs(true)">重试</button>
      </div>
      <n-empty v-else-if="resultView === 'songs' && !filteredResults.length" description="当前筛选条件下没有歌曲" class="empty-area" />
      <template v-else>
        <template v-if="resultView === 'songs'">
          <SongList :songs="filteredResults" @play="playSong" @open-collection="openCollection" />
        <div v-if="hasMore" class="load-more-wrap">
          <button class="load-more" v-tv-focus :disabled="loadingMore" @click="loadMore">
            {{ loadingMore ? '加载中…' : '加载更多' }}
          </button>
        </div>
        <div v-else class="no-more">没有更多了</div>
        </template>
        <template v-else>
          <div class="card-grid card-grid--mv">
            <MvCard v-for="mv in mvResults" :key="mv.id" :mv="mv" @play="playMv" />
          </div>
          <div v-if="mvHasMore" class="load-more-wrap">
            <button class="load-more" v-tv-focus :disabled="mvLoadingMore" @click="loadMoreMvs">
              {{ mvLoadingMore ? '加载中…' : '加载更多' }}
            </button>
          </div>
          <div v-else class="no-more">没有更多了</div>
        </template>
      </template>
    </div>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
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
.mv-empty {
  flex-direction: column;
  gap: 14px;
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
.card-grid--mv {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
}
.skeleton-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.sk-cover {
  display: block;
  width: 100%;
  padding-bottom: 56.25%;
  background: var(--skeleton-bg);
}
.sk-line { margin: 10px 12px; }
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
