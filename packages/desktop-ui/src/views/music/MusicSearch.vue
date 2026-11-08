<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon, NSkeleton, NInfiniteScroll, NEmpty } from 'naive-ui'
import { SearchOutline, CloseOutline, ArrowForward, PlayOutline, DownloadOutline, Checkmark, MusicalNotesOutline } from '@vicons/ionicons5'
import {
  crossSourceSearchPage, useMusicFavoriteStore, useMusicSearchHistoryStore,
  getMusicAdapter, searchMvs, resolveMusicSource, useSearchSuggest, getAllMusicPlatforms,
  type MusicSong, type MusicMvItem, type MusicSuggestion,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useInfiniteScrollGrid } from '@/composables/useInfiniteScrollGrid'
import { scheduleDataSync } from '@/utils/webdav'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'

defineOptions({ name: 'MusicSearch' })

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const searchHistory = useMusicSearchHistoryStore()
const keyword = ref('')
let debounceTimer: ReturnType<typeof setTimeout> | null = null

// ── 顶栏面包屑（topBarNavigation 缝）：首页 / 音乐中心(→/music) / 音乐搜索 ──
// KeepAlive 页：mounted + activated 双写，deactivated/unmount 清除
function syncPageNav() {
  setPageNav({ title: '音乐搜索', midTitle: '音乐中心', midTarget: '/music' })
}
onMounted(syncPageNav)
onActivated(syncPageNav)
onDeactivated(() => clearPageNav())
onBeforeUnmount(() => clearPageNav())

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

/** 联想项点击：单曲→以歌名搜索；歌手→详情页；专辑/歌单→降级名称搜索 */
function onSuggestTap(s: MusicSuggestion) {
  dismissSuggest()
  if (s.kind === 'artist') {
    router.push({ path: '/music/artist', query: { source: 'netease', id: s.id, name: s.name } })
    return
  }
  doSearch(s.name)
}

// ── 已聚合平台数（侧栏/标题右侧状态点；activated 时刷新以跟上插件源变化）──
const platformCount = ref(getAllMusicPlatforms().length)

// ── 相关歌手 / 相关搜索（侧栏；数据 = netease suggest 的 artist/album/playlist 项）──
const bestArtist = shallowRef<{ id: string, name: string } | null>(null)
const relatedSearches = ref<MusicSuggestion[]>([])
/** 侧栏数据对应的关键词（换词重搜时重取） */
const asideForKw = ref('')

async function loadAside(kw: string) {
  if (asideForKw.value === kw) return
  asideForKw.value = kw
  bestArtist.value = null
  relatedSearches.value = []
  try {
    const list = neteaseAdapter?.searchSuggest ? await neteaseAdapter.searchSuggest(kw) : []
    if (asideForKw.value !== kw) return
    const artist = list.find(s => s.kind === 'artist')
    bestArtist.value = artist ? { id: artist.id, name: artist.name } : null
    // 相关搜索 = 专辑/歌单/其他歌手联想（不是伪造的查询串，点击即搜该联想名）
    relatedSearches.value = list
      .filter(s => s.kind !== 'song' && !(artist && s.kind === 'artist' && s.id === artist.id))
      .slice(0, 4)
  }
  catch {
    // 联想失败不阻塞搜索主链路，侧栏保持隐藏
  }
}

/** 相关歌手配图：结果里第一个「歌手名命中」的歌曲封面（不额外发请求） */
const asidePhoto = computed(() => {
  const name = bestArtist.value?.name
  if (!name) return ''
  const hit = results.value.find(s => !!s.artist && (s.artist.includes(name) || name.includes(s.artist)))
  return hit?.cover || ''
})

/** 该歌手在本次结果中的曲目数（侧栏元信息） */
const asideCount = computed(() => {
  const name = bestArtist.value?.name
  if (!name) return 0
  return results.value.filter(s => !!s.artist && (s.artist.includes(name) || name.includes(s.artist))).length
})

