<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getMusicAdapter, useMusicFavoriteStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()

const songs = ref<MusicSong[]>([])
const loading = ref(false)

async function load() {
  const source = route.query.source as string
  const id = route.query.id as string
  if (!source || !id) return
  loading.value = true
  try {
    const adapter = getMusicAdapter(source)
    if (adapter?.getPlaylistSongs) {
      songs.value = await adapter.getPlaylistSongs(id, 100)
    }
    else { songs.value = [] }
  }
  catch { songs.value = [] }
  finally { loading.value = false }
}

function playAll() {
  if (songs.value.length) player.playSong(songs.value[0], songs.value)
}

function playSong(song: MusicSong) {
  player.playSong(song, songs.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

onMounted(() => load())
</script>

<template>
  <div class="detail-page">
    <MusicDetailHeader
      title="歌单详情"
      :count="songs.length"
      :loading="loading"
      @back="router.back()"
      @play-all="playAll"
    />
    <MusicSongList
      :songs="songs"
      :loading="loading"
      empty-text="暂无歌曲"
      @play="playSong"
      @toggle-favorite="toggleFavorite"
    />
  </div>
</template>

<style scoped>
.detail-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 28px 32px;
}
</style>
