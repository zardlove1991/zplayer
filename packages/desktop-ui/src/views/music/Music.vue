<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { NEmpty, NSkeleton, NIcon } from 'naive-ui'
import { PlayOutline, MusicalNotesOutline, ShareSocialOutline } from '@vicons/ionicons5'
import { RouterLink } from 'vue-router'
import {
  getHotPlaylists, getHotSongs, getHotArtists, getMusicAdapter, getTopLists,
  getMvList,
  resolveMusicSource,
  useMusicFavoriteStore,
  type MusicSong, type MusicPlaylist, type MusicArtist, type MusicMvItem,
} from '@zplayer/shared/music'
import { useMusicPlayer, resolveMusicForShare } from '@/composables/useMusicPlayer'
import { useSharePoster } from '@/composables/useSharePoster'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MusicTabs from '@zplayer/app-core/components/TabBar.vue'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'
import { resolveImageSrc } from '@/composables/useFetchImage'
import { getDesktopPlatform } from '@/platform/current'

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const activeTab = ref('playlists')

// 推荐歌单
const playlists = ref<MusicPlaylist[]>([])
const loadingPlaylists = ref(false)
// 榜单列表
const topCharts = ref<MusicPlaylist[]>([])
const loadingCharts = ref(false)
// 歌手：二级分类 + 滚动加载（对齐移动端：全部不翻页，具体分类按 offset 翻页）
type ArtistCategory = 'all' | 1001 | 1002 | 1003 | 1004
interface ArtistState {
  artists: MusicArtist[]
  hasMore: boolean
  page: number // 已加载到的页码（0-based）
  loaded: boolean // 首屏是否已加载
  loading: boolean // 首屏加载中（按分类隔离，避免快速切换时全局 flag 提前复位）
  loadingMore: boolean // 翻页加载中（按分类隔离，避免跨分类互相阻塞）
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
    // 全部 tab 无翻页；具体分类返回不足一页视为没有更多
    state.hasMore = categoryCode !== undefined && result.length >= ARTIST_PAGE_SIZE
    // 首屏不足一屏 / 切分类时停留在页面底部：等 DOM 更新后哨兵仍在视口内就继续自动翻页
    await nextTick()
    if (activeArtistCategory.value === cat && state.hasMore && isArtistSentinelVisible()) {
      void loadMoreArtists()
    }
  }
  catch { state.artists = [] }
  finally { state.loading = false }
}

async function loadMoreArtists() {
  const cat = activeArtistCategory.value
  const state = artistState.value[cat]
  // 全部 tab 不翻页；或当前没数据 / 已在加载 / 已无更多 都跳过
  if (cat === 'all' || !state.hasMore || state.loadingMore || !state.loaded) return
  state.loadingMore = true
  let ok = false
  try {
    const nextOffset = (state.page + 1) * ARTIST_PAGE_SIZE
    const newArtists = await getHotArtists(resolveMusicSource('getHotArtists'), ARTIST_PAGE_SIZE, Number(cat), nextOffset)
    state.artists.push(...newArtists)
    state.page++
    if (newArtists.length < ARTIST_PAGE_SIZE) state.hasMore = false
    ok = true
  }
  catch { /* 滚动加载失败静默，继续滚动可重试 */ }
  finally {
    state.loadingMore = false
    // 只有本次成功且哨兵仍在视口内才继续自动翻页；失败不自动重试，避免断网请求风暴
    if (ok && activeArtistCategory.value === cat && state.hasMore) {
      await nextTick()
      if (!state.loadingMore && isArtistSentinelVisible()) void loadMoreArtists()
    }
  }
}

function onArtistCategoryTap(cat: ArtistCategory) {
  if (activeArtistCategory.value === cat) return
  activeArtistCategory.value = cat
  loadArtistCategory(cat)
}

// 整页滚动加载：观察歌手列表底部哨兵，进入视口即加载更多
const artistSentinelRef = ref<HTMLElement | null>(null)
let artistObserver: IntersectionObserver | null = null

// MV 库滚动哨兵（同歌手模式）
const mvSentinelRef = ref<HTMLElement | null>(null)
let mvObserver: IntersectionObserver | null = null