function goArtistPage() {
  if (!bestArtist.value) return
  router.push({
    name: 'MusicArtistDetail',
    query: { source: 'netease', id: bestArtist.value.id, name: bestArtist.value.name, avatar: asidePhoto.value },
  })
}

// ── 筛选 ──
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
    bestArtist.value = null
    relatedSearches.value = []
    asideForKw.value = ''
    dismissSuggest()
    return
  }
  hasSubmitted.value = true
  dismissSuggest()
  // 每次新搜索都重置筛选条件
  activeSourceFilter.value = 'all'
  hideVip.value = false
  // 侧栏（相关歌手/相关搜索）按关键词刷新，失败静默
  loadAside(kw)
  await reload()
  // MV 视图下新搜索同步刷新 MV 网格
  if (resultView.value === 'mvs') {
    lastMvKeyword.value = kw
    await mvReload()
  }
  // 记录搜索历史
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

function clearKeyword() {
  keyword.value = ''
  doSearch()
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

function playAll() {
  const first = filteredResults.value[0]
  if (first) playSong(first)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

// 批量下载（MusicSongList 暴露的 batchDownload；页面级防重入 + 按钮态）
const songListRef = ref<InstanceType<typeof MusicSongList> | null>(null)
const pageBatching = ref(false)

async function batchDownloadAll() {
  if (pageBatching.value) return
  pageBatching.value = true
  try {
    await songListRef.value?.batchDownload()
  }
  finally {
    pageBatching.value = false
  }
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
    <!-- 标题行：搜索音乐 + 副标题 + 已聚合平台（设计稿 Search Page Heading） -->
    <div class="page-heading">
      <h1 class="page-heading-title">搜索音乐</h1>
      <p class="page-heading-sub">一次搜索，发现全平台的好声音</p>
      <span class="heading-spacer" aria-hidden="true"></span>
      <div class="heading-summary">
        <span class="summary-dot" aria-hidden="true"></span>
        <span>已聚合 {{ platformCount }} 个平台</span>
      </div>
    </div>

    <!-- 大搜索条（设计稿 Main Search Input）+ 联想下拉 -->
    <div class="search-bar-wrap">
      <div class="search-bar">
        <n-icon class="search-bar-icon" :size="20"><SearchOutline /></n-icon>
        <input
          v-model="keyword"
          type="text"
          class="search-bar-input"
          placeholder="搜索歌曲、歌手、专辑"
          aria-label="搜索歌曲、歌手、专辑"
          @input="onInput"
          @keyup.enter="doSearch()"
        />
        <button v-if="keyword" class="search-clear" aria-label="清空关键词" @click="clearKeyword">
          <n-icon :size="13"><CloseOutline /></n-icon>
        </button>
        <button class="search-submit" :disabled="!keyword.trim()" @click="doSearch()">
          搜索
          <n-icon :size="14"><ArrowForward /></n-icon>
        </button>
      </div>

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
    </div>

    <!-- 搜索历史（未搜索态） -->
    <div v-if="!hasSubmitted && searchHistory.history.length" class="search-history">
      <div class="history-label-row">
        <span class="history-label">搜索历史</span>
        <button class="history-clear" @click="clearSearchHistory">清空全部</button>
      </div>
      <div class="history-tags">
        <button v-for="kw in searchHistory.history" :key="kw" class="history-tag" @click="searchHistoryItem(kw)">
          {{ kw }}
          <span class="history-close" aria-label="删除该历史" @click.stop="removeHistoryItem(kw)">
            <n-icon :size="11"><CloseOutline /></n-icon>
          </span>
        </button>
      </div>
    </div>

    <!-- 结果类型 tabs（设计稿 Result Type Tabs：下划线式，带计数） -->
    <div v-if="hasSubmitted" class="result-tabs">
      <button class="result-tab" :class="{ active: resultView === 'songs' }" @click="switchResultView('songs')">
        <span class="tab-label">单曲 <span class="tab-count">{{ results.length }}</span></span>
        <span class="tab-underline" aria-hidden="true"></span>
      </button>
      <button class="result-tab" :class="{ active: resultView === 'mvs' }" @click="switchResultView('mvs')">
        <span class="tab-label">MV <span class="tab-count">{{ mvResults.length }}</span></span>
        <span class="tab-underline" aria-hidden="true"></span>
      </button>
    </div>

    <!-- 来源筛选 chips + 隐藏 VIP（设计稿 Source Filters） -->
    <div v-if="hasSubmitted && resultView === 'songs' && results.length" class="source-filter-row">
      <div class="source-filters">
        <button
          v-for="f in sourceFilters"
          :key="f.key"
          class="filter-chip"
          :class="{ active: activeSourceFilter === f.key }"
          @click="activeSourceFilter = f.key"
        >{{ f.label }} <span class="filter-count">{{ f.count }}</span></button>
      </div>
      <span class="heading-spacer" aria-hidden="true"></span>
      <button class="vip-toggle" :class="{ checked: hideVip }" @click="hideVip = !hideVip">
        <span class="vip-box" aria-hidden="true">
          <n-icon v-if="hideVip" :size="10"><Checkmark /></n-icon>
        </span>
        隐藏 VIP
      </button>
    </div>

    <!-- 主体：结果面板 + 侧栏（设计稿 Search Results Body） -->
    <div v-if="hasSubmitted" class="results-body">
      <section class="results-panel">
        <!-- 面板头：结果标题 + 查询回显 + 播放全部/全部下载 -->
        <div class="results-panel-head">
          <template v-if="resultView === 'songs'">
            <span class="panel-title">单曲结果</span>
            <span class="panel-sub">“{{ keyword.trim() }}” 共 {{ results.length }} 首</span>
            <span class="head-spacer" aria-hidden="true"></span>
            <button
              class="head-action head-action--text"
              :disabled="!filteredResults.length"
              @click="playAll"
            >
              <n-icon :size="14"><PlayOutline /></n-icon>
              播放全部
            </button>
            <button
              class="head-action head-action--solid"
              :disabled="!filteredResults.length || pageBatching"
              @click="batchDownloadAll"
            >
              <n-icon :size="14"><DownloadOutline /></n-icon>
              {{ pageBatching ? '下载中…' : '全部下载' }}
            </button>
          </template>
          <template v-else>
            <span class="panel-title">MV 结果</span>
            <span class="panel-sub">“{{ keyword.trim() }}” 共 {{ mvResults.length }} 个</span>
            <span v-if="mvLoading" class="panel-sub panel-sub--loading">加载中…</span>
          </template>
        </div>

        <!-- 单曲：跨源聚合无限滚动（MusicSongList bare 嵌入，带来源列） -->
        <n-infinite-scroll v-if="resultView === 'songs'" ref="scrollAreaRef" class="results-scroll" :distance="300" @load="handleLoad">
          <div ref="songGridRef">
            <MusicSongList
              ref="songListRef"
              :songs="filteredResults"
              show-source
              :header-actions="false"
              bare
              :loading="loading && !results.length"
              :empty-text="emptyText"
              @play="playSong"
              @toggle-favorite="toggleFavorite"
            />
          </div>
          <div v-if="!hasMore && results.length" class="no-more">没有更多了</div>

          <!-- 加载更多骨架屏 -->
          <template #loading>
            <div v-if="hasMore" class="loading-more">
              <n-skeleton v-for="i in 4" :key="i" animated height="52" :sharp="false" />
            </div>
          </template>
        </n-infinite-scroll>

        <!-- MV 无限滚动网格 -->
        <n-infinite-scroll v-else ref="mvScrollAreaRef" class="results-scroll" :distance="300" @load="mvHandleLoad">
          <div ref="mvGridRef" class="mv-scroll-inner">
            <div class="card-grid card-grid--mv">
              <MvCard v-for="mv in mvResults" :key="mv.id" :mv="mv" @play="playMv" />
            </div>
            <n-empty v-if="!mvLoading && !mvResults.length" description="未找到相关 MV" class="mv-empty" />
          </div>
          <div v-if="!mvHasMore && mvResults.length" class="no-more">没有更多了</div>

          <template #loading>
            <div v-if="mvHasMore" class="loading-more loading-more--mv">
              <n-skeleton v-for="i in 4" :key="i" animated height="0" :sharp="false" class="mv-loading-skeleton" />
            </div>
          </template>
        </n-infinite-scroll>
      </section>

      <!-- 侧栏：相关歌手 + 相关搜索（设计稿 Search Aside） -->
      <aside v-if="bestArtist || relatedSearches.length" class="search-aside">
        <template v-if="bestArtist">
          <div class="aside-heading">
            <span class="aside-title">相关歌手</span>
            <span class="aside-tag">最佳匹配</span>
          </div>
          <div class="aside-photo" :class="{ 'aside-photo--empty': !asidePhoto }">
            <img v-if="asidePhoto" :src="asidePhoto" :alt="bestArtist.name" loading="lazy" />
            <n-icon v-else :size="40"><MusicalNotesOutline /></n-icon>
          </div>
          <div class="aside-identity">
            <div class="aside-identity-copy">
              <span class="aside-name">{{ bestArtist.name }}</span>
              <span class="aside-desc">网易云联想 · 结果中 {{ asideCount }} 首</span>
            </div>
            <button class="aside-cta" @click="goArtistPage">
              <n-icon :size="12"><ArrowForward /></n-icon>
              查看主页
            </button>
          </div>
        </template>

        <template v-if="relatedSearches.length">
          <div class="aside-heading aside-heading--related">
            <span class="aside-title aside-title--sm">相关搜索</span>
          </div>
          <button v-for="s in relatedSearches" :key="s.kind + s.id" class="rel-item" @click="doSearch(s.name)">
            <n-icon class="rel-icon" :size="13"><SearchOutline /></n-icon>
            <span class="rel-label">{{ s.name }}</span>
            <span v-if="s.detail" class="rel-kind">{{ KIND_LABEL[s.kind] }}</span>
            <n-icon class="rel-arrow" :size="13"><ArrowForward /></n-icon>
          </button>
        </template>
      </aside>
    </div>

    <!-- 初始态：引导搜索 -->
    <div v-else class="initial-state">
      <div class="initial-icon" aria-hidden="true">
        <n-icon :size="30"><SearchOutline /></n-icon>
      </div>
      <p class="initial-title">搜索歌曲、歌手或专辑</p>
      <p class="initial-sub">一次搜索，聚合 {{ platformCount }} 个音乐平台的结果</p>
    </div>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
  </div>
</template>

<style scoped>
.search-page {
  /* 纯 CSS 固定布局：不依赖 Tailwind（仓库未接入 Tailwind，工具类不会生成） */
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 24px 28px 0;
}

/* ── 标题行 ── */
.page-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 18px;
  flex-shrink: 0;
}
.page-heading-title {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: var(--tracking-tighter, -0.02em);
}
.page-heading-sub {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.heading-spacer { flex: 1; min-width: 8px; }
.heading-summary {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.summary-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 6px color-mix(in oklab, var(--accent) 60%, transparent);
}

/* ── 大搜索条 ── */
.search-bar-wrap {
  position: relative;
  flex-shrink: 0;
  margin-bottom: 14px;
}
.search-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 56px;
  padding: 0 8px 0 18px;
  background: var(--bg-surface);
  border: 1px solid color-mix(in oklab, var(--accent) 40%, transparent);
  border-radius: 12px;
  transition: border-color var(--duration-fast, 150ms) var(--ease-out, ease);
}
.search-bar:focus-within { border-color: var(--accent); }
.search-bar-icon { color: var(--accent); flex-shrink: 0; }
.search-bar-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 500;
  font-family: var(--font-body);
}
.search-bar-input::placeholder { color: var(--text-muted); font-weight: 400; }
.search-clear {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 50%;
  background: var(--bg-active);
  color: var(--text-secondary);
  cursor: pointer;
}
.search-clear:hover { color: var(--text-primary); }
.search-submit {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 20px;
  border: 0;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  font-family: var(--font-body);
  cursor: pointer;
  transition: background var(--duration-fast, 150ms);
}
.search-submit:hover:not(:disabled) { background: var(--accent-hover); }
.search-submit:disabled { opacity: 0.45; cursor: not-allowed; }

/* ── 联想下拉（输入态浮层） ── */
.suggest-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 40;
  max-height: 320px;
  overflow-y: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  padding: 6px 0;
}

