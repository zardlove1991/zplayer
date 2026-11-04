<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInput, NSkeleton } from 'naive-ui'
import { SearchOutline, ShareSocialOutline } from '@vicons/ionicons5'
import { useMusicFavoriteStore, type MusicSong, type MusicMvItem } from '@zplayer/shared/music'
import { useMusicPlayer, resolveMusicForShare } from '@/composables/useMusicPlayer'
import { useSharePoster } from '@/composables/useSharePoster'
import { useArtistDetail } from '@/composables/useArtistDetail'
import { useMusicAlbumStore } from '@/stores/music-album'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'
import MusicTabs from '@zplayer/app-core/components/TabBar.vue'
import MusicPagination from '@/components/music/MusicPagination.vue'
import AlbumCard from '@/components/music/AlbumCard.vue'
import MvCard from '@/components/music/MvCard.vue'
import MvPlayerModal from '@/components/music/MvPlayerModal.vue'
import { getDesktopPlatform } from '@/platform/current'

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const albumStore = useMusicAlbumStore()
const { openShare } = useSharePoster()
// TV / 非 Electron 环境没有局域网分享服务，分享按钮直接隐藏
const canShare = getDesktopPlatform().capabilities.legacyServices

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

onBeforeUnmount(() => { mvObserver?.disconnect() })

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
  },
  { immediate: true },
)
</script>

<template>
  <div class="detail-page">
    <MusicDetailHeader
      :title="artistName || '歌手详情'"
      :count="total"
      :loading="loading"
      :avatar="artistAvatar"
      :subtitle="loading ? '加载中…' : `${sourceName} · 共 ${total} 首${hasMore ? '+' : ''} · 第 ${page}/${pageCount} 页`"
      @back="router.back()"
      @play-all="playAll"
    />

    <div class="artist-toolbar">
      <n-input
        v-model:value="keyword"
        class="artist-search"
        placeholder="搜索歌曲、专辑"
        clearable
        size="large"
      >
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
      <MusicTabs
        :tabs="tabs"
        :model-value="viewMode"
        @update:model-value="onViewModeChange"
      />
      <n-button v-if="canShare" size="small" class="artist-share" @click="shareArtist">
        <template #icon><n-icon><ShareSocialOutline /></n-icon></template>
        分享
      </n-button>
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

.artist-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.artist-search {
  flex: 1 1 280px;
  max-width: 460px;
}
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
