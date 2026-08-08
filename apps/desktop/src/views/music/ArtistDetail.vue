<script setup lang="ts">
import { watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NEmpty, NIcon, NInput, NSkeleton } from 'naive-ui'
import { SearchOutline } from '@vicons/ionicons5'
import { useMusicFavoriteStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useArtistDetail } from '@/composables/useArtistDetail'
import { useMusicAlbumStore } from '@/stores/music-album'
import { scheduleDataSync } from '@/utils/webdav'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'
import MusicTabs from '@/components/music/MusicTabs.vue'
import MusicPagination from '@/components/music/MusicPagination.vue'
import AlbumCard from '@/components/music/AlbumCard.vue'

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const albumStore = useMusicAlbumStore()

const {
  artistName,
  artistAvatar,
  source,
  sourceName,
  songs,
  loading,
  page,
  pageCount,
  total,
  hasNext,
  keyword,
  viewMode,
  filteredSongs,
  albumCards,
  tabs,
  load,
  goPage,
} = useArtistDetail()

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

function onViewModeChange(key: string) {
  viewMode.value = key === 'albums' ? 'albums' : 'list'
}

function openAlbum(album: { name: string }) {
  const albumName = album.name
  const groupSongs = songs.value.filter(song =>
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
      :count="songs.length"
      :loading="loading"
      :avatar="artistAvatar"
      :subtitle="loading ? '加载中…' : (total ? `${sourceName} · 共 ${total} 首 · 第 ${page}/${pageCount} 页` : `${sourceName} · 第 ${page} 页 · ${songs.length} 首`)"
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
    </div>

    <section v-if="viewMode === 'list'" class="tab-pane">
      <MusicSongList
        :songs="filteredSongs"
        :loading="loading"
        :empty-text="keyword.trim() ? '没有匹配的歌曲' : '暂无歌曲'"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
      />
    </section>

    <section v-else class="tab-pane album-pane">
      <template v-if="loading && !songs.length">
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

    <div v-if="pageCount > 1 || hasNext" class="pagination-wrap">
      <MusicPagination
        :page="page"
        :page-count="pageCount"
        :loading="loading"
        @change="goPage"
      />
    </div>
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

.pagination-wrap {
  display: flex;
  justify-content: center;
  padding: 8px 0 2px;
}
</style>
