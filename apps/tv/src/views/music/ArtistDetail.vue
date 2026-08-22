<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { getArtistHotSongs, getMusicAdapter, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import PageHeader from '@/components/PageHeader.vue'
import SongList from '@/components/music/SongList.vue'
import { proxyResourceUrl } from '@/api/http'

// TV 简化版歌手详情：热门歌曲 top50（desktop 的关键词过滤 + 专辑视图 + 分页为桌面交互，砍）
defineOptions({ name: 'MusicArtistDetail' })

const route = useRoute()
const player = useMusicPlayer()

const source = String(route.query.source || 'netease')
const id = String(route.query.id || '')
const name = decodeURIComponent(String(route.query.name || '歌手'))
const avatar = String(route.query.avatar || '')

const songs = ref<MusicSong[]>([])
const loading = ref(true)

onMounted(async () => {
  try {
    songs.value = await getArtistHotSongs(id, source, 50, name)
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
    <PageHeader kicker="音乐" :title="name" :description="`热门歌曲 · ${getMusicAdapter(source)?.getDisplayName() || source}`">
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
