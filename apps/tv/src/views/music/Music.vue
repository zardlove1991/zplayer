<script setup lang="ts">
import { computed, ref } from 'vue'
import { NEmpty, NSkeleton, NIcon } from 'naive-ui'
import { PlayOutline, MusicalNotesOutline } from '@vicons/ionicons5'
import { RouterLink } from 'vue-router'
import {
  getHotPlaylists, getHotArtists, getMusicAdapter, getTopLists, getMvList,
  resolveMusicSource,
  type MusicPlaylist, type MusicArtist, type MusicMvItem, type MusicSong,
} from '@zplayer/shared/music'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TvTabs from '@zplayer/app-core/components/TabBar.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'
import { proxyResourceUrl } from '@/api/http'

// 从 desktop Music.vue 移植 TV 版：3 tab（推荐歌单/热门榜单/热门歌手）。
// 歌手二级分类保留；IntersectionObserver 无限滚动改为「加载更多」焦点按钮（TV 无滚轮）。
defineOptions({ name: 'Music' })

const activeTab = ref('playlists')

// 推荐歌单
const playlists = ref<MusicPlaylist[]>([])
const loadingPlaylists = ref(false)
// 榜单列表
const topCharts = ref<MusicPlaylist[]>([])
const loadingCharts = ref(false)
const MV_PAGE_SIZE = 30
const mvSource = resolveMusicSource('getMvList')
const recommendedMvs = ref<MusicMvItem[]>([])
const loadingMvs = ref(false)
const mvsHasMore = ref(false)
const mvsLoadingMore = ref(false)
let mvsLoaded = false
// 歌手：二级分类 + 按钮翻页（对齐 desktop：全部不翻页，具体分类按 offset 翻页）
type ArtistCategory = 'all' | 1001 | 1002 | 1003 | 1004
interface ArtistState {
  artists: MusicArtist[]
  hasMore: boolean
  page: number
  loaded: boolean
  loading: boolean
  loadingMore: boolean
}

const ARTIST_CATEGORIES: { key: ArtistCategory, label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 1001, label: '华语' },
  { key: 1002, label: '欧美' },
  { key: 1003, label: '日本' },
  { key: 1004, label: '韩国' },
]
const ARTIST_PAGE_SIZE = 30

const activeArtistCategory = ref<ArtistCategory>('all')
const artistState = ref<Record<ArtistCategory, ArtistState>>({
  all: { artists: [], hasMore: false, page: 0, loaded: false, loading: false, loadingMore: false },
  1001: { artists: [], hasMore: true, page: 0, loaded: false, loading: false, loadingMore: false },
  1002: { artists: [], hasMore: true, page: 0, loaded: false, loading: false, loadingMore: false },
  1003: { artists: [], hasMore: true, page: 0, loaded: false, loading: false, loadingMore: false },
  1004: { artists: [], hasMore: true, page: 0, loaded: false, loading: false, loadingMore: false },
})
const currentArtistState = computed(() => artistState.value[activeArtistCategory.value])

async function loadArtistCategory(cat: ArtistCategory) {
  const state = artistState.value[cat]
  if (state.loaded || state.loading) return
  state.loading = true
  try {
    const categoryCode = cat === 'all' ? undefined : Number(cat)
    const result = await getHotArtists(resolveMusicSource('getHotArtists'), ARTIST_PAGE_SIZE, categoryCode, 0)
    state.artists = result
    state.page = 0
    state.loaded = true
    state.hasMore = categoryCode !== undefined && result.length >= ARTIST_PAGE_SIZE
  }
  catch { state.artists = [] }
  finally { state.loading = false }
}

async function loadMoreArtists() {
  const cat = activeArtistCategory.value
  const state = artistState.value[cat]
  if (cat === 'all' || !state.hasMore || state.loadingMore || !state.loaded) return
  state.loadingMore = true
  try {
    const nextOffset = (state.page + 1) * ARTIST_PAGE_SIZE
    const newArtists = await getHotArtists(resolveMusicSource('getHotArtists'), ARTIST_PAGE_SIZE, Number(cat), nextOffset)
    state.artists.push(...newArtists)
    state.page++
    if (newArtists.length < ARTIST_PAGE_SIZE) state.hasMore = false
  }
  catch { /* 加载更多失败静默，可重试 */ }
  finally { state.loadingMore = false }
}

function onArtistCategoryTap(cat: ArtistCategory) {
  if (activeArtistCategory.value === cat) return
  activeArtistCategory.value = cat
  loadArtistCategory(cat)
}

async function loadPlaylists() {
  if (playlists.value.length) return
  loadingPlaylists.value = true
  try { playlists.value = await getHotPlaylists(resolveMusicSource('getHotPlaylists'), 20) }
  catch { playlists.value = [] }
  finally { loadingPlaylists.value = false }
}

async function loadTopCharts() {
  if (topCharts.value.length) return
  loadingCharts.value = true
  try { topCharts.value = await getTopLists(resolveMusicSource('getTopLists')) }
  catch { topCharts.value = [] }
  finally { loadingCharts.value = false }
}