.suggest-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 16px;
  cursor: pointer;
}

.suggest-item:hover {
  background: var(--bg-hover);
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
  font-size: 11px;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 1px 8px;
}

.suggest-muted { opacity: 0.55; }

/* ── 搜索历史（未搜索态） ── */
.search-history {
  flex-shrink: 0;
  margin-bottom: 18px;
}
.history-label-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.history-label { font-size: 12px; color: var(--text-muted); display: block; }
.history-clear {
  background: none; border: none; cursor: pointer;
  font-size: 12px; color: var(--text-muted); padding: 2px 6px;
  border-radius: var(--radius-sm);
}
.history-clear:hover { color: var(--text-primary); background: var(--bg-hover); }
.history-tags { display: flex; flex-wrap: wrap; gap: 8px; }
.history-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  padding: 4px 8px 4px 12px;
  border-radius: 7px;
  cursor: pointer;
  transition: all var(--duration-fast, 150ms);
}
.history-tag:hover { border-color: var(--border-hover); color: var(--text-primary); }
.history-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  color: var(--text-muted);
}
.history-close:hover { color: var(--text-primary); background: var(--bg-hover); }

/* ── 结果类型 tabs（下划线式） ── */
.result-tabs {
  display: flex;
  align-items: center;
  gap: 24px;
  flex-shrink: 0;
  margin-bottom: 12px;
}
.result-tab {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
.tab-label {
  font-size: 14px;
  color: var(--text-muted);
  white-space: nowrap;
  transition: color var(--duration-fast, 150ms);
}
.result-tab:hover .tab-label { color: var(--text-secondary); }
.result-tab.active .tab-label { color: var(--text-primary); font-weight: 600; }
.tab-count { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.result-tab.active .tab-count { color: var(--text-secondary); }
.tab-underline {
  width: 0;
  height: 2px;
  border-radius: 1px;
  background: var(--accent);
  transition: width var(--duration-base, 250ms) var(--ease-out, ease);
}
.result-tab.active .tab-underline { width: 24px; }

/* ── 来源筛选 chips ── */
.source-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.source-filters { display: flex; gap: 7px; flex-wrap: wrap; }
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: all var(--duration-fast, 150ms);
}
.filter-chip:hover { border-color: var(--border-hover); color: var(--text-primary); }
.filter-chip.active {
  background: var(--accent-bg);
  border-color: color-mix(in oklab, var(--accent) 30%, transparent);
  color: var(--accent);
}
.filter-count { font-size: 11px; opacity: 0.7; font-variant-numeric: tabular-nums; }

.vip-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 0;
  background: none;
  padding: 2px 4px;
  color: var(--text-secondary);
  font-size: 12px;
  font-family: var(--font-body);
  cursor: pointer;
  white-space: nowrap;
}
.vip-toggle:hover { color: var(--text-primary); }
.vip-box {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border: 1px solid var(--border-active);
  border-radius: 4px;
  color: #fff;
  transition: all var(--duration-fast, 150ms);
}
.vip-toggle.checked .vip-box { background: var(--accent); border-color: var(--accent); }

