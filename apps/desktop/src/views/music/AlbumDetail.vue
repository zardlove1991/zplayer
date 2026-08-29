<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NEmpty } from 'naive-ui'
import { getAlbumSongs, getMusicAdapter, useMusicFavoriteStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useMusicAlbumStore } from '@/stores/music-album'
import { scheduleDataSync } from '@/utils/webdav'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'

const router = useRouter()
const route = useRoute()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const albumStore = useMusicAlbumStore()

const loading = ref(false)
const apiSongs = ref<MusicSong[]>([])

// 优先用 albumStore（歌手详情页传来的预加载数据），否则从 API 拉
const songs = computed<MusicSong[]>(() => albumStore.songs.length ? albumStore.songs : apiSongs.value)
const cover = computed(() => (route.query.cover as string) || songs.value[0]?.cover || '')
const sourceName = computed(() =>
  getMusicAdapter(albumStore.source || (route.query.source as string))?.getDisplayName()
  || (route.query.source as string) || '')
// 直接从歌行跳入时无 albumStore 预载，用 query 兜底标题/歌手
const albumName = computed(() => albumStore.name || (route.query.name as string) || '专辑详情')
const artistName = computed(() => albumStore.artistName || (route.query.artist as string) || '未知歌手')

onMounted(async () => {
  // 已有预加载数据 → 不重新拉
  if (albumStore.songs.length) return
  const source = route.query.source as string
  const id = route.query.id as string
  if (!source || !id) return
  loading.value = true
  try { apiSongs.value = await getAlbumSongs(source, id, 100) }
  catch { apiSongs.value = [] }
  finally { loading.value = false }
})

function playAll() {
  if (songs.value.length)
    player.playSong(songs.value[0], songs.value)
}

function playSong(song: MusicSong) {
  player.playSong(song, songs.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}
</script>

<template>
  <div class="detail-page">
    <MusicDetailHeader
      :title="albumName"
      :count="songs.length"
      :avatar="cover"
      :subtitle="`${artistName} · ${sourceName}`"
      @back="router.back()"
      @play-all="playAll"
    />
    <MusicSongList
      v-if="songs.length"
      :songs="songs"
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