async function loadMvs() {
  if (mvsLoaded) return
  mvsLoaded = true
  loadingMvs.value = true
  try {
    const page = await getMvList(mvSource, 0, MV_PAGE_SIZE)
    recommendedMvs.value = page.mvs
    mvsHasMore.value = page.hasMore
  }
  catch {
    recommendedMvs.value = []
    mvsHasMore.value = false
    mvsLoaded = false
  }
  finally { loadingMvs.value = false }
}

async function loadMoreMvs() {
  if (!mvsLoaded || !mvsHasMore.value || mvsLoadingMore.value || loadingMvs.value) return
  mvsLoadingMore.value = true
  try {
    const page = await getMvList(mvSource, recommendedMvs.value.length, MV_PAGE_SIZE)
    if (page.mvs.length) {
      recommendedMvs.value.push(...page.mvs)
      mvsHasMore.value = page.hasMore
    }
    else mvsHasMore.value = false
  }
  catch { /* 保留现有结果，遥控器可重试 */ }
  finally { mvsLoadingMore.value = false }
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

const libraryTabs = computed(() => [
  { key: 'playlists', label: '推荐歌单', count: playlists.value.length },
  { key: 'charts', label: '热门榜单', count: topCharts.value.length },
  { key: 'artists', label: '热门歌手', count: currentArtistState.value.artists.length },
  { key: 'mvs', label: 'MV', count: recommendedMvs.value.length },
])

function handleTabChange(tab: string) {
  if (tab === 'playlists') loadPlaylists()
  else if (tab === 'charts') loadTopCharts()
  else if (tab === 'artists') loadArtistCategory(activeArtistCategory.value)
  else if (tab === 'mvs') loadMvs()
}

function sourceName(source: string): string {
  return getMusicAdapter(source)?.getDisplayName() || source
}

loadPlaylists()
loadTopCharts()
</script>

<template>
  <div class="music-page">
    <PageHeader kicker="音乐中心" title="音乐库" description="聚合多平台热门歌单、榜单金曲与宝藏歌手" />

    <div class="music-toolbar">
      <TvTabs :tabs="libraryTabs" v-model="activeTab" @update:model-value="handleTabChange" />
    </div>

    <!-- 推荐歌单 -->
    <section v-show="activeTab === 'playlists'" class="tab-pane">
      <template v-if="loadingPlaylists && !playlists.length">
        <div class="card-grid">
          <div v-for="i in 10" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
            <n-skeleton animated text class="sk-line" />
          </div>
        </div>
      </template>
      <div v-else-if="playlists.length" class="card-grid">
        <RouterLink
          v-for="item in playlists"
          :key="item.id"
          class="music-card"
          v-tv-focus
          :to="{ name: 'MusicPlaylistDetail', query: { source: item.source || 'netease', id: item.id, title: item.name } }"
        >
          <div class="card-cover">
            <img v-if="item.cover" :src="proxyResourceUrl(item.cover)" loading="lazy" decoding="async" :alt="item.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
          </div>
          <div class="card-body">
            <div class="card-title">{{ item.name }}</div>
            <div class="card-meta">{{ item.trackCount || 0 }} 首 · {{ sourceName(item.source) }}</div>
          </div>
        </RouterLink>
      </div>
      <n-empty v-else description="暂无推荐歌单" class="tab-empty" />
    </section>

    <!-- 热门榜单 -->
    <section v-show="activeTab === 'charts'" class="tab-pane">
      <template v-if="loadingCharts && !topCharts.length">
        <div class="card-grid">
          <div v-for="i in 10" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
            <n-skeleton animated text class="sk-line" />
          </div>
        </div>
      </template>
      <div v-else-if="topCharts.length" class="card-grid">
        <RouterLink
          v-for="item in topCharts"
          :key="item.id"
          class="music-card"
          v-tv-focus
          :to="{ name: 'MusicChartDetail', query: { source: item.source || 'netease', id: item.id, name: item.name } }"
        >
          <div class="card-cover">
            <img v-if="item.cover" :src="proxyResourceUrl(item.cover)" loading="lazy" decoding="async" :alt="item.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
          </div>
          <div class="card-body">
            <div class="card-title">{{ item.name }}</div>
            <div class="card-meta">{{ item.trackCount || 0 }} 首 · {{ sourceName(item.source) }}</div>
          </div>
        </RouterLink>
      </div>
      <n-empty v-else description="暂无榜单" class="tab-empty" />
    </section>

    <!-- 热门歌手 -->
    <section v-show="activeTab === 'artists'" class="tab-pane">
      <div class="artist-cats">
        <button
          v-for="cat in ARTIST_CATEGORIES"
          :key="cat.key"
          class="artist-cat"
          v-tv-focus
          :class="{ active: activeArtistCategory === cat.key }"
          type="button"
          @click="onArtistCategoryTap(cat.key)"
        >
          {{ cat.label }}
        </button>
      </div>
      <template v-if="currentArtistState.loading && !currentArtistState.artists.length">
        <div class="card-grid">
          <div v-for="i in 10" :key="i" class="skeleton-card skeleton-card--artist">
            <n-skeleton animated height="0" :sharp="false" circle class="sk-avatar" />
          </div>
        </div>
      </template>
      <div v-else-if="currentArtistState.artists.length" class="card-grid">
        <RouterLink
          v-for="item in currentArtistState.artists"
          :key="item.id"
          class="music-card music-card--artist"
          v-tv-focus
          :to="{ name: 'MusicArtistDetail', query: { source: item.source, id: item.id, name: item.name, avatar: item.avatar } }"
        >
          <div class="card-cover card-cover--round">
            <img v-if="item.avatar" :src="proxyResourceUrl(item.avatar)" loading="lazy" decoding="async" :alt="item.name" />
            <div v-else class="card-cover-empty card-cover-empty--round"><n-icon><MusicalNotesOutline /></n-icon></div>
          </div>
          <div class="card-body card-body--artist">
            <div class="card-title">{{ item.name }}</div>
            <div class="card-meta">{{ item.songCount || 0 }} 首</div>
          </div>
        </RouterLink>
      </div>
      <n-empty v-else description="暂无热门歌手" class="tab-empty" />
      <div v-if="activeArtistCategory !== 'all' && currentArtistState.hasMore" class="artist-foot">
        <button class="load-more" v-tv-focus :disabled="currentArtistState.loadingMore" @click="loadMoreArtists">
          {{ currentArtistState.loadingMore ? '加载中…' : '加载更多' }}
        </button>
      </div>
    </section>

    <!-- MV 库 -->
    <section v-show="activeTab === 'mvs'" class="tab-pane">
      <template v-if="loadingMvs && !recommendedMvs.length">
        <div class="card-grid card-grid--mv">
          <div v-for="i in 10" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover sk-cover--wide" />
            <n-skeleton animated text class="sk-line" />
          </div>
        </div>
      </template>
      <div v-else-if="recommendedMvs.length" class="card-grid card-grid--mv">
        <MvCard v-for="mv in recommendedMvs" :key="mv.id" :mv="mv" @play="playMv" />
      </div>
      <n-empty v-else description="暂无推荐 MV" class="tab-empty" />
      <div v-if="recommendedMvs.length && mvsHasMore" class="artist-foot">
        <button class="load-more" v-tv-focus :disabled="mvsLoadingMore" @click="loadMoreMvs">
          {{ mvsLoadingMore ? '加载中…' : '加载更多' }}
        </button>
      </div>
      <div v-else-if="recommendedMvs.length" class="no-more">没有更多了</div>
    </section>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
  </div>
</template>

<style scoped>
.music-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px 26px;
  box-sizing: border-box;
}
.music-toolbar {
  flex-shrink: 0;
  margin-bottom: 14px;
}
.tab-pane {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 14px;
}
.card-grid--mv {
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
}
.skeleton-card {
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
}
.sk-cover { display: block; width: 100%; padding-bottom: 100%; background: var(--skeleton-bg); }
.sk-cover--wide { padding-bottom: 56.25%; }
.sk-line { margin: 10px 12px; }
.sk-avatar { display: block; width: 100%; padding-bottom: 100%; background: var(--skeleton-bg); }

