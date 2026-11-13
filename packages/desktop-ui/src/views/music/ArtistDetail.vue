<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NEmpty, NIcon, NSkeleton } from 'naive-ui'
import { ArrowBackOutline, Play, SearchOutline, ShareSocialOutline } from '@vicons/ionicons5'
import { useMusicFavoriteStore, type MusicSong, type MusicMvItem } from '@zplayer/shared/music'
import { useMusicPlayer, resolveMusicForShare } from '@/composables/useMusicPlayer'
import { useSharePoster } from '@/composables/useSharePoster'
import { useArtistDetail } from '@/composables/useArtistDetail'
import { useMusicAlbumStore } from '@/stores/music-album'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { getAppPlatform } from '@zplayer/app-core/platform/context'
import { setPageNav, clearPageNav } from '@zplayer/app-core/composables/usePageNavTitle'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicPagination from '@/components/music/MusicPagination.vue'
import AlbumCard from '@/components/music/AlbumCard.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'
import { getDesktopPlatform } from '@/platform/current'
import { useFetchImage } from '@/composables/useFetchImage'

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const albumStore = useMusicAlbumStore()
const { openShare } = useSharePoster()
// TV / 非 Electron 环境没有局域网分享服务，分享按钮直接隐藏
const canShare = getDesktopPlatform().capabilities.legacyServices
// desktop 顶栏吃 back+面包屑（topBarNavigation 缝），页内返回 chip 仅 TV/mobile 渲染
const topBarNavigation = getAppPlatform().topBarNavigation

const {
  artistName,
  artistAvatar,
  source,
  sourceName,
  allSongs,
  filteredSongs,
  pageSongs,
  loading,
  page,
  pageCount,
  total,
  hasMore,
  keyword,
  viewMode,
  albumCards,
  mvs,
  mvsLoaded,
  mvsLoading,
  mvsHasMore,
  mvsLoadingMore,
  loadMvs,
  loadMoreMvs,
  tabs,
  load,
  goPage,
} = useArtistDetail()

const { src: avatarSrc } = useFetchImage(() => artistAvatar.value)

// ── 顶栏面包屑（topBarNavigation 缝）：首页 / 音乐中心(→/music) / 歌手名 ──
// 非常驻页（无 keepAlive）：route watcher 写入，卸载清除
function syncPageNav() {
  setPageNav({ title: artistName.value || '歌手详情', midTitle: '音乐中心', midTarget: '/music' })
}

// MV 视图滚动哨兵（窗口滚动，进入视口续拉下一页）。
// 注意：三个视图是 v-if 条件渲染，哨兵元素只在切到 MV 视图后才存在，
// 不能像 Music.vue（v-show 常驻）那样在 onMounted 一次性 observe——用 watch 监听元素挂载。
const mvSentinelRef = ref<HTMLElement | null>(null)
let mvObserver: IntersectionObserver | null = null

watch(mvSentinelRef, (el) => {
  if (!el) return
  if (!mvObserver) {
    mvObserver = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) loadMoreMvs()
    }, { root: null, rootMargin: '300px 0px' })
  }
  mvObserver.disconnect()
  mvObserver.observe(el)
})

onBeforeUnmount(() => {
  mvObserver?.disconnect()
  clearPageNav()
})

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
    source: source.value || 'netease',
    mvId: mv.id,
  }
  showMv.value = true
}

function playSong(song: MusicSong) {
  player.playSong(song, filteredSongs.value)
}

