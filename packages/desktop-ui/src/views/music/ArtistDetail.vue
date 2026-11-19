<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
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
import ArtistSongTable from '@/components/music/ArtistSongTable.vue'
import AlbumCard from '@/components/music/AlbumCard.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'
import { getDesktopPlatform } from '@/platform/current'
import { useFetchImage, resolveImageSrc } from '@/composables/useFetchImage'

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
  displaySongs,
  displayHasMore,
  loadMoreDisplay,
  mosaicCovers,
  loading,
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
} = useArtistDetail()

const { src: avatarSrc } = useFetchImage(() => artistAvatar.value)

/** hero 拼贴墙素材（≤12 张真封面，URL 尽量取大图） */
const mosaicTiles = computed(() => mosaicCovers.value.map(u =>
  u.includes('?param=') ? u.replace(/\?param=\d+y\d+/, '?param=400y400') : `${u}?param=400y400`,
))

/** 滚动自动加载微尾注 */
const footText = computed(() => {
  if (!total.value) return ''
  return `滚动自动加载 · 共 ${total.value}${hasMore.value ? '+' : ''} 首 · 每批 30 首`
})

// ── 顶栏面包屑（topBarNavigation 缝）：首页 / 音乐中心(→/music) / 歌手名 ──
// 非常驻页（无 keepAlive）：route watcher 写入，卸载清除
function syncPageNav() {
  setPageNav({ title: artistName.value || '歌手详情', midTitle: '音乐中心', midTarget: '/music' })
}

// ── 滚动自动加载哨兵（歌曲表尾部，进入视口续展 30 首）──
const listSentinelRef = ref<HTMLElement | null>(null)
let listObserver: IntersectionObserver | null = null

watch(listSentinelRef, (el) => {
  if (!el) return
  if (!listObserver) {
    listObserver = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) loadMoreDisplay()
    }, { root: null, rootMargin: '300px 0px' })
  }
  listObserver.disconnect()
  listObserver.observe(el)
})

// MV 视图滚动哨兵（窗口滚动，进入视口续拉下一页）。
// 三个视图是 v-if 条件渲染，哨兵元素只在切到 MV 视图后才存在，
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
  listObserver?.disconnect()
  mvObserver?.disconnect()
  clearPageNav()
})

const showMv = ref(false)
const currentMvSong = ref<MusicSong | null>(null)

function playMvItem(song: MusicSong) {
  currentMvSong.value = {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: '',
    cover: song.cover,
    duration: song.duration,
    source: source.value || 'netease',
    mvId: song.mvId,
  }
  showMv.value = true
}

/** MvCard 的 play payload 是 MusicMvItem——适配成同一 MvPlayerModal */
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

// ── 局域网分享：歌手全量已加载歌曲推手机（海报二维码 → 手机选歌）──

