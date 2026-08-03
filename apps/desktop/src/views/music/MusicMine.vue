<script setup lang="ts">
import { computed, ref } from 'vue'
import { NTabs, NTabPane, NButton, NIcon, NEmpty, NPopconfirm } from 'naive-ui'
import { TrashOutline } from '@vicons/ionicons5'
import { useMusicFavoriteStore, useMusicHistoryStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import SongItem from '@/components/music/SongItem.vue'

const favoriteStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const player = useMusicPlayer()

const activeTab = ref('favorites')

const favoriteSongs = computed<MusicSong[]>(() =>
  favoriteStore.favorites.map(f => ({
    id: f.id,
    title: f.title,
    artist: f.artist,
    album: f.album || '',
    cover: f.cover || '',
    duration: f.duration || 0,
    source: f.source,
  })),
)

const historySongs = computed<MusicSong[]>(() =>
  historyStore.history.map(h => ({
    id: h.id,
    title: h.title,
    artist: h.artist,
    album: h.album || '',
    cover: h.cover || '',
    duration: h.duration || 0,
    source: h.source,
    playedAt: h.playedAt,
  })),
)

function playSong(song: MusicSong) {
  const list = activeTab.value === 'favorites' ? favoriteSongs.value : historySongs.value
  player.playSong(song, list)
}

function clearFavorites() {
  favoriteStore.favorites = []
}

function clearHistory() {
  historyStore.history = []
}
</script>

<template>
  <div class="mine-page">
    <h1 class="page-title">我的音乐</h1>
    <n-tabs v-model:value="activeTab" type="segment" animated>
      <n-tab-pane name="favorites" tab="收藏">
        <div class="tab-header">
          <span class="tab-count">{{ favoriteSongs.length }} 首</span>
          <n-popconfirm v-if="favoriteSongs.length" @positive-click="clearFavorites">
            <template #trigger>
              <n-button text size="small" type="error">
                <template #icon><n-icon><TrashOutline /></n-icon></template>
                清空
              </n-button>
            </template>
            确定清空所有收藏？
          </n-popconfirm>
        </div>
        <div v-if="favoriteSongs.length" class="song-list">
          <SongItem
            v-for="(s, i) in favoriteSongs" :key="`${s.source}:${s.id}`"
            :song="s" :index="i + 1" show-cover
            @play="playSong"
          />
        </div>
        <n-empty v-else description="暂无收藏" style="margin-top: 60px" />
      </n-tab-pane>

      <n-tab-pane name="history" tab="历史">
        <div class="tab-header">
          <span class="tab-count">{{ historySongs.length }} 首</span>
          <n-popconfirm v-if="historySongs.length" @positive-click="clearHistory">
            <template #trigger>
              <n-button text size="small" type="error">
                <template #icon><n-icon><TrashOutline /></n-icon></template>
                清空
              </n-button>
            </template>
            确定清空所有历史？
          </n-popconfirm>
        </div>
        <div v-if="historySongs.length" class="song-list">
          <SongItem
            v-for="(s, i) in historySongs" :key="`${s.source}:${s.id}`"
            :song="s" :index="i + 1" show-cover
            @play="playSong"
          />
        </div>
        <n-empty v-else description="暂无历史" style="margin-top: 60px" />
      </n-tab-pane>
    </n-tabs>
  </div>
</template>

<style scoped>
.mine-page { padding: 24px; }
.page-title { font-size: 22px; font-weight: 600; margin-bottom: 16px; }
.tab-header { display: flex; align-items: center; justify-content: space-between; padding: 12px 0; }
.tab-count { font-size: 13px; color: var(--text-muted); }
.song-list { display: flex; flex-direction: column; gap: 2px; }
</style>