function playAll() {
  if (filteredSongs.value.length)
    player.playSong(filteredSongs.value[0], filteredSongs.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

// ── 局域网分享：歌手全量已加载歌曲推手机（海报二维码 → 手机选歌，audio 走 share-server /stream 代理）──

/** 手机点播第 epIndex 首：与桌面播放同链取流（原源 → 跨源兜底，VIP/版权歌在桌面就是换源播的） */
async function resolveSongForShare(songList: MusicSong[], epIndex: number): Promise<{ url: string, lyric?: string }> {
  const song = songList[epIndex]
  if (!song || song.isCollection) throw new Error('该歌曲不支持手机点播')
  return resolveMusicForShare(song)
}

function shareArtist() {
  if (loading.value) {
    showToast({ title: '歌手歌曲尚未加载完成', icon: 'warning' })
    return
  }
  if (!allSongs.value.length) {
    showToast({ title: '暂无可分享的歌曲', icon: 'warning' })
    return
  }
  // 快照捕获：resolver 与 items 同源，切到别的歌手后不会让手机点播错位到新列表
  const list = allSongs.value
  void openShare({
    kind: 'music',
    title: artistName.value || '歌手详情',
    sourceName: sourceName.value,
    coverUrl: artistAvatar.value,
    items: list.map(s => ({ name: s.title + (s.artist ? ` · ${s.artist}` : '') })),
    resolver: epIndex => resolveSongForShare(list, epIndex),
  })
}

function onViewModeChange(key: string) {
  // 白名单：非已知 key 一律回落歌曲列表
  viewMode.value = key === 'albums' || key === 'mvs' ? key : 'list'
  if (viewMode.value === 'mvs') void loadMvs()
}

function openAlbum(album: { name: string }) {
  const albumName = album.name
  const groupSongs = allSongs.value.filter(song =>
    ((song.album || '').trim() || '未知专辑') === albumName,
  )
  if (!groupSongs.length) return
  albumStore.openAlbum({
    songs: groupSongs,
    name: albumName,
    artistName: artistName.value,
    avatar: artistAvatar.value,
    source: source.value,
  })
  router.push({ name: 'MusicAlbumDetail' })
}

watch(
  () => route.fullPath,
  () => {
    load({
      source: String(route.query.source || ''),
      id: String(route.query.id || ''),
      name: String(route.query.name || ''),
      avatar: String(route.query.avatar || ''),
    })
    syncPageNav()
  },
  { immediate: true },
)
</script>

<template>
  <div class="detail-page">
    <!-- Artist Hero：歌手头像模糊大图横幅（无图回退 accent 光晕卡） -->
    <header class="artist-hero" :class="{ 'artist-hero--plain': !avatarSrc }">
      <div v-if="avatarSrc" class="hero-backdrop" :style="{ backgroundImage: `url(${avatarSrc})` }" aria-hidden="true"></div>
      <div v-if="avatarSrc" class="hero-scrim" aria-hidden="true"></div>
      <!-- desktop 顶栏已吃返回+面包屑（topBarNavigation 缝），页内返回 chip 仅无顶栏端渲染 -->
      <button v-if="!topBarNavigation" class="hero-back" type="button" @click="router.back()" title="返回">
        <n-icon :size="13"><ArrowBackOutline /></n-icon>
        <span>返回</span>
      </button>
      <div class="hero-content">
        <img v-if="avatarSrc" class="hero-avatar" :src="avatarSrc" :alt="artistName || '歌手头像'" />
        <div v-else class="hero-avatar hero-avatar--ph" aria-hidden="true">{{ (artistName || '歌').slice(0, 1) }}</div>
        <div class="hero-info">
          <h1 class="hero-name">{{ artistName || '歌手详情' }}</h1>
          <p class="hero-meta">
            <template v-if="loading">加载中…</template>
            <template v-else>
              <span>{{ sourceName || '未知来源' }} · 共 {{ total }} 首{{ hasMore ? '+' : '' }}</span>
              <span class="hero-meta-sep" aria-hidden="true">·</span>
              <span class="hero-meta-page">第 {{ page }}/{{ pageCount }} 页</span>
            </template>
          </p>
        </div>
        <button class="rz-cta hero-cta" type="button" :disabled="loading || !filteredSongs.length" @click="playAll">
          <n-icon :size="15"><Play /></n-icon>
          播放全部
        </button>
      </div>
    </header>

    <!-- Filter Row：搜索 + 分段视图切换 + 分享 -->
    <div class="artist-filter">
      <div class="artist-search">
        <n-icon :size="15" class="as-ico"><SearchOutline /></n-icon>
        <input
          v-model="keyword"
          type="text"
          placeholder="搜索歌曲、专辑"
          aria-label="搜索歌曲、专辑"
        >
        <button v-if="keyword" class="as-clear" type="button" aria-label="清空搜索" @click="keyword = ''">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
        </button>
      </div>
      <div class="artist-tabs" role="tablist" aria-label="歌手内容视图">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          role="tab"
          :aria-selected="viewMode === tab.key"
          class="artist-tab"
          :class="{ active: viewMode === tab.key }"
          @click="onViewModeChange(tab.key)"
        >
          <span class="at-label">{{ tab.label }}</span>
          <span v-if="tab.count" class="at-count">{{ tab.count }}</span>
        </button>
      </div>
      <button v-if="canShare" class="rz-ghost artist-share" type="button" @click="shareArtist">
        <n-icon :size="13"><ShareSocialOutline /></n-icon>
        分享
      </button>
    </div>

    <section v-if="viewMode === 'list'" class="tab-pane">
      <MusicSongList
        :songs="pageSongs"
        :loading="loading"
        :empty-text="keyword.trim() ? '没有匹配的歌曲' : '暂无歌曲'"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
      />
      <!-- 底部分页条（右对齐） -->
      <div v-if="pageCount > 1" class="pagination-row">
        <MusicPagination
          :page="page"
          :page-count="pageCount"
          :loading="loading"
          @change="goPage"
        />
      </div>
    </section>

    <section v-else-if="viewMode === 'albums'" class="tab-pane album-pane">
      <template v-if="loading && !allSongs.length">
        <div class="album-grid">
          <div v-for="i in 8" :key="i" class="album-skeleton">
            <div class="album-skeleton-cover">
              <n-skeleton animated height="100%" :sharp="false" />
            </div>
            <n-skeleton animated text class="album-skeleton-line" />
          </div>
        </div>
      </template>
      <template v-else-if="albumCards.length">
        <div class="album-grid">
          <AlbumCard
            v-for="album in albumCards"
            :key="`${album.source}:${album.name}`"
            :album="album"
            @select="openAlbum(album)"
          />
        </div>
      </template>
      <n-empty
        v-else
        :description="keyword.trim() ? '没有匹配的专辑' : '暂无专辑'"
        class="song-empty"
      />
    </section>

    <section v-else-if="viewMode === 'mvs'" class="tab-pane mv-pane">
      <template v-if="mvsLoading && !mvs.length">
        <div class="mv-grid">
          <div v-for="i in 8" :key="i" class="mv-skeleton">
            <n-skeleton animated height="0" :sharp="false" class="mv-skeleton-cover" />
            <n-skeleton animated text class="mv-skeleton-line" />
          </div>
        </div>
      </template>
      <div v-else-if="mvs.length" class="mv-grid">
        <MvCard v-for="mv in mvs" :key="mv.id" :mv="mv" @play="playMv" />
      </div>
      <n-empty v-else description="该歌手暂无 MV" class="song-empty" />
      <div v-if="mvs.length" class="artist-foot">
        <span v-if="mvsLoadingMore" class="mv-tip">加载中…</span>
        <span v-else-if="!mvsHasMore" class="mv-tip">没有更多了</span>
      </div>
      <div ref="mvSentinelRef" class="artist-sentinel" aria-hidden="true"></div>
    </section>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
  </div>
</template>

<style scoped>
.detail-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 28px 32px;
}

/* === Artist Hero：歌手头像模糊大图横幅（无图回退 accent 光晕卡） === */
.artist-hero {
  position: relative;
  display: flex;
  align-items: center;
  min-height: 180px;
  padding: 0 24px;
  border-radius: 14px;
  overflow: hidden;
  background: var(--bg-surface);
  border: 1px solid var(--border);
}
/* 头像做模糊大图背景：blur+scale 盖住毛边，scrim 自左向右压暗保证文字可读 */
.hero-backdrop {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center 24%;
  filter: blur(28px) saturate(1.15);
  transform: scale(1.4);
}
.hero-scrim {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(90deg, rgba(7, 10, 18, 0.82), rgba(7, 10, 18, 0.5) 55%, rgba(7, 10, 18, 0.42)),
    linear-gradient(0deg, rgba(7, 10, 18, 0.55), rgba(7, 10, 18, 0.1) 70%);
}
.hero-content {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 18px;
  width: 100%;
  min-width: 0;
}

.hero-back {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 10px;
  background: rgba(7, 10, 18, 0.5);
  color: rgba(255, 255, 255, 0.85);
  font-size: 12.5px;
  font-family: inherit;
  cursor: pointer;
  flex-shrink: 0;
  transition: color var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out);
}
.hero-back:hover {
  color: var(--text-primary);
  border-color: var(--border-hover);
}

