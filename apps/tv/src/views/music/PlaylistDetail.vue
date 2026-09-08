<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { getMusicAdapter, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import SongList from '@/components/music/SongList.vue'
import { proxyResourceUrl } from '@/api/http'

defineOptions({ name: 'MusicPlaylistDetail' })

const route = useRoute()
const player = useMusicPlayer()

const source = String(route.query.source || 'netease')
const id = String(route.query.id || '')
const title = decodeURIComponent(String(route.query.title || '歌单'))

const songs = ref<MusicSong[]>([])
const loading = ref(true)

onMounted(async () => {
  try {
    const adapter = getMusicAdapter(source)
    // getPlaylistSongs 是可选方法,先探存在再调
    songs.value = adapter && adapter.getPlaylistSongs ? await adapter.getPlaylistSongs(id, 100) : []
  }
  catch { songs.value = [] }
  finally { loading.value = false }
})

function playAll() {
  if (songs.value.length) player.playSong(songs.value[0], songs.value)
}
</script>

<template>
  <div class="detail-page">
    <PageHeader kicker="音乐" :title="title" :description="`${songs.length} 首 · ${getMusicAdapter(source)?.getDisplayName() || source}`">
      <template #side>
        <button v-if="songs.length" class="btn-primary" v-tv-focus @click="playAll">播放全部</button>
      </template>
    </PageHeader>
    <div class="scroll-area">
      <SongList :songs="songs" :loading="loading" @play="(s) => player.playSong(s, songs)" />
    </div>
  </div>
</template>

<style scoped>
.detail-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px 26px;
  box-sizing: border-box;
}
.scroll-area { flex: 1; min-height: 0; overflow-y: auto; }
.btn-primary {
  padding: 8px 18px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.btn-primary:hover, .btn-primary.tv-focused { box-shadow: 0 4px 14px var(--accent-glow); }
</style>