.music-card {
  display: flex;
  flex-direction: column;
  text-decoration: none;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  transition: transform 0.2s, box-shadow 0.2s, border-color 0.2s;
}
.music-card:hover, .music-card.tv-focused {
  transform: translateY(-4px);
  box-shadow: var(--shadow-lg);
  border-color: var(--border-hover);
}
.card-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 1;
  background: var(--bg-elevated);
  overflow: hidden;
}
.card-cover img { width: 100%; height: 100%; object-fit: cover; }
.card-cover--round {
  border-radius: 50%;
  margin: 14px auto 0;
  width: 72%;
}
.card-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  opacity: 0.35;
}
.card-cover-empty--round { border-radius: 50%; }
.card-play {
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transform: scale(0.85);
  transition: all 0.15s;
}
.music-card:hover .card-play, .music-card.tv-focused .card-play { opacity: 1; transform: scale(1); }
.card-body { padding: 10px 12px 12px; }
.card-body--artist { text-align: center; }
.card-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-meta { font-size: 10.5px; color: var(--text-muted); margin-top: 3px; }
.tab-empty { padding: 64px 0; }

.artist-cats {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.artist-cat {
  padding: 6px 16px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  transition: all 0.15s;
}
.artist-cat:hover, .artist-cat.tv-focused { border-color: var(--accent); color: var(--accent); }
.artist-cat.active {
  background: var(--accent-bg);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}
.artist-foot { display: flex; justify-content: center; padding: 16px 0; }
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
  justify-content: center;
  padding: 16px 0;
  color: var(--text-muted);
  font-size: 12px;
}
</style>
