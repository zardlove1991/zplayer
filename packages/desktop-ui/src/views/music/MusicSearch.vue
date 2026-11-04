<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NInput, NIcon, NTag, NEmpty, NSkeleton, NInfiniteScroll } from 'naive-ui'
import { SearchOutline, CloseOutline } from '@vicons/ionicons5'
import {
  crossSourceSearchPage, useMusicFavoriteStore, useMusicSearchHistoryStore,
  getMusicAdapter, searchMvs, resolveMusicSource, useSearchSuggest,
  type MusicSong, type MusicMvItem, type MusicSuggestion,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useInfiniteScrollGrid } from '@/composables/useInfiniteScrollGrid'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'

defineOptions({ name: 'MusicSearch' })

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const searchHistory = useMusicSearchHistoryStore()
const keyword = ref('')
let debounceTimer: ReturnType<typeof setTimeout> | null = null

// ── 搜索联想（netease suggest/web；防抖/gen 守卫在 shared useSearchSuggest）──
const router = useRouter()
const neteaseAdapter = getMusicAdapter('netease')
const { suggestions, loading: suggestLoading, onInput: onSuggestInput, dismiss: dismissSuggest } = useSearchSuggest(
  kw => neteaseAdapter?.searchSuggest ? neteaseAdapter.searchSuggest(kw) : Promise.resolve([]),
)
/** 已提交搜索（联想面板让位结果）；再输入即回联想态 */
const hasSubmitted = ref(false)

const KIND_LABEL: Record<MusicSuggestion['kind'], string> = {
  song: '单曲',
  artist: '歌手',
  album: '专辑',
  playlist: '歌单',
}

/** 联想项点击：单曲→以歌名搜索；歌手/歌单→详情页；专辑→降级搜索 */
function onSuggestTap(s: MusicSuggestion) {
  dismissSuggest()
  if (s.kind === 'song') {
    doSearch(s.name)
    return
  }
  if (s.kind === 'artist') {
    router.push({ path: '/music/artist', query: { id: s.id, name: s.name } })
    return
  }
  if (s.kind === 'playlist') {
    // desktop 暂无歌单详情路由（歌单从 MusicMine/云歌单进），降级为名称搜索
    doSearch(s.name)
    return
  }
  doSearch(s.name)
}

// P1-2: 筛选
const activeSourceFilter = ref<string>('all')
const hideVip = ref(false)

// 结果视图：单曲（跨源聚合）/ MV（netease type=1004）
const resultView = ref<'songs' | 'mvs'>('songs')
const MV_PAGE_SIZE = 30

// 跨源聚合无限滚动（去重由 composable.shouldAppend 兜底，源交叉重复同 key 不会重复添加）
const {
  items: results,
  loading,
  hasMore,
  scrollAreaRef,
  gridRef: songGridRef,
  reload,
  handleLoad,
} = useInfiniteScrollGrid<MusicSong>({
  fetchPage: async (page: number) => {
    const kw = keyword.value.trim()
    if (!kw) return { list: [], hasMore: false }
    const res = await crossSourceSearchPage(kw, page)
    return { list: res.songs, hasMore: !res.isEnd }
  },
  // 去重：跨源聚合搜索的 page=1/page=2 可能返回同 key 的歌曲（多源各取一次）
  shouldAppend: (item, existing) => {
    const key = `${item.source}:${item.id}`
    return !existing.some(s => `${s.source}:${s.id}` === key)
  },
})