/* ── 主体布局：结果面板 + 侧栏 ── */
.results-body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 24px;
}
.results-panel {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
}
.results-panel-head {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 46px;
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.panel-title { font-size: 15px; font-weight: 700; color: var(--text-primary); white-space: nowrap; }
.panel-sub { font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.panel-sub--loading { color: var(--text-secondary); }
.head-spacer { flex: 1; min-width: 8px; }
.head-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  cursor: pointer;
  font-family: var(--font-body);
  white-space: nowrap;
  border-radius: 7px;
  transition: all var(--duration-fast, 150ms);
}
.head-action:disabled { opacity: 0.4; cursor: not-allowed; }
.head-action--text {
  background: none;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
}
.head-action--text:hover:not(:disabled) { background: var(--accent-bg); }
.head-action--solid {
  height: 30px;
  padding: 0 10px;
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--bg-active);
  border: 1px solid var(--border);
}
.head-action--solid:hover:not(:disabled) { color: var(--text-primary); border-color: var(--border-hover); }

.results-scroll {
  flex: 1;
  min-height: 0;
}

/* ── 侧栏（相关歌手 / 相关搜索） ── */
.search-aside {
  width: 320px;
  flex-shrink: 0;
  border-left: 1px solid var(--border);
  padding-left: 24px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.aside-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.aside-heading--related { margin-top: 4px; }
.aside-title { font-size: 16px; font-weight: 700; color: var(--text-primary); }
.aside-title--sm { font-size: 14px; }
.aside-tag {
  font-size: 11px;
  color: var(--accent);
}
.aside-photo {
  width: 100%;
  aspect-ratio: 2 / 1;
  border-radius: 10px;
  overflow: hidden;
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
}
.aside-photo img { width: 100%; height: 100%; object-fit: cover; display: block; }
.aside-identity {
  display: flex;
  align-items: center;
  gap: 12px;
}
.aside-identity-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aside-name {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aside-desc {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aside-cta {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-body);
  cursor: pointer;
  transition: background var(--duration-fast, 150ms);
}
.aside-cta:hover { background: var(--accent-hover); }

.rel-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 2px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: none;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-family: var(--font-body);
  cursor: pointer;
  text-align: left;
}
.rel-item:hover .rel-label { color: var(--accent); }
.rel-icon { color: var(--text-muted); flex-shrink: 0; }
.rel-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color var(--duration-fast, 150ms);
}
.rel-kind {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0 5px;
}
.rel-arrow { color: var(--text-muted); flex-shrink: 0; transform: rotate(-45deg); }