.hero-avatar {
  width: 88px;
  height: 88px;
  border-radius: 999px;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--bg-elevated);
  border: 2px solid rgba(255, 255, 255, 0.4);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
}
.hero-avatar--ph {
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-size: 30px;
  font-weight: 700;
  color: var(--text-secondary);
}

.hero-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.hero-name {
  margin: 0;
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 700;
  color: #fff;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.4);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hero-meta {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.75);
}
.hero-meta-sep { flex-shrink: 0; }
.hero-meta-page {
  font-family: var(--font-mono, monospace);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

/* CTA 比共享原语更大一号（设计稿 [11,22] radius 11 label 13.5 bold） */
.hero-cta {
  padding: 11px 22px;
  border-radius: 11px;
  font-size: 13.5px;
  flex-shrink: 0;
}

/* 无图回退：紧凑光晕卡 + 主题文字色（亮色主题下横幅白字不可读） */
.artist-hero--plain {
  min-height: 96px;
  background:
    linear-gradient(180deg, color-mix(in oklab, var(--accent) 22%, transparent), transparent 85%),
    var(--bg-surface);
}
.artist-hero--plain .hero-name {
  color: var(--text-primary);
  text-shadow: none;
  font-size: 22px;
}
.artist-hero--plain .hero-meta { color: var(--text-muted); }
.artist-hero--plain .hero-avatar {
  border-color: var(--border);
  box-shadow: none;
}
.artist-hero--plain .hero-back {
  position: static;
  background: var(--bg-surface);
  border-color: var(--border);
  color: var(--text-muted);
}

/* === Filter Row：搜索 + 分段视图切换 + 分享 === */
.artist-filter {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.artist-search {
  flex: 0 1 420px;
  height: 42px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 14px;
  min-width: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  transition: border-color var(--duration-fast) var(--ease-out);
}
.artist-search:focus-within { border-color: var(--border-hover); }
.artist-search .as-ico { color: var(--text-muted); flex-shrink: 0; }
.artist-search input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
}
.artist-search input::placeholder { color: var(--text-muted); }
.as-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
}
.as-clear:hover { color: var(--text-primary); background: var(--bg-hover); }

