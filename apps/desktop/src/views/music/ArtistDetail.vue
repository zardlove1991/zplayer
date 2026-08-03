<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NIcon, NSpin, NEmpty } from 'naive-ui'
import { PlayCircleOutline } from '@vicons/ionicons5'
import { getMusicAdapter, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import SongItem from '@/components/music/SongItem.vue'

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()

const songs = ref<MusicSong[]>([])
const loading = ref(false)

async function load() {
  const source = route.query.source as string
  const id = route.query.id as string
  if (!source || !id) return
  loading.value = true
  try {
    const adapter = getMusicAdapter(source)
    if (adapter?.getArtistHotSongs) {
      songs.value = await adapter.getArtistHotSongs(id, 50)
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

onMounted(() => load())
</script>

<template>
  <div class="detail-page">
    <div class="detail-header">
      <button class="back-btn" @click="router.back()">← 返回</button>
      <n-button v-if="songs.length" type="primary" size="small" @click="playAll">
        <template #icon><n-icon><PlayCircleOutline /></n-icon></template>
        播放全部
      </n-button>
    </div>
    <n-spin :show="loading">
      <div v-if="songs.length" class="song-list">
        <SongItem v-for="(s, i) in songs" :key="`${s.source}:${s.id}`" :song="s" :index="i + 1" show-cover
          @play="playSong" />
      </div>
      <n-empty v-else description="暂无歌曲" style="margin-top: 60px" />
    </n-spin>
  </div>
</template>

<style scoped>
.detail-page { padding: 24px; }
.detail-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.back-btn { background: none; border: none; font-size: 15px; color: var(--accent); cursor: pointer; padding: 0; }
.song-list { display: flex; flex-direction: column; gap: 2px; }
</style>