/** 手机点播第 epIndex 首：与桌面播放同链取流（原源 → 跨源兜底） */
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
    <!-- Artist Hero v2：热门歌曲封面拼贴墙（内容即壁纸）+ 圆头像 + 大字 + 纯白主钮 -->
    <header class="artist-hero" :class="{ 'artist-hero--plain': !mosaicTiles.length }">
      <div class="hero-mosaic" aria-hidden="true">
        <img
          v-for="(cover, i) in mosaicTiles"
          :key="`${cover}:${i}`"
          :src="resolveImageSrc(cover)"
          alt=""
          loading="lazy"
          @error="($event.target as HTMLImageElement).style.opacity = '0'"
        >
      </div>
      <div class="hero-scrim" aria-hidden="true"></div>
      <div class="hero-in">
        <div class="hero-copy">
          <div class="hero-ava-row">
            <img v-if="avatarSrc" class="hero-avatar" :src="avatarSrc" :alt="artistName || '歌手头像'" />
            <div v-else class="hero-avatar hero-avatar--ph" aria-hidden="true">{{ (artistName || '歌').slice(0, 1) }}</div>
            <div class="hero-info">
              <h1 class="hero-name">{{ artistName || '歌手详情' }}</h1>
              <p class="hero-meta">
                <template v-if="loading">加载中…</template>
                <template v-else>
                  <span>{{ sourceName || '未知来源' }} · 歌曲 <b>{{ total }}{{ hasMore ? '+' : '' }}</b> · 专辑 <b>{{ albumCards.length }}</b></span>
                </template>
                <span v-if="!topBarNavigation" class="hero-back-inline" role="button" tabindex="0" @click="router.back()" @keyup.enter="router.back()">返回</span>
              </p>
            </div>
          </div>
        </div>
        <div class="hero-cta-row">
          <button
            v-if="canShare"
            class="hero-share"
            type="button"
            title="分享歌手歌曲，手机扫码选歌"
            @click="shareArtist"
          >
            <n-icon :size="14"><ShareSocialOutline /></n-icon>
            分享
          </button>
          <button class="hero-cta" type="button" :disabled="loading || !filteredSongs.length" @click="playAll">
            <n-icon :size="14"><Play /></n-icon>
            播放全部
          </button>
        </div>
      </div>
    </header>

    <!-- 工具行：搜索 + 三视图切换 -->
    <div class="artist-tools">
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
    </div>

    <!-- 歌曲视图：渐进披露表 + 滚动自动加载 -->
    <section v-if="viewMode === 'list'" class="tab-pane">
      <ArtistSongTable
        :songs="displaySongs"
        :playing-song="player.musicStore.currentSong"
        :playing="player.musicStore.playing"
        :loading-more="displayHasMore && !loading"
        :foot-text="footText"
        @play="playSong"
        @favorite="toggleFavorite"
        @mv="playMvItem"
      />
      <div ref="listSentinelRef" class="list-sentinel" aria-hidden="true"></div>
      <NEmpty
        v-if="!loading && !displaySongs.length"
        :description="keyword.trim() ? '没有匹配的歌曲' : '暂无歌曲'"
        class="tab-empty"
      />
    </section>

    <!-- 专辑视图（保留既有分组链路） -->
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
      <NEmpty v-else description="暂无专辑" class="tab-empty" />
    </section>

    <!-- MV 视图（滚动哨兵续拉） -->
    <section v-else-if="viewMode === 'mvs'" class="tab-pane mv-pane">
      <template v-if="mvsLoading && !mvs.length">
        <div class="mv-grid">
          <div v-for="i in 6" :key="i" class="mv-skeleton">
            <n-skeleton animated height="0" :sharp="false" class="mv-sk-cover" />
            <n-skeleton animated text class="mv-sk-line" />
          </div>
        </div>
      </template>
      <template v-else-if="mvs.length">
        <div class="mv-grid">
          <MvCard v-for="mv in mvs" :key="mv.id" :mv="mv" @play="playMv" />
        </div>
        <div ref="mvSentinelRef" class="list-sentinel" aria-hidden="true"></div>
      </template>
      <NEmpty v-else description="暂无 MV" class="tab-empty" />
    </section>

    <MvPlayerModal v-if="currentMvSong" v-model:show="showMv" :song="currentMvSong" follow-song />
  </div>
</template>

<style scoped>
.detail-page { padding: 0 28px 40px; }