/* 分段 pill tab（设计稿：surface 容器 pad4 gap4 radius999，active surface-2 pill） */
.artist-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  flex-shrink: 0;
}
.artist-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 16px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.artist-tab:hover { color: var(--text-primary); background: var(--bg-hover); }
.artist-tab.active {
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-weight: 600;
}
.at-count {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}
.artist-tab.active .at-count { color: var(--accent-text); }

.artist-share { margin-left: auto; flex-shrink: 0; }

.pagination-row {
  display: flex;
  justify-content: flex-end;
  padding: 2px 0;
  margin-top: 18px;
}

.tab-pane {
  min-width: 0;
}

.album-pane {
  min-height: 120px;
}

.album-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 18px;
}

/* MV 视图 */
.mv-pane { min-height: 120px; }
.mv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 18px;
}
.artist-foot {
  display: flex;
  justify-content: center;
  padding: 18px 0 4px;
}
.mv-tip { font-size: 12px; color: var(--text-muted); }
.artist-sentinel { height: 1px; }
.mv-skeleton { display: flex; flex-direction: column; gap: 8px; }
.mv-skeleton-cover {
  display: block;
  width: 100%;
  padding-bottom: 56.25%;
  border-radius: var(--radius-sm);
  overflow: hidden;
}
.mv-skeleton-line { width: 80%; }

.album-skeleton {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.album-skeleton-cover {
  aspect-ratio: 1 / 1;
  width: 100%;
  overflow: hidden;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
}
.album-skeleton-line {
  width: 80%;
}

.song-empty {
  padding: 48px 0;
}
</style>