function isArtistSentinelVisible(): boolean {
  const el = artistSentinelRef.value
  if (!el || !el.isConnected) return false
  const rect = el.getBoundingClientRect()
  return rect.top <= window.innerHeight + 300 && rect.bottom >= 0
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

// MV 库（netease weapi/mv/all，区域参数实测不生效故恒为「全部」；哨兵滚动加载）
const recommendedMvs = ref<MusicMvItem[]>([])
const loadingMvs = ref(false)
const mvsHasMore = ref(false)
const mvsLoadingMore = ref(false)
let mvsLoadedOnce = false
const MV_PAGE_SIZE = 30

async function loadMvs() {
  if (mvsLoadedOnce) return
  mvsLoadedOnce = true
  loadingMvs.value = true
  try {
    const page = await getMvList(resolveMusicSource('getMvList'), 0, MV_PAGE_SIZE)
    recommendedMvs.value = page.mvs
    mvsHasMore.value = page.hasMore
  }
  catch { recommendedMvs.value = [] }
  finally { loadingMvs.value = false }
}

async function loadMoreMvs() {
  if (!mvsLoadedOnce || !mvsHasMore.value || mvsLoadingMore.value || loadingMvs.value) return
  mvsLoadingMore.value = true
  try {
    const page = await getMvList(resolveMusicSource('getMvList'), recommendedMvs.value.length, MV_PAGE_SIZE)
    if (!page.mvs.length) mvsHasMore.value = false
    else {
      recommendedMvs.value.push(...page.mvs)
      mvsHasMore.value = page.hasMore
    }
  }
  catch { /* 滚动加载失败静默，继续滚动可重试 */ }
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
    source: 'netease',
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

function playSong(song: MusicSong) {
  player.playSong(song)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

function sourceName(source: string): string {
  return getMusicAdapter(source)?.getDisplayName() || source
}

// ── 卡片悬浮分享（推荐歌单/热门榜单）：免进详情页直接分享整单 ──
// 取歌与详情页同链（getPlaylistSongs / getHotSongs），点播解析走 resolveMusicStreamForShare
// （原源 → 跨源兜底，与桌面播放同权）；TV / 非 Electron 环境不渲染分享按钮。
const canShare = getDesktopPlatform().capabilities.legacyServices
const { openShare } = useSharePoster()
const sharingCardKey = ref('')

async function shareMusicCard(item: MusicPlaylist, kind: 'playlist' | 'chart') {
  if (!canShare || sharingCardKey.value) return
  const source = item.source || 'netease'
  sharingCardKey.value = `${kind}:${item.id}`
  try {
    const songs: MusicSong[] = kind === 'playlist'
      ? (await getMusicAdapter(source)?.getPlaylistSongs?.(item.id, 100)) || []
      : await getHotSongs(source, 100, item.id ? Number(item.id) : undefined)
    if (!songs.length) {
      showToast({ title: '该歌单暂无可分享的歌曲', icon: 'warning' })
      return
    }
    // 快照捕获：resolver 与 items 同源（整单歌曲数组），取歌后页面刷新不影响已生成海报
    const list = songs
    await openShare({
      kind: 'music',
      title: item.name || (kind === 'playlist' ? '歌单' : '榜单'),
      sourceName: sourceName(source),
      coverUrl: item.cover || list[0]?.cover || '',
      episodeLabel: item.trackCount ? `共 ${item.trackCount} 首` : `共 ${list.length} 首`,
      items: list.map(s => ({ name: s.title + (s.artist ? ` · ${s.artist}` : '') })),
      resolver: async (epIndex) => {
        const song = list[epIndex]
        if (!song || song.isCollection) throw new Error('该歌曲不支持手机点播')
        return await resolveMusicForShare(song)
      },
    })
  }
  catch (e: any) {
    showToast({ title: `获取歌曲失败：${e?.message || e}`, icon: 'error' })
  }
  finally {
    sharingCardKey.value = ''
  }
}

onMounted(() => {
  loadPlaylists(); loadTopCharts()
  artistObserver = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) loadMoreArtists()
  }, { root: null, rootMargin: '300px 0px' })
  if (artistSentinelRef.value) artistObserver.observe(artistSentinelRef.value)
  mvObserver = new IntersectionObserver((entries) => {
    if (entries.some(e => e.isIntersecting)) loadMoreMvs()
  }, { root: null, rootMargin: '300px 0px' })
  if (mvSentinelRef.value) mvObserver.observe(mvSentinelRef.value)
})

onBeforeUnmount(() => {
  artistObserver?.disconnect()
  mvObserver?.disconnect()
})
</script>

