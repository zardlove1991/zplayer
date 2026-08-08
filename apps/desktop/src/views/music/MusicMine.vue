<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NIcon, NPopconfirm } from 'naive-ui'
import { TrashOutline } from '@vicons/ionicons5'
import { useMusicFavoriteStore, useMusicHistoryStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import MusicTabs from '@/components/music/MusicTabs.vue'
import MusicSongList from '@/components/music/MusicSongList.vue'

const favoriteStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const player = useMusicPlayer()

const activeTab = ref('favorites')

const favoriteSongs = computed<MusicSong[]>(() => favoriteStore.favorites.map(f => ({ ...f })))
const historySongs = computed<MusicSong[]>(() => historyStore.history.map(h => ({ ...h })))

const mineTabs = computed(() => [
  { key: 'favorites', label: '收藏', count: favoriteSongs.value.length },
  { key: 'history', label: '历史', count: historySongs.value.length },
])

function playSong(song: MusicSong) {
  const list = activeTab.value === 'favorites' ? favoriteSongs.value : historySongs.value
  player.playSong(song, list)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

function clearFavorites() {
  favoriteStore.favorites = []
  scheduleDataSync()
}

function clearHistory() {
  historyStore.history = []
  scheduleDataSync()
}
</script>

<template>
  <div class="mine-page">
    <header class="mine-header">
      <div class="mine-header-copy">
        <p class="mine-kicker">个人中心</p>
        <h1 class="page-title">我的音乐</h1>
        <p class="mine-desc">收藏与收听历史，都在这里</p>
      </div>
      <div class="mine-stats">
        <div class="stat-chip">
          <strong>{{ favoriteSongs.length }}</strong>
          <span>收藏</span>
        </div>
        <div class="stat-chip">
          <strong>{{ historySongs.length }}</strong>
          <span>历史</span>
        </div>
      </div>
    </header>

    <MusicTabs :tabs="mineTabs" v-model="activeTab" class="mine-tabs" />

    <section v-show="activeTab === 'favorites'" class="mine-pane">
      <div class="pane-toolbar">
        <span class="pane-label">收藏歌曲</span>
        <n-popconfirm v-if="favoriteSongs.length" @positive-click="clearFavorites">
          <template #trigger>
            <n-button text size="small" type="error" class="pane-clear">
              <template #icon><n-icon><TrashOutline /></n-icon></template>
              清空收藏
            </n-button>
          </template>
          确定清空所有收藏？
        </n-popconfirm>
      </div>
      <MusicSongList
        :songs="favoriteSongs"
        empty-text="暂无收藏"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
      />
    </section>

    <section v-show="activeTab === 'history'" class="mine-pane">
      <div class="pane-toolbar">
        <span class="pane-label">收听历史</span>
        <n-popconfirm v-if="historySongs.length" @positive-click="clearHistory">
          <template #trigger>
            <n-button text size="small" type="error" class="pane-clear">
              <template #icon><n-icon><TrashOutline /></n-icon></template>
              清空历史
            </n-button>
          </template>
          确定清空所有历史？
        </n-popconfirm>
      </div>
      <MusicSongList
        :songs="historySongs"
        empty-text="暂无历史"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
      />
    </section>
  </div>
</template>

<style scoped>
.mine-page { padding: 24px 28px 32px; }
.mine-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 18px;
}
.mine-kicker {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.page-title {
  margin: 0 0 6px;
  font-size: 26px;
  font-weight: 800;
  letter-spacing: 0;
}
.mine-desc {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}
.mine-stats { display: flex; gap: 10px; flex-shrink: 0; }
.stat-chip {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-width: 74px;
  padding: 10px 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.stat-chip strong {
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}
.stat-chip span {
  font-size: 11px;
  color: var(--text-muted);
}
.mine-tabs { margin-bottom: 18px; }
.pane-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.pane-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.pane-clear { color: var(--text-muted); }
.pane-clear:hover { color: var(--danger); }
</style>
