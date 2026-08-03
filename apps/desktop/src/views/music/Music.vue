<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { NTabs, NTabPane, NCard, NSpin, NEmpty } from 'naive-ui'
import { getHotPlaylists, getHotSongs, getHotArtists, type MusicSong, type MusicPlaylist, type MusicArtist } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import SongItem from '@/components/music/SongItem.vue'

const router = useRouter()
const player = useMusicPlayer()
const activeTab = ref('playlists')

// 推荐歌单
const playlists = ref<MusicPlaylist[]>([])
const loadingPlaylists = ref(false)
// 榜单
const hotSongs = ref<MusicSong[]>([])
const loadingSongs = ref(false)
// 歌手
const artists = ref<MusicArtist[]>([])
const loadingArtists = ref(false)

async function loadPlaylists() {
  if (playlists.value.length) return
  loadingPlaylists.value = true
  try { playlists.value = await getHotPlaylists(undefined, 20) }
  catch { playlists.value = [] }
  finally { loadingPlaylists.value = false }
}

async function loadHotSongs() {
  if (hotSongs.value.length) return
  loadingSongs.value = true
  try {
    const sources = ['kuwo']
    for (const src of sources) {
      const songs = await getHotSongs(src, 30, 93)
      if (songs.length) { hotSongs.value = songs; break }
    }
  }
  catch { hotSongs.value = [] }
  finally { loadingSongs.value = false }
}

async function loadArtists() {
  if (artists.value.length) return
  loadingArtists.value = true
  try { artists.value = await getHotArtists(undefined, 30) }
  catch { artists.value = [] }
  finally { loadingArtists.value = false }
}

function handleTabChange(tab: string) {
  if (tab === 'playlists') loadPlaylists()
  else if (tab === 'songs') loadHotSongs()
  else if (tab === 'artists') loadArtists()
}

function playSong(song: MusicSong) {
  player.playSong(song)
}

function goPlaylist(item: MusicPlaylist) {
  router.push({ name: 'MusicPlaylistDetail', query: { source: item.source || 'netease', id: item.id } })
}

function goArtist(item: MusicArtist) {
  router.push({ name: 'MusicArtistDetail', query: { source: item.source, id: item.id } })
}

onMounted(() => loadPlaylists())
</script>

<template>
  <div class="music-page">
    <h1 class="page-title">音乐库</h1>
    <n-tabs v-model:value="activeTab" @update:value="handleTabChange" type="segment" animated>
      <n-tab-pane name="playlists" tab="推荐歌单">
        <n-spin :show="loadingPlaylists">
          <div v-if="playlists.length" class="card-grid">
            <n-card
              v-for="item in playlists" :key="item.id"
              class="music-card" hoverable @click="goPlaylist(item)"
              :title="item.name"
            >
              <template #cover>
                <div class="card-cover">
                  <img v-if="item.cover" :src="item.cover" loading="lazy" />
                  <div v-else class="card-cover-empty" />
                </div>
              </template>
              <div class="card-meta">{{ item.trackCount || 0 }} 首</div>
            </n-card>
          </div>
          <n-empty v-else description="暂无推荐歌单" />
        </n-spin>
      </n-tab-pane>

      <n-tab-pane name="songs" tab="热门歌曲">
        <n-spin :show="loadingSongs">
          <div v-if="hotSongs.length" class="song-list">
            <SongItem v-for="(s, i) in hotSongs" :key="`${s.source}:${s.id}`" :song="s" :index="i + 1"
              @play="playSong" />
          </div>
          <n-empty v-else description="暂无热门歌曲" />
        </n-spin>
      </n-tab-pane>

      <n-tab-pane name="artists" tab="热门歌手">
        <n-spin :show="loadingArtists">
          <div v-if="artists.length" class="card-grid">
            <n-card
              v-for="item in artists" :key="item.id"
              class="music-card" hoverable @click="goArtist(item)"
              :title="item.name"
            >
              <template #cover>
                <div class="card-cover card-cover--round">
                  <img v-if="item.avatar" :src="item.avatar" loading="lazy" />
                  <div v-else class="card-cover-empty card-cover-empty--round" />
                </div>
              </template>
              <div class="card-meta">{{ item.songCount || 0 }} 首</div>
            </n-card>
          </div>
          <n-empty v-else description="暂无热门歌手" />
        </n-spin>
      </n-tab-pane>
    </n-tabs>
  </div>
</template>

<style scoped>
.music-page { padding: 24px; }
.page-title { font-size: 22px; font-weight: 600; margin-bottom: 16px; }
.card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 16px; margin-top: 16px; }
.music-card { cursor: pointer; }
.card-cover { width: 100%; height: 150px; overflow: hidden; border-radius: 8px; }
.card-cover img { width: 100%; height: 100%; object-fit: cover; }
.card-cover--round { border-radius: 50%; width: 120px; height: 120px; margin: 12px auto 0; }
.card-cover-empty { width: 100%; height: 100%; background: var(--bg-elevated); }
.card-cover-empty--round { border-radius: 50%; }
.card-meta { font-size: 12px; color: var(--text-muted); margin-top: 4px; }
.song-list { margin-top: 16px; }
</style>