<template>
  <div class="music-page">
    <header class="music-header">
      <div class="music-header-copy">
        <span class="music-kicker">音乐中心</span>
        <span class="music-sep">/</span>
        <h1 class="page-title">音乐库</h1>
        <span class="music-sep music-sep-dot">·</span>
        <p class="music-desc">聚合多平台热门歌单、榜单金曲与宝藏歌手</p>
      </div>
      <div class="music-header-badges">
        <span class="live-badge"><span class="live-dot"></span>多平台实时聚合</span>
      </div>
    </header>

    <div class="music-toolbar">
      <MusicTabs :tabs="libraryTabs" v-model="activeTab" @update:model-value="handleTabChange" />
    </div>

    <!-- 推荐歌单 -->
    <section v-show="activeTab === 'playlists'" class="tab-pane">
      <template v-if="loadingPlaylists && !playlists.length">
        <div class="card-grid">
          <div v-for="i in 10" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover" />
            <n-skeleton animated text class="sk-line" />
            <n-skeleton animated text class="sk-line sk-line--short" />
          </div>
        </div>
      </template>
      <div v-else-if="playlists.length" class="card-grid">
        <RouterLink
          v-for="item in playlists"
          :key="item.id"
          class="music-card"
          :to="{ name: 'MusicPlaylistDetail', query: { source: item.source || 'netease', id: item.id, title: item.name } }"
        >
          <div class="card-cover">
            <img v-if="item.cover" :src="resolveImageSrc(item.cover)" loading="lazy" decoding="async" :alt="item.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
            <button
              v-if="canShare"
              class="card-share"
              title="分享歌单，手机扫码选歌"
              :disabled="sharingCardKey === `playlist:${item.id}`"
              @click.stop.prevent="shareMusicCard(item, 'playlist')"
            >
              <n-icon size="14"><ShareSocialOutline /></n-icon>
            </button>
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
            <n-skeleton animated text class="sk-line sk-line--short" />
          </div>
        </div>
      </template>
      <div v-else-if="topCharts.length" class="card-grid">
        <RouterLink
          v-for="item in topCharts"
          :key="item.id"
          class="music-card"
          :to="{ name: 'MusicChartDetail', query: { source: item.source || 'netease', id: item.id, name: item.name } }"
        >
          <div class="card-cover">
            <img v-if="item.cover" :src="resolveImageSrc(item.cover)" loading="lazy" decoding="async" :alt="item.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
            <button
              v-if="canShare"
              class="card-share"
              title="分享榜单，手机扫码选歌"
              :disabled="sharingCardKey === `chart:${item.id}`"
              @click.stop.prevent="shareMusicCard(item, 'chart')"
            >
              <n-icon size="14"><ShareSocialOutline /></n-icon>
            </button>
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
            <n-skeleton animated text class="sk-line sk-line--center" />
          </div>
        </div>
      </template>
      <div v-else-if="currentArtistState.artists.length" class="card-grid">
        <RouterLink
          v-for="item in currentArtistState.artists"
          :key="item.id"
          class="music-card music-card--artist"
          :to="{ name: 'MusicArtistDetail', query: { source: item.source, id: item.id, name: item.name, avatar: item.avatar } }"
        >
          <div class="card-cover card-cover--round">
            <img v-if="item.avatar" :src="resolveImageSrc(item.avatar)" loading="lazy" decoding="async" :alt="item.name" />
            <div v-else class="card-cover-empty card-cover-empty--round"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play"><n-icon size="18"><PlayOutline /></n-icon></span>
          </div>
          <div class="card-body card-body--artist">
            <div class="card-title">{{ item.name }}</div>
            <div class="card-meta">{{ item.songCount || 0 }} 首</div>
          </div>
        </RouterLink>
      </div>
      <n-empty v-else description="暂无热门歌手" class="tab-empty" />
      <div v-if="activeArtistCategory !== 'all'" class="artist-foot">
        <span v-if="currentArtistState.loadingMore" class="artist-tip">加载中…</span>
        <span v-else-if="!currentArtistState.hasMore && currentArtistState.loaded && currentArtistState.artists.length" class="artist-tip">没有更多了</span>
      </div>
      <div ref="artistSentinelRef" class="artist-sentinel" aria-hidden="true"></div>
    </section>

    <!-- MV 库 -->
    <section v-show="activeTab === 'mvs'" class="tab-pane">
      <template v-if="loadingMvs && !recommendedMvs.length">
        <div class="card-grid card-grid--mv">
          <div v-for="i in 10" :key="i" class="skeleton-card">
            <n-skeleton animated height="0" :sharp="false" class="sk-cover sk-cover--wide" />
            <n-skeleton animated text class="sk-line" />
            <n-skeleton animated text class="sk-line sk-line--short" />
          </div>
        </div>
      </template>
      <div v-else-if="recommendedMvs.length" class="card-grid card-grid--mv">
        <MvCard v-for="mv in recommendedMvs" :key="mv.id" :mv="mv" @play="playMv" />
      </div>
      <n-empty v-else description="暂无推荐 MV" class="tab-empty" />
      <div v-if="recommendedMvs.length" class="artist-foot">
        <span v-if="mvsLoadingMore" class="artist-tip">加载中…</span>
        <span v-else-if="!mvsHasMore" class="artist-tip">没有更多了</span>
      </div>
      <div ref="mvSentinelRef" class="artist-sentinel" aria-hidden="true"></div>
    </section>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
  </div>
