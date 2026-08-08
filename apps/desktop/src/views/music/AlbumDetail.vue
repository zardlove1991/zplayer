<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty } from 'naive-ui'
import { getMusicAdapter, useMusicFavoriteStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useMusicAlbumStore } from '@/stores/music-album'
import { scheduleDataSync } from '@/utils/webdav'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'

const router = useRouter()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const albumStore = useMusicAlbumStore()

const cover = computed(() => albumStore.songs[0]?.cover || '')
const sourceName = computed(() => getMusicAdapter(albumStore.source)?.getDisplayName() || albumStore.source)

function playAll() {
  if (albumStore.songs.length)
    player.playSong(albumStore.songs[0], albumStore.songs)
}

function playSong(song: MusicSong) {
  player.playSong(song, albumStore.songs)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}
</script>

<template>
  <div class="detail-page">
    <MusicDetailHeader
      :title="albumStore.name || '专辑详情'"
      :count="albumStore.songs.length"
      :avatar="cover"
      :subtitle="`${albumStore.artistName || '未知歌手'} · ${sourceName}`"
      @back="router.back()"
      @play-all="playAll"
    />
    <MusicSongList
      v-if="albumStore.songs.length"
      :songs="albumStore.songs"
      empty-text="暂无专辑歌曲"
      @play="playSong"
      @toggle-favorite="toggleFavorite"
    />
    <n-empty v-else description="暂无专辑歌曲" class="song-empty" />
  </div>
</template>

<style scoped>
.detail-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 28px 32px;
}

.song-empty {
  padding: 64px 0;
}
</style>