const sourceFilters = computed(() => {
  const sources = new Set(results.value.map(s => s.source))
  const list = [{ key: 'all', label: '全部', count: results.value.length }]
  for (const src of sources) {
    list.push({
      key: src,
      label: getMusicAdapter(src)?.getDisplayName() || src,
      count: results.value.filter(s => s.source === src).length,
    })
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

// MV 结果网格（独立无限滚动实例；懒加载——首次切到 MV 视图或 MV 视图下新搜索才拉）
const {
  items: mvResults,
  loading: mvLoading,
  hasMore: mvHasMore,
  scrollAreaRef: mvScrollAreaRef,
  gridRef: mvGridRef,
  reload: mvReload,
  handleLoad: mvHandleLoad,
} = useInfiniteScrollGrid<MusicMvItem>({
  fetchPage: async (page: number) => {
    const kw = keyword.value.trim()
    if (!kw) return { list: [], hasMore: false }
    const res = await searchMvs(resolveMusicSource('searchMvs'), kw, (page - 1) * MV_PAGE_SIZE, MV_PAGE_SIZE)
    return { list: res.mvs, hasMore: res.hasMore }
  },
})
/** MV 网格上次搜索的关键词（切视图时判断是否需要重拉） */
const lastMvKeyword = ref('')

async function switchResultView(view: 'songs' | 'mvs') {
  if (resultView.value === view) return
  resultView.value = view
  if (view === 'mvs') {
    const kw = keyword.value.trim()
    if (kw && kw !== lastMvKeyword.value) {
      lastMvKeyword.value = kw
      await mvReload()
    }
  }
}

async function clearSearchHistory() {
  searchHistory.clear()
  showToast({ title: '搜索历史已清空', icon: 'info' })
}

async function doSearch(kwOverride?: string) {
  const kw = (kwOverride ?? keyword.value).trim()
  if (kwOverride) keyword.value = kwOverride
  if (!kw) {
    // 清空时直接重置（不通过 reload，省一次空请求）
    results.value = []
    hasMore.value = false
    loading.value = false
    mvResults.value = []
    mvHasMore.value = false
    mvLoading.value = false
    lastMvKeyword.value = ''
    hasSubmitted.value = false
    dismissSuggest()
    return
  }
  hasSubmitted.value = true
  dismissSuggest()
  // 每次新搜索都重置筛选条件
  activeSourceFilter.value = 'all'
  hideVip.value = false
  await reload()
  // MV 视图下新搜索同步刷新 MV 网格
  if (resultView.value === 'mvs') {
    lastMvKeyword.value = kw
    await mvReload()
  }
  // P0-1: 记录搜索历史
  if (results.value.length || mvResults.value.length) searchHistory.add(kw)
}

function onInput() {
  // 再次输入即回到联想态（400ms 自动搜索命中后 hasSubmitted 置真、面板让位结果）
  if (keyword.value.trim())
    hasSubmitted.value = false
  onSuggestInput(keyword.value)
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
    source: resolveMusicSource('searchMvs'),
    mvId: mv.id,
  }
  showMv.value = true
}

// activeSourceFilter / hideVip 变化由 filteredResults computed 响应式处理，不需要 reload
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

    <!-- 输入态：联想浮层（对齐 mygo：第一项固定「搜索 'q'」，其后按网易权重序） -->
    <div v-if="keyword.trim() && !hasSubmitted" class="suggest-panel">
      <div class="suggest-item" @click="doSearch(keyword)">
        <span class="suggest-main">搜索“{{ keyword.trim() }}”</span>
      </div>
      <div v-if="suggestLoading" class="suggest-item suggest-muted">正在联想…</div>
      <div
        v-for="s in suggestions"
        :key="s.kind + s.id"
        class="suggest-item"
        @click="onSuggestTap(s)"
      >
        <span class="suggest-main">{{ s.name }}</span>
        <span v-if="s.detail" class="suggest-sub">{{ s.detail }}</span>
        <span class="suggest-kind">{{ KIND_LABEL[s.kind] }}</span>
      </div>
      <div v-if="!suggestLoading && !suggestions.length" class="suggest-item suggest-muted">暂无联想</div>
    </div>

    <!-- P0-1: 搜索历史 -->
    <div v-if="!loading && !results.length && !mvResults.length && searchHistory.history.length" class="search-history flex-shrink-0">
      <div class="history-label-row">
        <span class="history-label">搜索历史</span>
        <button class="history-clear" @click="clearSearchHistory">清空全部</button>
      </div>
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

    <!-- 结果类型切换（单曲 / MV） -->
    <div v-if="!loading && (results.length || mvResults.length)" class="filter-bar flex-shrink-0">
      <div class="source-filters">
        <button class="filter-chip" :class="{ active: resultView === 'songs' }" @click="switchResultView('songs')">
          单曲 <span class="filter-count">{{ results.length }}</span>
        </button>
        <button class="filter-chip" :class="{ active: resultView === 'mvs' }" @click="switchResultView('mvs')">
          MV <span class="filter-count">{{ mvResults.length }}</span>
        </button>
      </div>
      <template v-if="resultView === 'songs'">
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
      </template>
    </div>

    <!-- 首屏骨架屏（按当前视图） -->
    <div v-if="loading && !(resultView === 'songs' ? results.length : mvResults.length)" class="scroll-area">
      <template v-if="resultView === 'songs'">
        <MusicSongList :songs="[]" :loading="true" :empty-text="emptyText" />
      </template>
      <template v-else>
        <div class="card-grid card-grid--mv">
          <div v-for="i in 8" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover sk-cover--wide" />
            <n-skeleton animated text class="sk-line" />
            <n-skeleton animated text class="sk-line sk-line--short" />
          </div>
        </div>
      </template>
    </div>

    <!-- 空结果 -->
    <n-empty
      v-else-if="resultView === 'songs' && !results.length"
      :description="emptyText"
      class="empty-area"
    />
    <n-empty
      v-else-if="resultView === 'mvs' && !mvResults.length"
      description="未找到相关 MV"
      class="empty-area"
    />

    <!-- 筛选后为空（结果非空但被过滤掉） -->
    <div v-else-if="resultView === 'songs' && !filteredResults.length" class="scroll-area empty-area">
      <n-empty description="当前筛选条件下没有歌曲" />
    </div>

    <!-- 单曲无限滚动结果列表（n-infinite-scroll 内部自带滚动容器，滚动到底自动加载，与首页一致） -->
    <n-infinite-scroll v-else-if="resultView === 'songs'" ref="scrollAreaRef" class="scroll-area" :distance="300" @load="handleLoad">
      <div ref="songGridRef">
        <MusicSongList
          :songs="filteredResults"
          :empty-text="emptyText"
          @play="playSong"
          @toggle-favorite="toggleFavorite"
        />
      </div>
      <div v-if="!hasMore" class="no-more">没有更多了</div>

      <!-- 加载更多骨架屏 -->
      <template #loading>
        <div class="loading-more">
          <n-skeleton v-for="i in 4" :key="i" animated height="44" :sharp="false" />
        </div>
      </template>
    </n-infinite-scroll>

    <!-- MV 无限滚动网格 -->
    <n-infinite-scroll v-else ref="mvScrollAreaRef" class="scroll-area" :distance="300" @load="mvHandleLoad">
      <div ref="mvGridRef">
        <div class="card-grid card-grid--mv">
          <MvCard v-for="mv in mvResults" :key="mv.id" :mv="mv" @play="playMv" />
        </div>
      </div>
      <div v-if="!mvHasMore" class="no-more">没有更多了</div>

      <template #loading>
        <div class="loading-more loading-more--mv">
          <n-skeleton v-for="i in 4" :key="i" animated height="0" :sharp="false" class="mv-loading-skeleton" />
        </div>
      </template>
    </n-infinite-scroll>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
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

/* ── 搜索联想浮层（输入态） ── */
.suggest-panel {
  max-width: 640px;
  width: 100%;
  margin-bottom: 16px;
  background: var(--n-color, var(--zy-bg-card, #fff));
  border: 1px solid var(--zy-border, rgba(255,255,255,0.08));
  border-radius: 8px;
  overflow: hidden;
  flex-shrink: 0;
}

.suggest-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  cursor: pointer;
}

.suggest-item:hover {
  background: rgba(128,128,128,0.08);
}

.suggest-main {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggest-sub {
  flex-shrink: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.55;
  font-size: 12px;
}

.suggest-kind {
  flex-shrink: 0;
  font-size: 12px;
  opacity: 0.55;
  border: 1px solid var(--zy-border, rgba(255,255,255,0.08));
  border-radius: 4px;
  padding: 1px 8px;
}

.suggest-muted { opacity: 0.55; }

/* 搜索历史 */
.search-history { max-width: 640px; margin-bottom: 20px; flex-shrink: 0; }
.history-label-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.history-label { font-size: 12px; color: var(--text-muted); display: block; }
.history-clear {
  background: none; border: none; cursor: pointer;
  font-size: 12px; color: var(--text-muted); padding: 2px 6px;
  border-radius: var(--radius-sm);
}
.history-clear:hover { color: var(--text-primary); background: var(--bg-hover); }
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
  background: rgba(255, 255, 255, 0.06);
}

/* MV 网格（与 Music.vue 同款宽卡片网格 + 宽骨架） */
.card-grid--mv { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }
.skeleton-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sk-cover { display: block; width: 100%; padding-bottom: 100%; }
.sk-cover--wide { padding-bottom: 56.25%; }
.sk-line--short { width: 60%; }
.mv-loading-skeleton { border-radius: var(--radius-sm); }
</style>