</template>

<style scoped>
.music-page { padding: 18px 24px 26px; }

/* === 页面头部 === */
.music-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 12px;
}
.music-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.music-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.music-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: var(--tracking-tighter);
  color: var(--text-primary);
}
.music-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
}
.music-header-badges { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.live-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
}
.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}

/* === 标签栏（sticky） === */
.music-toolbar {
  position: sticky;
  top: 0;
  z-index: 10;
  padding: 2px 0 10px;
  background: var(--bg-base);
}
.tab-pane { margin-top: 12px; }
.tab-empty { padding: 56px 0; }

/* 歌手分类 */
.artist-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.artist-cat {
  padding: 5px 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  transition: color 0.18s, border-color 0.18s, background 0.18s;
}
.artist-cat:hover { color: var(--text-primary); border-color: var(--border-hover); }
.artist-cat.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
  font-weight: 600;
}
.artist-foot {
  display: flex;
  justify-content: center;
  padding: 18px 0 4px;
}
.artist-tip {
  font-size: 12px;
  color: var(--text-muted);
}
.artist-sentinel { height: 1px; }

/* === 卡片网格 === */
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 14px;
}
/* MV 库：16:9 宽卡片，列宽放大 */
.card-grid--mv { grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); }
.music-card {
  display: block;
  color: inherit;
  text-decoration: none;
  border-radius: var(--radius-md);
  transition: transform 0.18s;
  outline: none;
  /* 长列表优化：屏幕外卡片跳过布局/绘制，滚动更顺（歌手列表可几百张） */
  content-visibility: auto;
  contain-intrinsic-size: auto 195px;
}
.music-card:hover { transform: translateY(-2px); }
.music-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

.card-cover {
  position: relative;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}
.card-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.3s;
}
.music-card:hover .card-cover img { transform: scale(1.05); }
.card-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.card-cover::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 55%, rgba(0, 0, 0, 0.55) 100%);
  opacity: 0;
  transition: opacity 0.18s;
}
.music-card:hover .card-cover::after,
.music-card:focus-visible .card-cover::after { opacity: 1; }
.card-play {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  opacity: 0;
  transform: translateY(6px);
  transition: opacity 0.18s, transform 0.18s;
}
.music-card:hover .card-play,
.music-card:focus-visible .card-play {
  opacity: 1;
  transform: translateY(0);
}
/* 悬浮分享入口（推荐歌单/热门榜单卡片，desktop 专属 canShare 才渲染）：与 .card-play 同族
   的 hover 双态，落右上角与播放按钮对角；@click.stop.prevent 防触发卡片跳转 */
.card-share {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.8);
  transition: opacity 0.18s, transform 0.18s, background 0.15s;
}
.music-card:hover .card-share,
.music-card:focus-visible .card-share {
  opacity: 1;
  transform: scale(1);
}
.card-share:hover:not(:disabled) { background: var(--accent); }
.card-share:disabled { opacity: 0.6; cursor: default; }

.card-body { padding: 10px 2px 0; }
.card-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 2.9em;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
}
.card-meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 歌手卡片 */
.card-cover--round { border-radius: 50%; border-color: var(--border-hover); }
.card-cover--round img,
.card-cover-empty--round { border-radius: 50%; }
.music-card--artist { text-align: center; }
.card-body--artist .card-title {
  -webkit-line-clamp: 1;
  min-height: 1.45em;
  text-align: center;
}
.card-body--artist .card-meta { text-align: center; }

/* === 骨架屏 === */
.skeleton-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.skeleton-card :deep(.n-skeleton) { background: rgba(255, 255, 255, 0.05); }
.sk-cover {
  display: block;
  width: 100%;
  padding-bottom: 100%;
}
.sk-cover--wide { padding-bottom: 56.25%; }
.sk-avatar {
  display: block;
  width: 100%;
  padding-bottom: 100%;
  border-radius: 50%;
}
.sk-line { margin: 12px 12px 0; width: calc(100% - 24px); }
.sk-line--short { margin: 8px 12px 16px; width: 55%; }
.sk-line--center { margin: 12px auto 16px; }
</style>