/* ── 初始态 ── */
.initial-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding-bottom: 48px;
}
.initial-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: 20px;
  background: var(--accent-bg);
  color: var(--accent);
  margin-bottom: 6px;
}
.initial-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--text-primary); }
.initial-sub { margin: 0; font-size: 12px; color: var(--text-muted); }

/* ── 滚动区状态 ── */
.no-more {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px 0 20px;
  font-size: 12px;
  color: var(--text-muted);
}

.loading-more {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 16px 20px;
}
.loading-more :deep(.n-skeleton) {
  background: rgba(128, 128, 128, 0.12);
}

/* MV 网格（与 Music.vue 同款宽卡片网格 + 宽骨架） */
.mv-scroll-inner { padding: 14px 16px 0; }
.mv-empty { padding: 40px 0; }
.card-grid--mv { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }
.mv-loading-skeleton { border-radius: var(--radius-sm); }
.loading-more--mv {
  flex-direction: row;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 14px;
  padding: 0 16px 20px;
}
.loading-more--mv .mv-loading-skeleton { padding-bottom: 56.25%; }

/* 窄面板：侧栏退到下方（跟随 app 窗口缩放） */
@media (max-width: 1100px) {
  .results-body { flex-direction: column; overflow-y: auto; }
  .results-panel { min-height: 320px; }
  .search-aside {
    width: auto;
    border-left: 0;
    padding-left: 0;
    border-top: 1px solid var(--border);
    padding-top: 16px;
    overflow: visible;
  }
}
</style>