/* ── Hero：封面拼贴墙（内容即壁纸）── */
.artist-hero { position: relative; height: 300px; margin: 0 -28px 22px; overflow: hidden; background: #0A0A10; }
.hero-mosaic { position: absolute; inset: 0; display: grid; grid-template-columns: repeat(6, 1fr); grid-auto-rows: 1fr; gap: 3px; }
.hero-mosaic img { width: 100%; height: 100%; object-fit: cover; filter: saturate(1.12) brightness(.52); }
.hero-mosaic img { transition: filter .3s; }
.artist-hero:hover .hero-mosaic img { filter: saturate(1.15) brightness(.6); }
.hero-scrim { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(8,8,14,.5) 0%, rgba(8,8,14,.62) 55%, var(--bg-base) 100%); }
.hero-in { position: absolute; left: 48px; right: 48px; bottom: 30px; display: flex; align-items: center; gap: 20px; }
.hero-copy { flex: 1; min-width: 0; }
.hero-ava-row { display: flex; align-items: center; gap: 20px; }
.hero-avatar { width: 108px; height: 108px; border-radius: 50%; overflow: hidden; border: 2px solid rgba(255,255,255,.15); box-shadow: 0 14px 40px rgba(0,0,0,.5); flex: none; object-fit: cover; }
.hero-avatar--ph { display: flex; align-items: center; justify-content: center; font-size: 40px; font-weight: 800; color: rgba(255,255,255,.9); background: var(--bg-elevated); }
.hero-info { min-width: 0; }
.hero-name { margin: 0; font-size: 56px; font-weight: 800; letter-spacing: 2px; line-height: 1; color: #fff; }
.hero-meta { margin: 13px 0 0; font-size: 13px; color: rgba(255,255,255,.75); }
.hero-meta b { font-weight: 700; color: #fff; font-variant-numeric: tabular-nums; }
.hero-back-inline { margin-left: 14px; color: rgba(255,255,255,.55); cursor: pointer; font-size: 12px; }
.hero-back-inline:hover { color: #fff; }
.hero-cta-row { flex: none; display: flex; align-items: center; gap: 12px; }
.hero-share { display: inline-flex; align-items: center; gap: 7px; height: 44px; padding: 0 18px; border: 1px solid rgba(255,255,255,.22); border-radius: 999px; background: rgba(10,10,16,.35); color: rgba(255,255,255,.88); font-size: 13px; cursor: pointer; transition: border-color .18s, color .18s; }
.hero-share:hover { border-color: rgba(255,255,255,.45); color: #fff; }
.hero-cta { display: inline-flex; align-items: center; gap: 8px; height: 44px; padding: 0 30px; border: none; border-radius: 999px; background: #fff; color: #0A0C12; font-size: 14px; font-weight: 700; cursor: pointer; box-shadow: 0 8px 28px rgba(0,0,0,.45); transition: transform .18s; }
.hero-cta:hover:not(:disabled) { transform: translateY(-1px); }
.hero-cta:active:not(:disabled) { transform: scale(.97); }
.hero-cta:disabled { opacity: .55; cursor: default; }

/* ── 工具行 ── */
.artist-tools { display: flex; align-items: center; gap: 14px; margin-bottom: 16px; }
.artist-search { width: 300px; flex: none; height: 34px; background: var(--bg-surface); border: 1px solid var(--border); border-radius: 10px; display: flex; align-items: center; gap: 9px; padding: 0 12px; transition: border-color .18s; }
.artist-search:focus-within { border-color: var(--border-hover); }
.artist-search .as-ico { color: var(--text-muted); flex: none; }
.artist-search input { flex: 1; min-width: 0; border: none; outline: none; background: transparent; color: var(--text-primary); font-size: 12.5px; }
.artist-search input::placeholder { color: var(--text-muted); }
.as-clear { border: none; background: none; color: var(--text-muted); cursor: pointer; display: flex; padding: 2px; }
.as-clear:hover { color: var(--text-primary); }
.artist-tabs { display: flex; gap: 8px; margin-left: 6px; }
.artist-tab { height: 30px; padding: 0 15px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg-surface); color: var(--text-secondary); font-size: 12.5px; display: flex; align-items: center; gap: 6px; cursor: pointer; transition: color .18s, border-color .18s; }
.artist-tab:not(.active):hover { color: var(--text-primary); border-color: var(--border-hover); }
.artist-tab.active { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.artist-tab .at-count { font-variant-numeric: tabular-nums; color: var(--text-muted); font-size: 11.5px; }
.artist-tab.active .at-count { color: rgba(255,255,255,.72); }
.list-sentinel { height: 1px; }
.tab-empty { padding: 48px 0; }

/* ── 专辑 / MV 网格 ── */
.album-pane, .mv-pane { margin-top: 4px; }
.album-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 14px; }
.album-skeleton { border: 1px solid var(--border); border-radius: 12px; background: var(--bg-surface); overflow: hidden; padding-bottom: 10px; }
.album-skeleton-cover { aspect-ratio: 1/1; background: var(--bg-elevated); }
.album-skeleton-line { margin: 10px 12px 0; }
.mv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; }
.mv-skeleton { border: 1px solid var(--border); border-radius: 12px; background: var(--bg-surface); overflow: hidden; padding-bottom: 10px; }
.mv-sk-cover { display: block; width: 100%; padding-bottom: 56.25%; }
.mv-sk-line { margin: 10px 12px 0; }
@media (prefers-reduced-motion: reduce) {
  .hero-mosaic img { transition: none !important; }
}
</style>
